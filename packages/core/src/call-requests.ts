import { CALL_BACK_FAILED_REASON, type CallBackRefusalCode } from "./call-backs";
import { lockCall } from "./erasures";
import { recordEvent, recordOrgEvent } from "./events";
import { createFollowUp } from "./follow-ups";
import { toE164 } from "./phone";
import { spokenLanguageOf, type SpokenLanguage } from "./spoken-language";
import type { Db, OrgQuery } from "./types";
import { withSystem } from "./with-org";

/**
 * O pedido de ligação que chega do DeskcommCRM (registro 0023, fatia 3). O caminho tem dois donos, e
 * só o último fala com o Asterisk:
 *
 * 1. a rota pública confere a assinatura e chama `receiveCallRequest`, que aceita (`due`) ou recusa
 *    (`refused`, com o motivo) e avisa no canal `call_requests`;
 * 2. o processo de voz reivindica a linha `due` e chama `startOutboundCall`, que confere a política de
 *    saída (`checkOutboundAllowed`) na mesma transação que cria a chamada.
 *
 * Cada pedido é de um número só. Não há lote, nem importação, nem fila que espera a janela abrir.
 */

/** O canal do `pg_notify` que acorda o processo de voz. */
export const CALL_REQUESTS_CHANNEL = "call_requests";
/** Um pedido aceito por número, nesta janela. */
export const CALL_REQUEST_PER_NUMBER_HOURS = 24;
/** O pedido `due` que não virou ligação neste prazo expira, sem discar. */
export const CALL_REQUEST_EXPIRE_AFTER_MINUTES = 15;

export type CallRequestStatus = "due" | "placed" | "refused" | "expired" | "cancelled";

/** As recusas da chegada: nenhuma delas cria chamada. */
export const CALL_REQUEST_ARRIVAL_REFUSALS = ["not_configured", "no_consent", "invalid_number", "recently_requested"] as const;
export type CallRequestArrivalRefusal = (typeof CALL_REQUEST_ARRIVAL_REFUSALS)[number];

/**
 * O que a integração precisa para ligar: o agente, o campo do consentimento, o valor que conta como sim
 * e o texto que a pessoa aceitou. Sem os quatro, todo pedido é recusado com `not_configured`.
 */
export interface CallRequestSettings {
  agentId: string | null;
  consentField: string | null;
  consentValue: string | null;
  /** O texto da versão em vigor, como aparece no formulário. */
  consentText: string | null;
}

/** As configurações como a tela as lê: com a versão do texto em vigor. */
export interface CallRequestSettingsView extends CallRequestSettings {
  consentTextVersion: number | null;
}

/** O teto do texto do consentimento, o mesmo da coluna. */
export const CONSENT_TEXT_MAX = 4000;

/** O envio do CRM, já conferido pela assinatura e lido pelo esquema da rota. */
export interface CallRequestDelivery {
  deliveryId: string;
  occurredAt: Date | null;
  phone: string | null;
  leadId: string | null;
  contactId: string | null;
  customFields: Record<string, unknown>;
}

export type CallRequestResult =
  | { status: "accepted"; id: string }
  | { status: "duplicate"; id: string; current: CallRequestStatus }
  | { status: "refused"; id: string; reason: CallRequestArrivalRefusal };

const MAX_TEXT = 100;
const HOUR_MS = 60 * 60 * 1000;

/** O valor do campo como texto comparável: `true` e `"true"` são o mesmo sim. Outro tipo não conta. */
export function consentValueOf(value: unknown): string | null {
  if (typeof value === "string") return value.trim().slice(0, MAX_TEXT);
  if (typeof value === "boolean" || typeof value === "number") return String(value);
  return null;
}

/** A versão em vigor do texto do consentimento: a de número maior. */
async function currentConsentText(q: OrgQuery): Promise<{ id: string; version: number; body: string } | null> {
  return q.one<{ id: string; version: number; body: string }>(
    "select id, version, body from integration_consent_texts where kind = 'deskcomm_call_requests' order by version desc limit 1",
  );
}

/** Lê o que a integração tem configurado. Sem chave, nada configurado. */
export async function callRequestSettings(q: OrgQuery): Promise<CallRequestSettingsView> {
  const row = await q.one<{ agent_id: string | null; consent_field: string | null; consent_value: string | null }>(
    "select agent_id, consent_field, consent_value from integration_keys where kind = 'deskcomm_call_requests'",
  );
  const text = row ? await currentConsentText(q) : null;
  return {
    agentId: row?.agent_id ?? null,
    consentField: row?.consent_field ?? null,
    consentValue: row?.consent_value ?? null,
    consentText: text?.body ?? null,
    consentTextVersion: text?.version ?? null,
  };
}

