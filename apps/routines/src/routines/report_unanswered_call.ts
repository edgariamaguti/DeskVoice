import { withOrg, type OrgQuery } from "@deskvoice/core";
import type { Routine } from "../types";
import { enqueueCrmNote } from "./deliver_crm_note";
import { enqueueCrmUnanswered } from "./deliver_crm_unanswered";
import { enqueueCallReports } from "./deliver_webhook";

/**
 * Avisa quem pediu a ligação de que ninguém atendeu (issue 769).
 *
 * A ligação feita que ninguém atendeu termina no transporte, sem passar por `summarize_call`: sem
 * esta rotina, nem o relatório aos webhooks (`call.report`) nem a nota no CRM saíam, e quem pediu a
 * ligação não ficava sabendo. Ela só põe os dois na fila, pelos mesmos caminhos das outras
 * ligações, e cada um continua desligado de fábrica. Não chama modelo e não gasta. Com o conector do
 * DeskcommCRM, entra também o aviso ao CRM (`deliver_crm_unanswered`), que dispara lá a automação
 * de ligação feita não atendida.
 *
 * Ficam de fora a religação (`call_back_of`), cujo resultado a revisão já grava na ligação original,
 * e a ligação recebida em que quem ligou desistiu antes de atender: ali ninguém pediu ligação.
 */
export async function reportUnansweredCall(q: OrgQuery, callId: string, now: Date): Promise<"queued" | "skipped"> {
  const call = await q.one<{ eligible: boolean }>(
    "select direction = 'outbound' and end_reason = 'no_answer' and call_back_of is null and erased_at is null as eligible from calls where id = $1",
    [callId],
  );
  if (!call?.eligible) return "skipped";
  await enqueueCallReports(q, callId, now);
  await enqueueCrmNote(q, callId, now);
  await enqueueCrmUnanswered(q, callId, now);
  return "queued";
}

const routine: Routine = {
  kind: "report_unanswered_call",
  async run(task, deps) {
    const { callId } = task;
    if (callId === null) throw new Error("report_unanswered_call needs a task with callId");
    await withOrg(deps.db, task.organizationId, (q) => reportUnansweredCall(q, callId, deps.clock.now()));
  },
};

export default routine;
