// O Playground de Ligação no painel (spec de 16/12/2026): a biblioteca de cenários e o histórico
// das sessões. Quem cria a chamada é o processo de voz (`POST /calls/web` com `playground`); aqui
// se lê e se grava só o que é do painel: os cenários, a avaliação e a marca de referência.
import { detectPlayground, detectedChecklist, playgroundEvaluation, type OrgQuery } from "@deskvoice/core";
import { z } from "zod";
import { notFound } from "./context";

export const SCENARIO_COLUMNS = `id, slug, name, description, persona, script, criteria, created_at as "createdAt", updated_at as "updatedAt"`;

// O custo é o da ligação (`calls.cost_cents`), que soma o extrato inteiro dela (voz, filtro,
// analista); a transcrição e os eventos moram em `call_events`, pelo `callId`.
export const SESSION_COLUMNS = `s.id, s.agent_id as "agentId", a.name as "agentName", s.scenario_id as "scenarioId", sc.name as "scenarioName",
  s.call_id as "callId", s.user_id as "userId", s.real_effects as "realEffects",
  s.evaluation, s.rated_at as "ratedAt", s.is_golden as "isGolden", s.created_at as "createdAt",
  c.status, c.started_at as "startedAt", c.ended_at as "endedAt", c.cost_cents as "costCents"`;

const FROM_SESSIONS = `from playground_sessions s
  join calls c on c.organization_id = s.organization_id and c.id = s.call_id
  left join agents a on a.organization_id = s.organization_id and a.id = s.agent_id
  left join playground_scenarios sc on sc.organization_id = s.organization_id and sc.id = s.scenario_id`;

export const playgroundSessionBody = z.strictObject({
  agentId: z.uuid(),
  scenarioId: z.uuid().nullable().default(null),
  realEffects: z.boolean().default(false),
});

export const playgroundSessionPatch = z.strictObject({
  evaluation: playgroundEvaluation.optional(),
  isGolden: z.boolean().optional(),
});

export async function requireScenario(q: OrgQuery, scenarioId: string): Promise<void> {
  if (!(await q.one("select 1 from playground_scenarios where id = $1", [scenarioId]))) throw notFound();
}

/** As sessões da organização, mais novas primeiro, para o histórico da tela. */
export async function listPlaygroundSessions(q: OrgQuery) {
  return q.many<Record<string, unknown>>(`select ${SESSION_COLUMNS} ${FROM_SESSIONS} order by s.created_at desc, s.id desc limit 200`);
}

export async function playgroundSession(q: OrgQuery, sessionId: string) {
  const row = await q.one<Record<string, unknown>>(`select ${SESSION_COLUMNS} ${FROM_SESSIONS} where s.id = $1`, [sessionId]);
  if (!row) throw notFound();
  return row;
}

/**
 * O detalhe de uma sessão: os campos da lista mais o que a detecção automática leu dos eventos da
 * ligação (preço falado, horário marcado/remarcado, transferência, próximo passo, ferramentas
 * seguradas), para a avaliação vir pré-preenchida.
 */
export async function playgroundSessionDetail(q: OrgQuery, sessionId: string) {
  const session = await playgroundSession(q, sessionId);
  const callId = typeof session.callId === "string" ? session.callId : "";
  const events = await q.many<{ kind: string; payload: Record<string, unknown> }>("select kind, payload from call_events where call_id = $1 order by id", [callId]);
  const detected = detectPlayground(events);
  return { ...session, detected, suggested: detectedChecklist(detected) };
}

/** A sessão existe e é desta organização; devolve o `call_id` dela. */
export async function requirePlaygroundSession(q: OrgQuery, sessionId: string): Promise<{ callId: string }> {
  const row = await q.one<{ call_id: string }>("select call_id from playground_sessions where id = $1", [sessionId]);
  if (!row) throw notFound();
  return { callId: row.call_id };
}
