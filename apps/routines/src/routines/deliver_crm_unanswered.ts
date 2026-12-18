import { MAX_TASK_ATTEMPTS, enqueueTask, recordEvent, withOrg, type OrgQuery } from "@deskvoice/core";
import { loadWhatsAppConnector, postUnansweredCallToDeskcomm, type UnansweredCallFailure, type WhatsAppConnector } from "@deskvoice/tools";
import { hasOrgAgenda } from "@deskvoice/tools/org-agenda";
import type { Routine } from "../types";

/**
 * Conta ao DeskcommCRM que a ligação feita pelo agente não foi atendida (issue 769). No CRM, isso
 * dispara o gatilho "Quando uma ligação feita não for atendida", com o qual a organização manda o
 * "tentamos te ligar" por outro canal.
 *
 * Vale para a organização cujo conector é o `deskcomm` com o endereço do CRM (`crmUrl`), o mesmo
 * critério que liga a agenda do CRM na ligação. Sem esse conector, nada entra na fila. Vai o número
 * de quem não atendeu, o `callId` e a hora do fim. O CRM só publica para contato que ele já conhece,
 * e publica uma vez por `callId`.
 */

/** As marcas de que o aviso desta ligação já entrou na fila, ou já foi tentado. */
const MARKS = ["crm_unanswered_sent", "crm_unanswered_failed", "crm_unanswered_skipped"] as const;

/**
 * Põe o aviso na fila, de dentro de `report_unanswered_call`. Uma vez por ligação: a tarefa, ou o
 * desfecho dela na linha do tempo, é a marca.
 */
export async function enqueueCrmUnanswered(q: OrgQuery, callId: string, at: Date): Promise<void> {
  if (!(await hasOrgAgenda(q))) return;
  const already = await q.one<{ n: number }>(
    `select (select count(*) from tasks where call_id = $1 and kind = 'deliver_crm_unanswered')
          + (select count(*) from call_events where call_id = $1 and kind = any($2)) as n`,
    [callId, MARKS],
  );
  if (Number(already?.n ?? 0) > 0) return;
  const taskId = await enqueueTask(q, { kind: "deliver_crm_unanswered", payload: {}, callId });
  await recordEvent(q, callId, "task_queued", { taskId, kind: "deliver_crm_unanswered" }, at);
}

/**
 * Avisa o CRM. Cada tentativa deixa `crm_unanswered_sent` ou `crm_unanswered_failed` na linha do
 * tempo. Como o CRM publica uma vez por `callId`, toda falha que pode passar volta à fila. O conector
 * que deixou de ser o do CRM entre a fila e o envio fica `crm_unanswered_skipped`, que não é falha.
 */
const routine: Routine = {
  kind: "deliver_crm_unanswered",
  async run(task, deps) {
    if (!task.callId) throw new Error("deliver_crm_unanswered needs a task with callId");
    const callId = task.callId;
    const attempt = task.attempts;
    const failed = (reason: UnansweredCallFailure | "erased" | "no_number", retrying: boolean, status?: number): Promise<void> =>
      withOrg(deps.db, task.organizationId, (q) =>
        recordEvent(q, callId, "crm_unanswered_failed", { reason, status: status ?? null, attempt, retrying }, deps.clock.now()),
      );

    type Ready = { refused: "erased" | "no_number" } | { connector: WhatsAppConnector | null; phone: string; endedAt: Date };
    const ready = await withOrg(deps.db, task.organizationId, async (q): Promise<Ready> => {
      const row = await q.one<{ to_e164: string | null; ended_at: Date | null; started_at: Date; erased: boolean }>(
        "select to_e164, ended_at, started_at, erased_at is not null as erased from calls where id = $1",
        [callId],
      );
      if (!row) throw new Error(`Call ${callId} not found in this organization`);
      if (row.erased) return { refused: "erased" };
      if (!row.to_e164) return { refused: "no_number" };
      return { connector: await loadWhatsAppConnector(q, deps.secretKey), phone: row.to_e164, endedAt: row.ended_at ?? row.started_at };
    });
    if ("refused" in ready) return failed(ready.refused, false);

    const result = await postUnansweredCallToDeskcomm(ready.connector, { phoneE164: ready.phone, callId, endedAt: ready.endedAt }, deps);
    if (result.ok) {
      return withOrg(deps.db, task.organizationId, (q) =>
        recordEvent(
          q,
          callId,
          "crm_unanswered_sent",
          { outcome: result.outcome, status: result.status, attempt, ...(result.reason !== undefined && { reason: result.reason }) },
          deps.clock.now(),
        ),
      );
    }
    if (result.reason === "no_crm") return withOrg(deps.db, task.organizationId, (q) => recordEvent(q, callId, "crm_unanswered_skipped", { reason: "no_crm" }, deps.clock.now()));
    const retrying = result.retry && attempt < MAX_TASK_ATTEMPTS;
    await failed(result.reason, retrying, result.status);
    if (retrying) throw new Error(`The CRM did not take the unanswered call: ${result.reason}${result.status !== undefined ? ` HTTP ${result.status}` : ""}`);
  },
};

export default routine;