/**
 * Grava o agente e a regra do consentimento da integração. A chave precisa existir. O agente tem de
 * ser desta organização (a chave estrangeira composta garante). O texto que mudou vira uma versão
 * nova, e as antigas ficam; o mesmo texto não cria versão. Nenhum texto é apagado: ele só é trocado
 * por outro. Grava `integration_settings_changed` na auditoria, com o antes e o depois.
 */
export async function setCallRequestSettings(q: OrgQuery, settings: CallRequestSettings, now: Date, actorUserId: string | null): Promise<"saved" | "no_key"> {
  const before = await q.one<{ agent_id: string | null; consent_field: string | null; consent_value: string | null }>(
    "select agent_id, consent_field, consent_value from integration_keys where kind = 'deskcomm_call_requests' for update",
  );
  if (!before) return "no_key";
  const text = settings.consentText === null ? null : settings.consentText.trim().slice(0, CONSENT_TEXT_MAX);
  const current = await currentConsentText(q);
  let version = current?.version ?? null;
  if (text !== null && text !== "" && text !== current?.body) {
    version = (current?.version ?? 0) + 1;
    await q.exec(
      "insert into integration_consent_texts (organization_id, kind, version, body, created_at, created_by_user_id) values ($1, 'deskcomm_call_requests', $2, $3, $4, $5)",
      [q.organizationId, version, text, now, actorUserId],
    );
  }
  await q.exec("update integration_keys set agent_id = $1, consent_field = $2, consent_value = $3 where kind = 'deskcomm_call_requests'", [
    settings.agentId,
    settings.consentField,
    settings.consentValue,
  ]);
  await recordOrgEvent(
    q,
    "integration_settings_changed",
    {
      kind: "deskcomm_call_requests",
      before: { agentId: before.agent_id, consentField: before.consent_field, consentValue: before.consent_value, consentTextVersion: current?.version ?? null },
      after: { agentId: settings.agentId, consentField: settings.consentField, consentValue: settings.consentValue, consentTextVersion: version },
    },
    now,
    actorUserId,
  );
  return "saved";
}

/**
 * Recebe um envio já conferido pela assinatura, na transação de `q`, presa à organização da chave.
 * Grava uma linha em `call_requests` em todo caso: aceito nasce `due` e acorda o processo de voz;
 * recusado nasce `refused`, com o motivo, e não liga. O mesmo `delivery_id` (retentativa ou
 * Reenviar do CRM) devolve a linha que já existe, sem criar outra nem acordar ninguém.
 *
 * A ordem das recusas é a da pergunta "por que não ligou?": integração sem agente, sem regra ou sem
 * o texto aceito,
 * consentimento que não é o sim configurado, número que não é telefone, e o mesmo número com um
 * pedido aceito nas últimas 24 horas.
 */
