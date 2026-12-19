import { CRM_CALL_REQUEST_SETTING, CRM_IDEMPOTENCY_KEY_MAX, crmConsentGranted, crmConsentVersion, crmIdempotencyKey, decryptSecret, recordEvent, toE164, verifyCrmSignature, withOrg, type OrgQuery } from "@deskvoice/core";
import { z } from "zod";
import { ApiError, type ServerDeps } from "./context";
import { storedCrmCallRequest } from "./settings";
import { callIdSchema, voiceRequest } from "./voice";

/**
 * O pedido de ligação que vem do DeskcommCRM (issue #330). Uma regra de automação do CRM, com a
 * ação "chamar webhook", manda o envelope do evento para
 * `POST /api/v1/crm/call-requests/<organização>`, assinado com o segredo da regra. Daqui o pedido
 * vai para `startOutboundCall` no processo de voz, o único caminho que origina chamada: a política
 * de saída inteira vale (desligada de fábrica, janela, não ligar, teto, tentativas).
 *
 * O que este arquivo acrescenta à política, antes de chegar a ela:
 * - a assinatura do CRM, com carimbo de no máximo 5 minutos;
 * - a autorização da pessoa, lida no campo do negócio que o operador escolheu. Só um valor
 *   afirmativo explícito conta;
 * - a versão do texto que a pessoa aceitou, lida no outro campo escolhido. Sem ela, não liga: a
 *   autorização sem o texto não prova o que foi aceito. Campo, valor e versão ficam gravados em
 *   `crm_call_requests` e na linha do tempo da ligação (`crm_call_requested`);
 * - um lead por pedido: o corpo é o envelope de um evento, com um contato e um negócio. Lista em
 *   qualquer ponto do envelope é corpo inválido;
 * - uma chave de idempotência: o cabeçalho `Idempotency-Key`, se vier, ou a entrega assinada do CRM
 *   (`X-Webhook-Delivery`). A mesma chave na mesma organização devolve a resposta do primeiro
 *   pedido, sem discar de novo. Sem nenhum dos dois, 400;
 * - uma ligação por entrega do CRM: o CRM repete a mesma entrega quando não recebe 2xx, e a
 *   repetição recebe a mesma resposta, sem discar de novo.
 *
 * Resposta 2xx só quando a ligação saiu (ou já tinha saído). Toda recusa volta com `code`, e o CRM
 * registra a falha na execução da regra: nada termina em silêncio. A recusa da política também fica
 * gravada aqui, como chamada `refused` com o evento `call_refused`.
 */
export interface CrmCallRequestAnswer {
  status: number;
  body: Record<string, unknown>;
}

const envelope = z.object({
  delivery_id: z.string().min(1).max(200),
  data: z.object({
    contact: z.object({ phone_number: z.string().nullish() }).nullish(),
    lead: z.object({ custom_fields: z.record(z.string(), z.unknown()).nullish() }).nullish(),
  }),
});

const answer = (status: number, body: Record<string, unknown>): CrmCallRequestAnswer => ({ status, body });
const refuse = (status: number, code: string, message: string): CrmCallRequestAnswer => answer(status, { code, message });
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const log = (organizationId: string, message: string): void => {
  process.stderr.write(`[panel] CRM call request for organization ${organizationId}: ${message}\n`);
};

