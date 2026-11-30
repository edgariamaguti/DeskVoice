import { recordOrgEvent } from "./events";
import { toE164 } from "./phone";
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

/** O que a integração precisa para ligar. Sem os três, todo pedido é recusado com `not_configured`. */
export interface CallRequestSettings {
  agentId: string | null;
  consentField: string | null;
  consentValue: string | null;
}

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

/** Lê o que a integração tem configurado. Sem chave, nada configurado. */
export async function callRequestSettings(q: OrgQuery): Promise<CallRequestSettings> {
  const row = await q.one<{ agent_id: string | null; consent_field: string | null; consent_value: string | null }>(
    "select agent_id, consent_field, consent_value from integration_keys where kind = 'deskcomm_call_requests'",
  );
  return { agentId: row?.agent_id ?? null, consentField: row?.consent_field ?? null, consentValue: row?.consent_value ?? null };
}

/**
 * Grava o agente e a regra do consentimento da integração. A chave precisa existir. O agente tem de
 * ser desta organização (a chave estrangeira composta garante). Grava `integration_settings_changed`
 * na auditoria, com o antes e o depois.
 */
export async function setCallRequestSettings(q: OrgQuery, settings: CallRequestSettings, now: Date, actorUserId: string | null): Promise<"saved" | "no_key"> {
  const before = await q.one<{ agent_id: string | null; consent_field: string | null; consent_value: string | null }>(
    "select agent_id, consent_field, consent_value from integration_keys where kind = 'deskcomm_call_requests' for update",
  );
  if (!before) return "no_key";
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
      before: { agentId: before.agent_id, consentField: before.consent_field, consentValue: before.consent_value },
      after: settings,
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
 * A ordem das recusas é a da pergunta "por que não ligou?": integração sem agente ou sem regra,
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
  const read = settings.consentField === null ? null : consentValueOf(delivery.customFields[settings.consentField]);
  const to = delivery.phone === null ? null : toE164(delivery.phone);

  let refusal: CallRequestArrivalRefusal | null = null;
  if (settings.agentId === null || settings.consentField === null || settings.consentValue === null) refusal = "not_configured";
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
                                consent_field, consent_value, requested_at, due_at, status, refusal_code, created_at)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $11)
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