export async function receiveCallRequest(
  q: OrgQuery,
  input: { integrationKeyId: string; delivery: CallRequestDelivery; now: Date },
): Promise<CallRequestResult> {
  const { delivery, now } = input;
  const existing = await q.one<{ id: string; status: CallRequestStatus }>("select id, status from call_requests where delivery_id = $1", [delivery.deliveryId]);
  if (existing) return { status: "duplicate", id: existing.id, current: existing.status };

  const settings = await callRequestSettings(q);
  const text = await currentConsentText(q);
  const read = settings.consentField === null ? null : consentValueOf(delivery.customFields[settings.consentField]);
  const to = delivery.phone === null ? null : toE164(delivery.phone);

  let refusal: CallRequestArrivalRefusal | null = null;
  if (settings.agentId === null || settings.consentField === null || settings.consentValue === null || text === null) refusal = "not_configured";
  else if (read !== settings.consentValue) refusal = "no_consent";
  else if (to === null) refusal = "invalid_number";
  else {
    // A trava por número: dois envios juntos para o mesmo telefone não passam os dois.
    await q.exec("select pg_advisory_xact_lock(hashtextextended($1, 0))", [`deskvoice:call_requests:${q.organizationId}:${to}`]);
    const recent = await q.one(
      "select 1 from call_requests where to_e164 = $1 and status in ('due', 'placed') and created_at > $2",
      [to, new Date(now.getTime() - CALL_REQUEST_PER_NUMBER_HOURS * HOUR_MS)],
    );
    if (recent) refusal = "recently_requested";
  }

  const row = await q.one<{ id: string }>(
    `insert into call_requests (organization_id, integration_key_id, delivery_id, agent_id, to_e164, crm_lead_id, crm_contact_id,
                                consent_field, consent_value, requested_at, due_at, status, refusal_code, created_at, consent_text_id)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $11, $14)
     on conflict (organization_id, delivery_id) do nothing returning id`,
    [
      q.organizationId,
      input.integrationKeyId,
      delivery.deliveryId,
      settings.agentId,
      to,
      delivery.leadId?.slice(0, MAX_TEXT) ?? null,
      delivery.contactId?.slice(0, MAX_TEXT) ?? null,
      settings.consentField,
      read,
      delivery.occurredAt ?? now,
      now,
      refusal === null ? "due" : "refused",
      refusal,
      text?.id ?? null,
    ],
  );
  if (!row) {
    // O mesmo envio chegou duas vezes ao mesmo tempo, e o outro gravou primeiro.
    const winner = await q.one<{ id: string; status: CallRequestStatus }>("select id, status from call_requests where delivery_id = $1", [delivery.deliveryId]);
    if (!winner) throw new Error("receiveCallRequest: the delivery was neither inserted nor found");
    return { status: "duplicate", id: winner.id, current: winner.status };
  }
  if (refusal !== null) return { status: "refused", id: row.id, reason: refusal };
  await q.exec("select pg_notify($1, $2)", [CALL_REQUESTS_CHANNEL, row.id]);
  return { status: "accepted", id: row.id };
}

/**
 * Os pedidos `due` de todas as organizações, os mais antigos primeiro: a varredura do processo de voz.
 * Só o id e a organização; cada linha é reivindicada depois, dentro de `withOrg` da organização dela.
 */
export async function dueCallRequests(db: Db, limit: number): Promise<Array<{ id: string; organizationId: string }>> {
  const rows = await withSystem(db, (q) =>
    q.many<{ id: string; organization_id: string }>("select id, organization_id from call_requests where status = 'due' order by due_at, id limit $1", [limit]),
  );
  return rows.map((row) => ({ id: row.id, organizationId: row.organization_id }));
}

/**
 * A linha fixa somada às instruções do agente quando a ligação nasceu de um pedido (`calls.call_request_id`
 * não nulo), na língua do agente. Nada do CRM entra por aqui (registro 0022): o agente sabe só que está
 * retornando um pedido de contato.
 */
export const CALL_REQUEST_INSTRUCTION: Record<SpokenLanguage, string> = {
  "pt-BR": "Esta é uma ligação de retorno: a pessoa pediu contato pelo formulário da empresa há poucos minutos. Apresente-se, diga que está retornando o pedido dela e pergunte como pode ajudar.",
  en: "This is a return call: the person asked to be contacted through the company form a few minutes ago. Introduce yourself, say that you are following up on their request, and ask how you can help.",
  es: "Esta es una llamada de retorno: la persona pidió contacto por el formulario de la empresa hace pocos minutos. Preséntese, diga que está respondiendo a su pedido y pregunte cómo puede ayudar.",
};

/** A linha do pedido na língua de um agente (`agents.language`, texto livre como `en-US`). */
export const callRequestInstruction = (agentLanguage: unknown): string => CALL_REQUEST_INSTRUCTION[spokenLanguageOf(agentLanguage)];

/** Uma linha de `call_requests`, como o processo de voz e a revisão a leem. */
export interface CallRequestRow {
  id: string;
  agent_id: string | null;
  to_e164: string | null;
  delivery_id: string;
  consent_field: string | null;
  consent_value: string | null;
  /** A versão do texto aceito que valia quando o pedido chegou. */
  consent_text_version: number | null;
  requested_at: Date;
  due_at: Date;
  status: CallRequestStatus;
  result_call_id: string | null;
}
export const CALL_REQUEST_COLUMNS =
  "id, agent_id, to_e164, delivery_id, consent_field, consent_value, (select t.version from integration_consent_texts t where t.id = consent_text_id) as consent_text_version, requested_at, due_at, status, result_call_id";

/** Os códigos que a discagem pode dar ao pedido: os da política, os de antes da chamada e a falha de originar. */
export type CallRequestDialRefusal = Exclude<CallBackRefusalCode, "invalid_number">;

