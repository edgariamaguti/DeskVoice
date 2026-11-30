import {
  disableIntegrationKey,
  findIntegrationKeyForRequest,
  issueIntegrationKey,
  readIntegrationKey,
  verifyDeliverySignature,
  type IntegrationKeyView,
  type OrgQuery,
  type SignatureRefusal,
} from "@deskvoice/core";
import { ApiError, type ServerDeps, type Session } from "./context";

/**
 * A chave de integração do pedido de ligação que chega do DeskcommCRM (registro 0023, fatia 2). A
 * tela cria, troca e desliga. A rota pública confere a assinatura de cada envio. Nesta fatia ela
 * ainda não cria pedido nem liga: com a assinatura certa, responde que a integração ainda não liga.
 */

const KIND = "deskcomm_call_requests" as const;

/** O teto do corpo de um envio. O envelope do `call_webhook` cabe com folga; acima disso é recusa. */
export const MAX_REQUEST_BYTES = 64 * 1024;

/** O endereço que quem configura cola na automação do CRM. */
export function callRequestsUrl(publicUrl: string, id: string): string {
  return new URL(`/api/v1/integrations/deskcomm/call-requests/${id}`, publicUrl).toString();
}

export interface DeskcommIntegrationView {
  key: IntegrationKeyView | null;
  /** Nulo enquanto não há chave: o endereço leva o `id` dela. */
  url: string | null;
  /** O CRM manda pela internet: um endereço que não é https não chega a ele, ou chega sem proteção. */
  publicAddress: boolean;
}

/** A chave sem o segredo, com o endereço que a automação do CRM chama. */
export async function deskcommIntegration(q: OrgQuery, deps: ServerDeps): Promise<DeskcommIntegrationView> {
  const key = await readIntegrationKey(q, KIND);
  return { key, url: key ? callRequestsUrl(deps.publicUrl, key.id) : null, publicAddress: deps.publicUrl.startsWith("https:") };
}

/** Cria ou troca a chave. O segredo vai nesta resposta e em nenhuma outra. */
export async function issueDeskcommKey(q: OrgQuery, deps: ServerDeps, session: Session): Promise<DeskcommIntegrationView & { secret: string }> {
  const issued = await issueIntegrationKey(q, { kind: KIND, secretKey: deps.secretKey, now: deps.clock.now(), actorUserId: session.userId });
  const { secret, ...key } = issued;
  return { key, url: callRequestsUrl(deps.publicUrl, key.id), publicAddress: deps.publicUrl.startsWith("https:"), secret };
}

/** Desliga a integração. Sem chave, ou já desligada, nada muda e a resposta diz o estado de agora. */
export async function disableDeskcommKey(q: OrgQuery, deps: ServerDeps, session: Session): Promise<DeskcommIntegrationView> {
  await disableIntegrationKey(q, { kind: KIND, now: deps.clock.now(), actorUserId: session.userId });
  return deskcommIntegration(q, deps);
}

/** O código de cada recusa da assinatura, como a resposta o devolve ao CRM. */
const REFUSAL_MESSAGE: Record<SignatureRefusal, string> = {
  missing_signature: "The request has no X-Webhook-Signature. Set the secret in the CRM automation.",
  malformed_signature: "X-Webhook-Signature is not in the t=<seconds>,v1=<hex> format.",
  missing_delivery: "The request has no X-Webhook-Delivery.",
  stale_timestamp: "The signature timestamp is more than 5 minutes away from the server clock.",
  bad_signature: "The signature does not match this integration key.",
};

/** Lê o corpo cru, com teto. O HMAC confere o texto exato que chegou. */
async function rawBody(request: Request): Promise<string> {
  const declared = Number(request.headers.get("content-length") ?? "0");
  if (declared > MAX_REQUEST_BYTES) throw new ApiError(413, "payload_too_large", "The request body is too large.");
  const text = await request.text();
  if (Buffer.byteLength(text, "utf8") > MAX_REQUEST_BYTES) throw new ApiError(413, "payload_too_large", "The request body is too large.");
  return text;
}

/**
 * O pedido de ligação que chega do CRM. Falha fechado: chave que não existe é 404; assinatura que não
 * passa é 401 com o motivo; integração desligada é 403. Com tudo certo, nesta fatia, 409
 * `integration_not_calling_yet`: a integração existe e a chave confere, mas ainda não cria pedido
 * nem liga. Nada se grava em nenhum dos casos.
 */
export async function receiveCallRequest(request: Request, deps: ServerDeps, id: string): Promise<never> {
  const key = await findIntegrationKeyForRequest(deps.db, id, deps.secretKey);
  if (!key || key.kind !== KIND) throw new ApiError(404, "not_found", "Not found.");
  const body = await rawBody(request);
  const verdict = verifyDeliverySignature({
    secret: key.secret,
    signature: request.headers.get("x-webhook-signature"),
    delivery: request.headers.get("x-webhook-delivery"),
    body,
    now: deps.clock.now(),
  });
  if (!verdict.ok) throw new ApiError(401, verdict.reason, REFUSAL_MESSAGE[verdict.reason]);
  if (!key.enabled) throw new ApiError(403, "integration_disabled", "This integration is turned off.");
  throw new ApiError(409, "integration_not_calling_yet", "The integration key is valid, but this version does not place calls from it yet.");
}
