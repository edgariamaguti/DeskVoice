// O Playground de Ligação pelas rotas do painel: a biblioteca de cenários (vazia no começo, sem
// semeadura, pela decisão 0024, mais o CRUD), a sessão que vira chamada no processo de voz e a avaliação
// guardada no histórico (spec de 16/12/2026).
import { randomUUID } from "node:crypto";
import { withSystem } from "@deskvoice/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { call, createOrganization, createUser, insert, startPanel } from "../../../../../test/kit";
import { GET as listScenarios, POST as createScenario } from "./scenarios/route";
import { DELETE as deleteScenario, PATCH as patchScenario } from "./scenarios/[id]/route";
import { GET as listSessions, POST as createSession } from "./sessions/route";
import { GET as readSession, PATCH as patchSession } from "./sessions/[id]/route";

const panel = startPanel();
let org: string;
let otherOrg: string;
let agent: string;
let owner: { id: string; cookie: string };
let operator: { id: string; cookie: string };
let otherOwner: { id: string; cookie: string };

beforeAll(async () => {
  org = await createOrganization(panel.app, "Playground");
  otherOrg = await createOrganization(panel.app, "Outra");
  agent = await insert(panel.app, org, "insert into agents (organization_id, name, engine) values ($1, 'Lia', 'gemini-live') returning id", [org]);
  owner = await createUser(panel.app, org, "owner");
  operator = await createUser(panel.app, org, "operator");
  otherOwner = await createUser(panel.app, otherOrg, "owner");
});

afterAll(async () => {
  await panel.close();
});

const scenarioBody = (slug: string) => ({
  slug,
  name: "Meu cenário",
  description: "teste",
  persona: { name: "Bruna", business: "Salão", challenge: "", revenue: "", urgency: "" },
  script: [{ say: "Oi", goal: "abrir" }],
  criteria: ["Falou primeiro"],
});

async function createScenarioId(slug: string): Promise<string> {
  const created = await call(createScenario, { cookie: owner.cookie, method: "POST", body: scenarioBody(slug) });
  expect(created.status).toBe(200);
  return (created.data as { id: string }).id;
}

describe("playground: cenários", () => {
  it("a biblioteca começa vazia: nenhum cenário semeado, nem na segunda leitura", async () => {
    const first = await call(listScenarios, { cookie: operator.cookie });
    expect([first.status, first.data]).toEqual([200, []]);
    const second = await call(listScenarios, { cookie: operator.cookie });
    expect(second.data).toEqual([]);
  });

  it("operador não cria cenário; dono cria, lista, edita e apaga", async () => {
    const body = scenarioBody("meu-cenario");
    expect((await call(createScenario, { cookie: operator.cookie, method: "POST", body })).status).toBe(403);
    const created = await call(createScenario, { cookie: owner.cookie, method: "POST", body });
    expect(created.status).toBe(200);
    const id = (created.data as { id: string }).id;
    const listed = await call(listScenarios, { cookie: operator.cookie });
    expect(listed.data).toEqual([expect.objectContaining({ id, slug: "meu-cenario", name: "Meu cenário" })]);
    expect(Object.keys((listed.data as Array<Record<string, unknown>>)[0] ?? {})).not.toContain("isDefault");
    expect((await call(createScenario, { cookie: owner.cookie, method: "POST", body })).status).toBe(409);
    const edited = await call(patchScenario, { cookie: owner.cookie, method: "PATCH", params: { id }, body: { name: "Outro nome" } });
    expect(edited.status).toBe(200);
    expect((edited.data as { name: string }).name).toBe("Outro nome");
    expect((await call(deleteScenario, { cookie: owner.cookie, method: "DELETE", params: { id } })).status).toBe(200);
    expect((await call(deleteScenario, { cookie: owner.cookie, method: "DELETE", params: { id } })).status).toBe(404);
    expect((await call(listScenarios, { cookie: owner.cookie })).data).toEqual([]);
  });
});

