import { CRM_CALL_REQUEST_SETTING, crmConsentGranted, decryptSecret, toE164, verifyCrmSignature, withOrg } from "@deskvoice/core";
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

  const deliveryHeader = headers.get("x-webhook-delivery");
  const signature = verifyCrmSignature(secret, headers.get("x-webhook-signature"), deliveryHeader, rawBody, deps.clock.now());
  if (signature !== "ok") return refuse(401, `signature_${signature}`, "The request signature does not match the CRM call request secret.");

  let parsed: z.infer<typeof envelope>;
  try {
    parsed = envelope.parse(JSON.parse(rawBody));
  } catch {
    return refuse(400, "invalid_body", "The request body is not the CRM automation envelope.");
  }
  if (parsed.delivery_id !== deliveryHeader) return refuse(400, "invalid_body", "The delivery in the body is not the one that was signed.");

  const phone = parsed.data.contact?.phone_number ? toE164(parsed.data.contact.phone_number) : null;
  if (!phone) return refuse(422, "invalid_number", "The contact of this event has no valid phone number.");
  if (!crmConsentGranted(parsed.data.lead?.custom_fields?.[config.data.consentField])) {
    log(organizationId, `delivery ${parsed.delivery_id} refused: no consent in field "${config.data.consentField}"`);
    return refuse(422, "no_consent", `The deal has no affirmative answer in the "${config.data.consentField}" field, so the agent does not call.`);
  }

  // Uma linha por entrega, antes de discar: a repetição do CRM acha a linha e não disca de novo.
  const claimed = await withOrg(deps.db, organizationId, async (q) => {
    const fresh = await q.one<{ id: string }>("insert into crm_call_requests (organization_id, delivery_id) values ($1, $2) on conflict (organization_id, delivery_id) do nothing returning id", [organizationId, parsed.delivery_id]);
    if (fresh) return { fresh: true as const };
    const seen = await q.one<{ call_id: string | null; refusal_code: string | null }>("select call_id, refusal_code from crm_call_requests where delivery_id = $1", [parsed.delivery_id]);
    return { fresh: false as const, seen };
  });
  if (!claimed.fresh) {
    if (claimed.seen?.call_id) return answer(200, { callId: claimed.seen.call_id, repeated: true });
    if (claimed.seen?.refusal_code) return refuse(422, claimed.seen.refusal_code, "This delivery was already refused by the outbound policy.");
    return refuse(409, "in_progress", "This delivery is already being handled.");
  }

  try {
    const { callId } = await voiceRequest(deps, "POST", "/calls/outbound", callIdSchema, { organizationId, agentId: config.data.agentId, toE164: phone });
    await withOrg(deps.db, organizationId, (q) => q.exec("update crm_call_requests set call_id = $2 where delivery_id = $1", [parsed.delivery_id, callId]));
    return answer(200, { callId });
  } catch (error) {
    if (error instanceof ApiError && error.status === 422) {
      // A política recusou: a chamada `refused` já está gravada no processo de voz.
      await withOrg(deps.db, organizationId, (q) => q.exec("update crm_call_requests set refusal_code = $2 where delivery_id = $1", [parsed.delivery_id, error.code.slice(0, 60)]));
      return refuse(422, error.code, error.message);
    }
    // O processo de voz não respondeu: a entrega fica livre para a repetição do CRM tentar de novo.
    await withOrg(deps.db, organizationId, (q) => q.exec("delete from crm_call_requests where delivery_id = $1 and call_id is null and refusal_code is null", [parsed.delivery_id]));
    const message = error instanceof Error ? error.message : String(error);
    log(organizationId, `delivery ${parsed.delivery_id} not placed: ${message}`);
    return refuse(502, "voice_unavailable", "The voice process did not answer. The CRM will try again.");
  }
}
