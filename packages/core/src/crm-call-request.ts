import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * O pedido de ligação que vem do DeskcommCRM (issue #330): uma regra de automação do CRM, com a
 * ação "chamar webhook", pede que o agente ligue para o contato do evento. A opção mora nesta chave
 * de `settings`, por organização. Ausente vale desligado: nenhum sistema de fora pede ligação sem o
 * operador configurar o segredo, o agente e o campo de autorização.
 *
 * A ligação sai pelo mesmo caminho de toda ligação de saída (`startOutboundCall`), com a política de
 * saída inteira: política ligada, janela, lista de não ligar, teto diário e tentativas por pessoa.
 */
export const CRM_CALL_REQUEST_SETTING = "deskcomm.call_request";

/** O tamanho máximo do nome do campo do negócio que traz a autorização. */
export const CRM_CONSENT_FIELD_MAX = 60;

/** O tamanho máximo da versão do texto de autorização que o negócio traz, e da chave de idempotência. */
export const CRM_CONSENT_VERSION_MAX = 100;
export const CRM_IDEMPOTENCY_KEY_MAX = 200;

/**
 * Quanto o carimbo do pedido pode estar longe do relógio daqui. O CRM recalcula o carimbo a cada
 * tentativa, então uma janela curta não atrapalha a repetição e impede reaproveitar um pedido antigo.
 */
export const CRM_CALL_REQUEST_MAX_SKEW_SECONDS = 300;

const AFFIRMATIVE = new Set(["true", "1", "yes", "y", "sim", "s", "on", "checked", "x"]);

/**
 * A pessoa autorizou? Só um valor afirmativo explícito conta. Ausente, vazio, "false" ou qualquer
 * outra coisa é "não": silêncio nunca vira autorização.
 */
export function crmConsentGranted(value: unknown): boolean {
  if (value === true) return true;
  if (typeof value === "number") return value === 1;
  if (typeof value !== "string") return false;
  return AFFIRMATIVE.has(value.trim().toLowerCase());
}

/**
 * A versão do texto que a pessoa aceitou, como o negócio a traz: texto não vazio ou número, até
 * `CRM_CONSENT_VERSION_MAX` caracteres. Ausente, vazio, longo demais ou de outro tipo é `null`: a
 * autorização sem a versão do texto não prova o que a pessoa aceitou, e o agente não liga.
 */
export function crmConsentVersion(value: unknown): string | null {
  const text = typeof value === "number" && Number.isFinite(value) ? String(value) : typeof value === "string" ? value.trim() : "";
  return text.length > 0 && text.length <= CRM_CONSENT_VERSION_MAX ? text : null;
}

/**
 * A chave do cabeçalho `Idempotency-Key`: de 1 a `CRM_IDEMPOTENCY_KEY_MAX` caracteres ASCII
 * visíveis, sem espaço. Fora disso é `null`, e o pedido é recusado antes de qualquer efeito.
 */
export function crmIdempotencyKey(header: string | null): string | null {
  if (header === null) return null;
  const key = header.trim();
  return key.length <= CRM_IDEMPOTENCY_KEY_MAX && /^[\x21-\x7e]+$/.test(key) ? key : null;
}

export type CrmSignatureCheck = "ok" | "missing" | "stale" | "mismatch";

/**
 * Confere a assinatura do CRM: `X-Webhook-Signature: t=<segundos>,v1=<hex>`, com
 * `v1 = HMAC-SHA256(segredo, "<t>.<entrega>.<corpo>")`, o formato da ação `call_webhook` do
 * DeskcommCRM. O corpo é o texto cru, como chegou: reformatar o JSON mudaria a assinatura.
 */
export function verifyCrmSignature(secret: string, header: string | null, deliveryId: string | null, rawBody: string, now: Date): CrmSignatureCheck {
  if (!header || !deliveryId) return "missing";
  const parts = new Map(
    header.split(",").map((part) => {
      const at = part.indexOf("=");
      return [part.slice(0, at).trim(), part.slice(at + 1).trim()] as const;
    }),
  );
  const stamp = parts.get("t");
  const given = parts.get("v1");
  if (!stamp || !given || !/^\d{1,12}$/.test(stamp) || !/^[0-9a-f]{64}$/i.test(given)) return "missing";
  if (Math.abs(now.getTime() / 1000 - Number(stamp)) > CRM_CALL_REQUEST_MAX_SKEW_SECONDS) return "stale";
  const expected = createHmac("sha256", secret).update(`${stamp}.${deliveryId}.${rawBody}`).digest();
  const received = Buffer.from(given, "hex");
  return received.length === expected.length && timingSafeEqual(received, expected) ? "ok" : "mismatch";
}