describe("playground: sessões", () => {
  it("pede a chamada ao processo de voz com o cenário e os efeitos reais só para dono/admin", async () => {
    const scenarioId = await createScenarioId("para-a-sessao");
    panel.voice.respond = () => new Response(JSON.stringify({ callId: randomUUID(), token: "tok", playgroundSessionId: randomUUID() }), { status: 200, headers: { "content-type": "application/json" } });
    const forbidden = await call(createSession, { cookie: operator.cookie, method: "POST", body: { agentId: agent, scenarioId, realEffects: true } });
    expect(forbidden.status).toBe(403);
    const ok = await call(createSession, { cookie: operator.cookie, method: "POST", body: { agentId: agent, scenarioId, realEffects: false } });
    expect(ok.status).toBe(200);
    const data = ok.data as { sessionId: string; callId: string; ws: { path: string } };
    expect(data.sessionId).toEqual(expect.any(String));
    expect(data.ws.path).toBe("/voice-ws");
    const request = panel.voice.requests.at(-1);
    expect(request?.url).toContain("/calls/web");
    expect(request?.body).toMatchObject({ agentId: agent, playground: { scenarioId, realEffects: false } });
    // Cenário de outra organização: não existe para esta.
    const foreign = await withSystem(panel.app, (q) =>
      q.one<{ id: string }>("insert into playground_scenarios (organization_id, slug, name) values ($1, 'de-fora', 'De fora') returning id", [otherOrg]),
    );
    const refused = await call(createSession, { cookie: owner.cookie, method: "POST", body: { agentId: agent, scenarioId: foreign?.id ?? "", realEffects: false } });
    expect(refused.status).toBe(404);
  });

  it("a lista e o detalhe trazem a sessão com a ligação, e a avaliação fica guardada", async () => {
    const callId = await insert(panel.app, org, "insert into calls (organization_id, agent_id, direction, channel, status, started_at) values ($1, $2, 'inbound', 'web', 'completed', now()) returning id", [org, agent]);
    const scenarioId = await createScenarioId("para-o-historico");
    const sessionId = await insert(
      panel.app,
      org,
      "insert into playground_sessions (organization_id, agent_id, scenario_id, call_id, user_id) values ($1, $2, $3, $4, $5) returning id",
      [org, agent, scenarioId, callId, operator.id],
    );
    const list = await call(listSessions, { cookie: operator.cookie });
    expect(list.status).toBe(200);
    expect((list.data as Array<{ id: string }>).some((row) => row.id === sessionId)).toBe(true);
    const detail = await call(readSession, { cookie: operator.cookie, params: { id: sessionId } });
    expect(detail.data).toMatchObject({ id: sessionId, callId, realEffects: false, isGolden: false, agentName: "Lia" });
    const evaluated = await call(patchSession, {
      cookie: operator.cookie,
      method: "PATCH",
      params: { id: sessionId },
      body: { evaluation: { checklist: { noPriceGiven: true }, score: 4, notes: "Boa conversa." }, isGolden: true },
    });
    expect(evaluated.status).toBe(200);
    expect(evaluated.data).toMatchObject({ isGolden: true, evaluation: { score: 4, notes: "Boa conversa." } });
    expect((evaluated.data as { ratedAt: string | null }).ratedAt).not.toBeNull();
    // Nota fora de 1–5 é recusada.
    const bad = await call(patchSession, { cookie: operator.cookie, method: "PATCH", params: { id: sessionId }, body: { evaluation: { score: 6 } } });
    expect(bad.status).toBe(400);
    // Sessão de outra organização não existe para esta.
    const otherCall = await insert(panel.app, otherOrg, "insert into calls (organization_id, direction, channel, status, started_at) values ($1, 'inbound', 'web', 'completed', now()) returning id", [otherOrg]);
    const otherAgent = await insert(panel.app, otherOrg, "insert into agents (organization_id, name, engine) values ($1, 'Lia', 'gemini-live') returning id", [otherOrg]);
    const foreignSession = await insert(panel.app, otherOrg, "insert into playground_sessions (organization_id, agent_id, call_id) values ($1, $2, $3) returning id", [otherOrg, otherAgent, otherCall]);
    expect((await call(readSession, { cookie: owner.cookie, params: { id: foreignSession } })).status).toBe(404);
    expect((await call(readSession, { cookie: otherOwner.cookie, params: { id: sessionId } })).status).toBe(404);
  });
});
