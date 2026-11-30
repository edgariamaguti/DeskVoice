import {
  CONSENT_TEXT_MAX,
  callRequestSettings,
  disableIntegrationKey,
  findIntegrationKeyForRequest,
  issueIntegrationKey,
  readIntegrationKey,
  receiveCallRequest as recordCallRequest,
  setCallRequestSettings,
  verifyDeliverySignature,
  withOrg,
  type CallRequestResult,
  type CallRequestSettingsView,
  type IntegrationKeyView,
  type OrgQuery,
  type SignatureRefusal,
} from "@deskvoice/core";
import { z } from "zod";
import { ApiError, type ServerDeps, type Session } from "./context";

/**
 * A chave de integração do pedido de ligação que chega do DeskcommCRM (registro 0023, fatias 2 e 3a).
 * A tela cria, troca e desliga a chave, e grava o agente e a regra do consentimento. A rota pública
 * confere a assinatura de cada envio e grava o pedido, aceito ou recusado. Quem liga é o processo
 * de voz, pela checagem de saída.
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
  /** O agente que liga e a regra do consentimento. Sem os três, todo pedido é recusado. */
  settings: CallRequestSettingsView;
  /** Nulo enquanto não há chave: o endereço leva o `id` dela. */
  url: string | null;
  /** O CRM manda pela internet: um endereço que não é https não chega a ele, ou chega sem proteção. */
  publicAddress: boolean;
}

/** A chave sem o segredo, com o endereço que a automação do CRM chama. */
export async function deskcommIntegration(q: OrgQuery, deps: ServerDeps): Promise<DeskcommIntegrationView> {
  const key = await readIntegrationKey(q, KIND);
  return { key, settings: await callRequestSettings(q), url: key ? callRequestsUrl(deps.publicUrl, key.id) : null, publicAddress: deps.publicUrl.startsWith("https:") };
}

/** Cria ou troca a chave. O segredo vai nesta resposta e em nenhuma outra. */
export async function issueDeskcommKey(q: OrgQuery, deps: ServerDeps, session: Session): Promise<DeskcommIntegrationView & { secret: string }> {
  const issued = await issueIntegrationKey(q, { kind: KIND, secretKey: deps.secretKey, now: deps.clock.now(), actorUserId: session.userId });
  const { secret, ...key } = issued;
  return { key, settings: await callRequestSettings(q), url: callRequestsUrl(deps.publicUrl, key.id), publicAddress: deps.publicUrl.startsWith("https:"), secret };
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

/** O agente, a regra e o texto do consentimento, como a tela grava. Os quatro juntos, ou os quatro vazios. */
export const settingsBody = z
  .object({
    agentId: z.uuid().nullable(),
    consentField: z.string().trim().min(1).max(100).nullable(),
    consentValue: z.string().trim().min(1).max(100).nullable(),
    consentText: z.string().trim().min(1).max(CONSENT_TEXT_MAX).nullable(),
  })
  .refine((body) => {
    const fields = [body.agentId, body.consentField, body.consentValue, body.consentText];
    return fields.every((v) => v === null) || fields.every((v) => v !== null);
  }, "agentId, consentField, consentValue and consentText go together");

export async function saveDeskcommSettings(q: OrgQuery, deps: ServerDeps, session: Session, body: z.output<typeof settingsBody>): Promise<DeskcommIntegrationView> {
  if (body.agentId !== null && !(await q.one("select 1 from agents where id = $1", [body.agentId]))) throw new ApiError(400, "agent_not_found", "This agent does not exist in this organization.");
  const saved = await setCallRequestSettings(q, body, deps.clock.now(), session.userId);
  if (saved === "no_key") throw new ApiError(409, "no_key", "Create the integration key first.");
  return deskcommIntegration(q, deps);
}

/**
 * O envelope do `call_webhook` do CRM: `{event, occurred_at, happened_at, delivery_id, data}`. Só o que o
 * pedido usa é lido; o resto passa sem ser guardado. O `delivery_id` que vale é o do cabeçalho, que a
 * assinatura cobre.
 */
const envelope = z.object({
  happened_at: z.string().datetime({ offset: true }).optional().catch(undefined),
  data: z
    .object({
      lead: z.object({ id: z.union([z.string(), z.number()]).optional(), custom_fields: z.record(z.string(), z.unknown()).optional().catch(undefined) }).optional().catch(undefined),
      contact: z.object({ id: z.union([z.string(), z.number()]).optional(), phone_number: z.string().max(40).nullable().optional() }).optional().catch(undefined),
    })
    .optional()
    .catch(undefined),
});

/** A resposta ao CRM depois que o pedido foi gravado. Aceito, recusado ou repetido: em todo caso 200, para o CRM não reenviar. */
export interface CallRequestReply {
  id: string;
  status: "due" | "placed" | "refused" | "expired" | "cancelled";
  reason?: string;
}

function replyOf(result: CallRequestResult): CallRequestReply {
  if (result.status === "accepted") return { id: result.id, status: "due" };
  if (result.status === "duplicate") return { id: result.id, status: result.current };
  return { id: result.id, status: "refused", reason: result.reason };
}

/**
 * O pedido de ligação que chega do CRM. Falha fechado antes de gravar: chave que não existe é 404;
 * assinatura que não passa é 401 com o motivo; integração desligada é 403; corpo que não é JSON é 400.
 * Passou disso, o pedido é gravado (aceito ou recusado, com o motivo) e a resposta é 200.
 */
export async function receiveCallRequest(request: Request, deps: ServerDeps, id: string): Promise<CallRequestReply> {
  const key = await findIntegrationKeyForRequest(deps.db, id, deps.secretKey);
  if (!key || key.kind !== KIND) throw new ApiError(404, "not_found", "Not found.");
  const body = await rawBody(request);
  const deliveryId = request.headers.get("x-webhook-delivery");
  const verdict = verifyDeliverySignature({ secret: key.secret, signature: request.headers.get("x-webhook-signature"), delivery: deliveryId, body, now: deps.clock.now() });
  if (!verdict.ok) throw new ApiError(401, verdict.reason, REFUSAL_MESSAGE[verdict.reason]);
  if (!key.enabled) throw new ApiError(403, "integration_disabled", "This integration is turned off.");
  let json: unknown;
  try {
    json = JSON.parse(body);
  } catch {
    throw new ApiError(400, "invalid_json", "The request body is not valid JSON.");
  }
  const parsed = envelope.safeParse(json);
  if (!parsed.success) throw new ApiError(400, "validation_error", "The request body is not a CRM webhook envelope.");
  const data = parsed.data.data;
  const idText = (value: string | number | undefined): string | null => (value === undefined ? null : String(value));
  const result = await withOrg(deps.db, key.organizationId, (q) =>
    recordCallRequest(q, {
      integrationKeyId: key.id,
      now: deps.clock.now(),
      delivery: {
        deliveryId: (deliveryId ?? "").trim(),
        occurredAt: parsed.data.happened_at ? new Date(parsed.data.happened_at) : null,
        phone: data?.contact?.phone_number ?? null,
        leadId: idText(data?.lead?.id),
        contactId: idText(data?.contact?.id),
        customFields: data?.lead?.custom_fields ?? {},
      },
    }),
  );
  return replyOf(result);
}
