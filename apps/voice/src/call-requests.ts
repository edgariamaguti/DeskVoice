import {
  CALL_REQUEST_COLUMNS,
  CALL_REQUEST_EXPIRE_AFTER_MINUTES,
  CALL_REQUESTS_CHANNEL,
  dueCallRequests,
  enqueueTask,
  isCallBackRefusalCode,
  listen,
  settleCallRequest,
  withOrg,
  type CallRequestDialRefusal,
  type CallRequestRow,
} from "@deskvoice/core";
import { messageOf } from "./log";
import { startOutboundCall, type OutboundDeps } from "./outbound";
import { realSchedule, type Schedule } from "./transport";

/**
 * O pedido de ligação do DeskcommCRM, do lado do processo de voz (registro 0023, fatia 3b). A rota
 * pública grava o pedido `due` e avisa no canal `call_requests`; aqui a linha é reivindicada (`skip
 * locked`: dois processos de voz nunca pegam a mesma) e vira chamada **só por `startOutboundCall`**,
 * que confere a política de saída na mesma transação que cria a chamada.
 *
 * Uma tentativa por pedido. O pedido `due` há mais de 15 minutos (`CALL_REQUEST_EXPIRE_AFTER_MINUTES`)
 * vira `expired`, sem discar: quem pediu contato há meia hora não recebe a ligação como se fosse agora.
 * Fora da janela de horário, a política recusa, e a pendência "Retornar para" é aberta na hora.
 */

export interface CallRequests {
  /** Varre as linhas `due` agora. Resolve quando a varredura (e a que ela pediu) termina. */
  sweep(): Promise<void>;
  close(): Promise<void>;
}

const RELISTEN_MS = 1000;
const MINUTE_MS = 60 * 1000;
const SWEEP_BATCH = 50;

const dialRefusalOf = (code: string): CallRequestDialRefusal | null => (isCallBackRefusalCode(code) && code !== "invalid_number" ? code : null);

/** Reivindica e resolve UM pedido `due`, na organização dele. Sem a linha (outro processo a tem, ou já saiu), nada. */
export async function placeCallRequest(deps: OutboundDeps, organizationId: string, callRequestId: string): Promise<void> {
  const { db, clock, log } = deps;
  await withOrg(db, organizationId, async (q) => {
    // `for no key update`, e não `for update`: a chamada nova aponta para esta linha
    // (`calls.call_request_id`), e a chave estrangeira pede uma trava de chave nela, numa conexão à
    // parte (`startOutboundCall`). Com `for update`, as duas esperariam uma pela outra para sempre.
    const row = await q.one<CallRequestRow>(`select ${CALL_REQUEST_COLUMNS} from call_requests where id = $1 and status = 'due' for no key update skip locked`, [callRequestId]);
    if (!row) return;
    const now = clock.now();

    if (row.due_at.getTime() < now.getTime() - CALL_REQUEST_EXPIRE_AFTER_MINUTES * MINUTE_MS) {
      await settleCallRequest(q, row, { action: "expired" }, now);
      return;
    }
    if (row.to_e164 === null) {
      // O número foi apagado a pedido do titular (o apagamento já cancela).
      await q.exec("update call_requests set status = 'cancelled' where id = $1", [row.id]);
      return;
    }
    if (row.agent_id === null) {
      await settleCallRequest(q, row, { action: "refused", refusalCode: "agent_not_found" }, now);
      return;
    }

    // Cada pedido cria no máximo uma chamada. Se ela já existe, o processo caiu depois de discar e
    // antes de gravar: não disca de novo, e a revisão daquela chamada resolve o resultado.
    const before = await q.one<{ id: string }>("select id from calls where call_request_id = $1 order by started_at, id limit 1", [row.id]);
    if (before) {
      await q.exec("update call_requests set status = 'placed', result_call_id = $2 where id = $1", [row.id, before.id]);
      await enqueueTask(q, { kind: "review_call", payload: {}, callId: before.id, runAt: now });
      return;
    }

    const result = await startOutboundCall(deps, { organizationId, agentId: row.agent_id, toE164: row.to_e164, callRequestId: row.id });
    const created = (await q.one<{ id: string }>("select id from calls where call_request_id = $1 order by started_at, id limit 1", [row.id]))?.id;

    if ("callId" in result) {
      await settleCallRequest(q, row, { action: "placed", callId: result.callId }, clock.now());
      return;
    }
    const refusalCode = dialRefusalOf(result.code) ?? "originate_failed";
    if (dialRefusalOf(result.code) === null) log("error", "unexpected refusal code from the outbound call", { callRequestId: row.id, code: result.code });
    await settleCallRequest(q, row, { action: "refused", refusalCode, ...(created !== undefined && { callId: created }) }, clock.now());
  });
}

/**
 * Escuta o canal `call_requests` e varre os pedidos `due`: ao subir, a cada aviso e a cada vez que a
 * escuta reabre (um aviso pode ter passado com ela fechada). Uma varredura de cada vez por processo.
 */
export async function startCallRequests(deps: OutboundDeps & { schedule?: Schedule }): Promise<CallRequests> {
  const schedule = deps.schedule ?? realSchedule;
  const { db, log } = deps;
  let closed = false;
  let stop: (() => Promise<void>) | undefined;
  let cancelRelisten: (() => void) | undefined;
  let running: Promise<void> | undefined;
  let again = false;

  async function sweepOnce(): Promise<void> {
    for (const row of await dueCallRequests(db, SWEEP_BATCH)) {
      if (closed) return;
      try {
        await placeCallRequest(deps, row.organizationId, row.id);
      } catch (error) {
        // A linha volta a `due` (a transação desfez): a próxima varredura tenta de novo, até expirar.
        log("error", "could not place the call request", { callRequestId: row.id, error: messageOf(error) });
      }
    }
  }

  function sweep(): Promise<void> {
    if (closed) return Promise.resolve();
    if (running) {
      again = true;
      return running;
    }
    running = (async () => {
      try {
        do {
          again = false;
          await sweepOnce();
        } while (again && !closed);
      } catch (error) {
        log("error", "could not sweep the call requests", { error: messageOf(error) });
      } finally {
        running = undefined;
      }
    })();
    return running;
  }

  async function open(): Promise<void> {
    stop = await listen(
      db,
      CALL_REQUESTS_CHANNEL,
      () => void sweep(),
      (error) => {
        log("error", "call-requests listener lost; reopening", { error: error.message });
        stop = undefined;
        reopen();
      },
    );
    void sweep();
  }

  function reopen(): void {
    if (closed) return;
    cancelRelisten = schedule(() => {
      open().catch((error: unknown) => {
        log("error", "could not reopen the call-requests listener; will retry", { error: messageOf(error) });
        reopen();
      });
    }, RELISTEN_MS);
  }

  await open();

  return {
    sweep,
    async close() {
      closed = true;
      cancelRelisten?.();
      await stop?.();
      await running;
    },
  };
}