export const CALL_REQUEST_FAILED_PHRASE = "o pedido de ligação do CRM não virou ligação";
export const callRequestFailedTitle = (caller: string, reason: keyof typeof CALL_BACK_FAILED_REASON): string =>
  `Retornar para ${caller}: ${CALL_REQUEST_FAILED_PHRASE}: ${CALL_BACK_FAILED_REASON[reason]}`;
export const CALL_REQUEST_FAILED_DETAILS =
  "Aberta pelo pedido de ligação do DeskcommCRM: a pessoa pediu contato pelo formulário, e a ligação não aconteceu. Veja a linha do tempo da ligação.";

/** O que aconteceu com o pedido, para `settleCallRequest`. */
export type CallRequestOutcome =
  | { action: "placed"; callId: string }
  | { action: "refused"; refusalCode: CallRequestDialRefusal; callId?: string }
  | { action: "expired" }
  | { action: "answered"; callId: string }
  | { action: "not_answered"; callId: string };

/**
 * Grava o desfecho do pedido, na transação de `q`, que já segura a linha de `call_requests`:
 *
 * - `placed`: a linha vira `placed` com a chamada, e a linha do tempo da chamada ganha `call_request`,
 *   com o que autorizou a ligação (a entrega, o campo e o valor lidos, a hora do pedido);
 * - `refused`: a linha vira `refused` com o código. Se a chamada existe (recusa da política, ou falha
 *   de originar), ela também ganha `call_request`, e a pendência "Retornar para" é aberta nela, menos
 *   para `do_not_call`;
 * - `expired`: a linha vira `expired`, sem discar. Não há chamada onde abrir pendência: o pedido fica
 *   com o estado, para a tela;
 * - `answered`: fim;
 * - `not_answered`: a pendência "Retornar para" na chamada. Uma tentativa por pedido: não há outra.
 *
 * A pendência é uma por chamada (`source = 'review_call'`, a mesma regra do supervisor). Chamada apagada
 * a pedido do titular não recebe pendência: ela traria o número de volta.
 */
export async function settleCallRequest(q: OrgQuery, row: CallRequestRow, outcome: CallRequestOutcome, now: Date): Promise<void> {
  if (outcome.action === "placed") {
    await q.exec("update call_requests set status = 'placed', result_call_id = $2 where id = $1", [row.id, outcome.callId]);
    await recordRequestEvent(q, row, outcome.callId, now);
    return;
  }
  if (outcome.action === "refused") {
    await q.exec("update call_requests set status = 'refused', refusal_code = $2, result_call_id = $3 where id = $1", [row.id, outcome.refusalCode, outcome.callId ?? null]);
    if (outcome.callId === undefined) return;
    await recordRequestEvent(q, row, outcome.callId, now);
    if (outcome.refusalCode !== "do_not_call") await openFollowUp(q, row, outcome.callId, outcome.refusalCode, now);
    return;
  }
  if (outcome.action === "expired") {
    await q.exec("update call_requests set status = 'expired' where id = $1", [row.id]);
    return;
  }
  if (outcome.action === "not_answered") await openFollowUp(q, row, outcome.callId, "not_answered", now);
}

async function recordRequestEvent(q: OrgQuery, row: CallRequestRow, callId: string, now: Date): Promise<void> {
  await recordEvent(
    q,
    callId,
    "call_request",
    {
      callRequestId: row.id,
      deliveryId: row.delivery_id,
      consentField: row.consent_field,
      consentValue: row.consent_value,
      consentTextVersion: row.consent_text_version,
      requestedAt: row.requested_at.toISOString(),
    },
    now,
  );
}

async function openFollowUp(q: OrgQuery, row: CallRequestRow, callId: string, reason: keyof typeof CALL_BACK_FAILED_REASON, now: Date): Promise<void> {
  const { erased } = await lockCall(q, callId);
  if (erased) return;
  const call = await q.one<{ to: string | null }>("select to_e164 as to from calls where id = $1", [callId]);
  if (!call?.to) return;
  if (await q.one("select 1 from follow_ups where call_id = $1 and source = 'review_call'", [callId])) return;
  await createFollowUp(
    q,
    { callId, agentId: row.agent_id, title: callRequestFailedTitle(call.to, reason), details: CALL_REQUEST_FAILED_DETAILS, dueAt: now, origin: { source: "review_call", case: "call_request_failed" } },
    now,
  );
}