export async function receiveCrmCallRequest(deps: ServerDeps, organizationId: string, headers: Headers, rawBody: string): Promise<CrmCallRequestAnswer> {
  // Organização desconhecida e entrada não configurada respondem igual: quem não tem o segredo não
  // aprende nada sobre quais organizações existem.
  const notConfigured = refuse(404, "not_configured", "There is no CRM call request set up at this address.");
  if (!UUID.test(organizationId)) return notConfigured;
  const stored = await withOrg(deps.db, organizationId, (q) => q.one<{ value: unknown }>("select value from settings where key = $1", [CRM_CALL_REQUEST_SETTING]));
  const config = storedCrmCallRequest.safeParse(stored?.value);
  if (!config.success) return notConfigured;

  let secret: string;
  try {
    secret = decryptSecret(config.data.secretEnc, deps.secretKey);
  } catch (error) {
    log(organizationId, `the saved secret does not open with this installation's key (${error instanceof Error ? error.message : String(error)})`);
    return refuse(500, "secret_unreadable", "The saved secret does not open with this installation's key. Save the CRM call request again.");
  }

  // A chave de idempotência: o `Idempotency-Key`, quando quem chama manda um; senão, a entrega do
  // CRM (`X-Webhook-Delivery`), que é assinada e igual em todas as tentativas da mesma execução. A
  // ação "Chamar webhook" do DeskcommCRM não manda cabeçalho próprio, então o caminho comum é o segundo.
  const deliveryHeader = headers.get("x-webhook-delivery");
  const idempotencyKey = crmIdempotencyKey(headers.get("idempotency-key") ?? deliveryHeader);
  if (!idempotencyKey) {
    return refuse(
      400,
      "idempotency_key_required",
      `Send the Idempotency-Key header, or the X-Webhook-Delivery of the CRM: 1 to ${CRM_IDEMPOTENCY_KEY_MAX} visible characters, the same on every retry of this request.`,
    );
  }

  const signature = verifyCrmSignature(secret, headers.get("x-webhook-signature"), deliveryHeader, rawBody, deps.clock.now());
  if (signature !== "ok") return refuse(401, `signature_${signature}`, "The request signature does not match the CRM call request secret.");

  let parsed: z.infer<typeof envelope>;
  try {
    parsed = envelope.parse(JSON.parse(rawBody));
  } catch {
    return refuse(400, "invalid_body", "The request body is not the envelope of one CRM event, with one contact and one deal. Lists are not accepted.");
  }
  const deliveryId = parsed.delivery_id;
  if (deliveryId !== deliveryHeader) return refuse(400, "invalid_body", "The delivery in the body is not the one that was signed.");

  // A chave já usada, ou a entrega repetida, recebe a resposta do primeiro pedido, antes de qualquer
  // outra conferência: o que aconteceu da primeira vez não muda.
  const earlier = await withOrg(deps.db, organizationId, (q) => findEarlier(q, idempotencyKey, deliveryId));
  if (earlier) return replay(earlier);

  const phone = parsed.data.contact?.phone_number ? toE164(parsed.data.contact.phone_number) : null;
  if (!phone) return refuse(422, "invalid_number", "The contact of this event has no valid phone number.");
  const fields = parsed.data.lead?.custom_fields;
  const { consentField, consentVersionField } = config.data;
  const consentValue = fields?.[consentField];
  if (!crmConsentGranted(consentValue)) {
    log(organizationId, `delivery ${deliveryId} refused: no consent in field "${consentField}"`);
    return refuse(422, "no_consent", `The deal has no affirmative answer in the "${consentField}" field, so the agent does not call.`);
  }
  const consentVersion = crmConsentVersion(fields?.[consentVersionField]);
  if (!consentVersion) {
    log(organizationId, `delivery ${deliveryId} refused: no consent text version in field "${consentVersionField}"`);
    return refuse(422, "no_consent_version", `The deal has no version of the accepted consent text in the "${consentVersionField}" field, so the agent does not call.`);
  }
  const proof = { consentField, consentValue: String(consentValue).trim(), consentVersionField, consentVersion };

  // Uma linha por chave e por entrega, antes de discar: o pedido repetido acha a linha e não disca
  // de novo. O conflito em qualquer um dos dois índices únicos cai aqui.
  const claimed = await withOrg(deps.db, organizationId, async (q) => {
    const fresh = await q.one<{ id: string }>(
      `insert into crm_call_requests (organization_id, delivery_id, idempotency_key, consent_field, consent_value, consent_version_field, consent_version)
       values ($1, $2, $3, $4, $5, $6, $7) on conflict do nothing returning id`,
      [organizationId, deliveryId, idempotencyKey, proof.consentField, proof.consentValue, proof.consentVersionField, proof.consentVersion],
    );
    if (fresh) return { fresh: true as const, requestId: fresh.id };
    return { fresh: false as const, seen: await findEarlier(q, idempotencyKey, deliveryId) };
  });
  if (!claimed.fresh) return claimed.seen ? replay(claimed.seen) : refuse(409, "in_progress", "This request is already being handled.");
  const { requestId } = claimed;

  try {
    const { callId } = await voiceRequest(deps, "POST", "/calls/outbound", callIdSchema, { organizationId, agentId: config.data.agentId, toE164: phone });
    await withOrg(deps.db, organizationId, async (q) => {
      await q.exec("update crm_call_requests set call_id = $2 where id = $1", [requestId, callId]);
      // A prova da autorização na linha do tempo da ligação, no mesmo commit da ligação gravada.
      await recordEvent(q, callId, "crm_call_requested", { requestId, ...proof }, deps.clock.now());
    });
    return answer(200, { callId, requestId });
  } catch (error) {
    if (error instanceof ApiError && error.status === 422) {
      // A política recusou: a chamada `refused` já está gravada no processo de voz.
      await withOrg(deps.db, organizationId, (q) => q.exec("update crm_call_requests set refusal_code = $2 where id = $1", [requestId, error.code.slice(0, 60)]));
      return answer(422, { code: error.code, message: error.message, requestId });
    }
    // O processo de voz não respondeu: a chave e a entrega ficam livres para a repetição do CRM.
    await withOrg(deps.db, organizationId, (q) => q.exec("delete from crm_call_requests where id = $1 and call_id is null and refusal_code is null", [requestId]));
    const message = error instanceof Error ? error.message : String(error);
    log(organizationId, `delivery ${deliveryId} not placed: ${message}`);
    return refuse(502, "voice_unavailable", "The voice process did not answer. The CRM will try again.");
  }
}

interface Earlier {
  id: string;
  call_id: string | null;
  refusal_code: string | null;
}

/** O primeiro pedido com esta chave ou esta entrega, nesta organização. */
function findEarlier(q: OrgQuery, idempotencyKey: string, deliveryId: string): Promise<Earlier | null> {
  return q.one<Earlier>("select id, call_id, refusal_code from crm_call_requests where idempotency_key = $1 or delivery_id = $2 order by created_at limit 1", [idempotencyKey, deliveryId]);
}

/** A resposta do primeiro pedido, com o mesmo status e a mesma ligação, marcada como repetida. */
function replay(earlier: Earlier): CrmCallRequestAnswer {
  if (earlier.call_id) return answer(200, { callId: earlier.call_id, requestId: earlier.id, repeated: true });
  if (earlier.refusal_code) return answer(422, { code: earlier.refusal_code, message: "This request was already refused by the outbound policy.", requestId: earlier.id, repeated: true });
  return refuse(409, "in_progress", "This request is already being handled.");
}
