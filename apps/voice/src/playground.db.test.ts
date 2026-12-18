// O Playground de Ligação pela chamada pelo navegador: a sessão nasce junto com a chamada, o perfil
// do lead entra nas instruções como dado, e as ferramentas que escrevem fora ficam seguradas
// enquanto o dono não liga os efeitos reais (spec de 16/12/2026).
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { withSystem } from "@deskvoice/core";
import { loadTools } from "@deskvoice/tools";
import { createSimulatedEngine, type SimulatedScript, type VoiceEngine } from "@deskvoice/voice-engine";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { openTestDbs } from "../../../packages/core/test/helpers";
import { DEFAULT_RECORDING_NOTICE } from "./call-session";
import { startVoiceServer, type VoiceServer } from "./server";
import { createAgent, createOrganization, eventsOf, fakeAri, fakeClock, kindsOf, manualEngine, pricedSimulatedEngine, secretKey, simulatedSpeechMs, testSchedule, type AgentOptions, type ManualEngine } from "./testing/db";
import { waitFor } from "./testing/helpers";

const { app, owner } = openTestDbs();
const USER = "0c000000-0000-4000-8000-0000000000bb";
const TOKEN = "token-interno-de-teste";
let scratch: string;
let server: VoiceServer | undefined;
const sockets: WebSocket[] = [];
const scripted: VoiceEngine = { ...pricedSimulatedEngine(60), id: "roteiro", label: "Motor de roteiro" };

beforeAll(async () => {
  scratch = await mkdtemp(path.join(tmpdir(), "deskvoice-playground-"));
});
afterEach(async () => {
  for (const socket of sockets.splice(0)) socket.terminate();
  await server?.close();
  server = undefined;
});
afterAll(async () => {
  await rm(scratch, { recursive: true, force: true });
  await app.close();
  await owner.close();
});

interface Scene {
  organizationId: string;
  agentId: string;
  manual: ManualEngine;
  post(body: object): Promise<{ status: number; body: Record<string, string> }>;
}

async function scene(label: string, options: AgentOptions): Promise<Scene> {
  const organizationId = await createOrganization(app, label);
  const agentId = await createAgent(app, organizationId, { engine: "manual", greeting: "Clínica Bem Viver, bom dia.", ...options });
  const clock = fakeClock();
  const timers = testSchedule();
  const manual = manualEngine({ keyless: true });
  const ari = fakeAri();
  ari.failing = true;
  server = await startVoiceServer({
    db: app,
    clock,
    engines: new Map<string, VoiceEngine>([
      ["manual", manual.engine],
      ["roteiro", scripted],
      ["simulated", createSimulatedEngine()],
    ]),
    tools: await loadTools(),
    ari,
    secretKey,
    audioSocketPort: 0,
    internalPort: 0,
    webPort: 0,
    internalToken: TOKEN,
    trunksFile: path.join(scratch, `${organizationId}.conf`),
    recordingsDir: path.join(scratch, "recordings"),
    publicIp: null,
    host: "127.0.0.1",
    schedule: timers.schedule,
    resolveName: async () => ["192.0.2.53"],
    now: timers.now,
  });
  const internalPort = server.internalPort;
  return {
    organizationId,
    agentId,
    manual,
    async post(body) {
      const response = await fetch(`http://127.0.0.1:${internalPort}/calls/web`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-internal-token": TOKEN },
        body: JSON.stringify(body),
      });
      return { status: response.status, body: (await response.json()) as Record<string, string> };
    },
  };
}

function browser(token: string): { socket: WebSocket; audioBytes: number; messages: Array<Record<string, string>> } {
  const socket = new WebSocket(`ws://127.0.0.1:${server?.webPort}/voice-ws?token=${encodeURIComponent(token)}`, { headers: { origin: "https://painel.exemplo.test" } });
  sockets.push(socket);
  const client = { socket, audioBytes: 0, messages: [] as Array<Record<string, string>> };
  socket.on("message", (data: Buffer, isBinary: boolean) => {
    if (isBinary) client.audioBytes += data.length;
    else client.messages.push(JSON.parse(data.toString()) as Record<string, string>);
  });
  socket.on("error", () => undefined);
  return client;
}

async function createScenario(organizationId: string, persona: Record<string, string>): Promise<string> {
  const id = randomUUID();
  await withSystem(app, (q) =>
    q.exec(
      `insert into playground_scenarios (id, organization_id, slug, name, persona, script, criteria)
       values ($1, $2, 'lead-ideal', 'Lead ideal', $3::jsonb, '[]'::jsonb, '[]'::jsonb)`,
      [id, organizationId, JSON.stringify(persona)],
    ),
  );
  return id;
}

const ended = (callId: string): Promise<unknown> => waitFor(async () => (await kindsOf(app, callId)).includes("call_ended"), "the call to end");

describe("assert playground session", { timeout: 120_000 }, () => {
  it("cria a sessão junto com a chamada e põe só o perfil do lead nas instruções", async () => {
    const made = await scene("pg-contexto", { engine: "manual", tools: ["create_task"], instructions: "Você é a Lia, SDR da AutoZapi." });
    const scenarioId = await createScenario(made.organizationId, { name: "Ricardo Almeida", business: "Clínica Sorriso Bom", challenge: "Perde ligações fora do horário", revenue: "R$ 85 mil por mês", urgency: "Alta" });
    const { status, body } = await made.post({ organizationId: made.organizationId, agentId: made.agentId, userId: USER, playground: { scenarioId, realEffects: false } });
    expect(status).toBe(200);
    expect(body.playgroundSessionId).toEqual(expect.any(String));
    const client = browser(body.token ?? "");
    await waitFor(() => made.manual.configs.length === 1, "the engine to connect");
    const instructions = made.manual.configs[0]?.instructions ?? "";
    // O perfil entra como dado, entre os marcadores, depois das instruções do agente (intactas).
    expect(instructions).toContain("Você é a Lia, SDR da AutoZapi.");
    expect(instructions).toContain("<perfil-do-lead-de-teste>");
    expect(instructions).toContain('nome: "Ricardo Almeida"');
    expect(instructions).toContain('faturamento: "R$ 85 mil por mês"');
    expect(instructions).toContain("</perfil-do-lead-de-teste>");
    // A sessão nasceu na mesma transação da chamada, apontando o cenário e a ligação.
    const session = await withSystem(app, (q) => q.one<{ scenario_id: string; real_effects: boolean; call_id: string }>("select scenario_id, real_effects, call_id from playground_sessions where id = $1", [body.playgroundSessionId ?? ""]));
    expect(session).toMatchObject({ scenario_id: scenarioId, real_effects: false, call_id: body.callId });
    // Sem cenário de outra organização: recusa e nenhuma chamada nasce.
    const other = await createOrganization(app, "pg-outra");
    const foreign = await createScenario(other, { name: "De fora" });
    const refused = await made.post({ organizationId: made.organizationId, agentId: made.agentId, userId: USER, playground: { scenarioId: foreign, realEffects: false } });
    expect(refused.status).toBe(409);
    expect(refused.body.code).toBe("scenario_not_found");
    client.socket.send(JSON.stringify({ type: "hangup" }));
    await ended(body.callId ?? "");
  });

  it("sem efeitos reais, a ferramenta que escreve fora fica segurada e a linha do tempo diz isso", async () => {
    const script: SimulatedScript = [
      { expectUserAudio: 100, text: "Pode anotar que eu quero retorno amanhã." },
      { toolCall: { name: "create_task", args: { title: "Retornar para Ricardo", details: "Cliente quer retorno amanhã.", due_in_minutes: 60 } } },
      { say: "Anotado." },
      { toolCall: { name: "end_call", args: { reason: "Fim do teste." } } },
    ];
    const made = await scene("pg-segurado", { engine: "roteiro", script, tools: ["create_task", "end_call"] });
    const { status, body } = await made.post({ organizationId: made.organizationId, agentId: made.agentId, userId: USER, playground: { scenarioId: null, realEffects: false } });
    expect(status).toBe(200);
    expect(body.playgroundSessionId).toEqual(expect.any(String));
    const callId = body.callId ?? "";
    const client = browser(body.token ?? "");
    await waitFor(() => client.messages[0], "the ready message");
    const opening = `${DEFAULT_RECORDING_NOTICE} Clínica Bem Viver, bom dia.`;
    await waitFor(() => client.audioBytes >= (simulatedSpeechMs(opening) / 20) * 320, "the opening speech");
    for (let sent = 0; sent < 400; sent += 20) client.socket.send(Buffer.alloc(320), { binary: true });
    await ended(callId);
    const events = await eventsOf(app, callId);
    const result = events.find((event) => event.kind === "tool_result" && event.payload.name === "create_task");
    expect(result?.payload).toMatchObject({ ok: true, withheld: true });
    // Nada foi criado: a pendência não existe.
    const tasks = await withSystem(app, (q) => q.many("select id from follow_ups where call_id = $1", [callId]));
    expect(tasks).toHaveLength(0);
  });

  it("com efeitos reais ligados, a mesma ferramenta age como em qualquer chamada", async () => {
    const script: SimulatedScript = [
      { expectUserAudio: 100, text: "Pode anotar que eu quero retorno amanhã." },
      { toolCall: { name: "create_task", args: { title: "Retornar para Ricardo", details: "Cliente quer retorno amanhã.", due_in_minutes: 60 } } },
      { say: "Anotado." },
      { toolCall: { name: "end_call", args: { reason: "Fim do teste." } } },
    ];
    const made = await scene("pg-efeitos", { engine: "roteiro", script, tools: ["create_task", "end_call"] });
    const { status, body } = await made.post({ organizationId: made.organizationId, agentId: made.agentId, userId: USER, playground: { scenarioId: null, realEffects: true } });
    expect(status).toBe(200);
    const callId = body.callId ?? "";
    const client = browser(body.token ?? "");
    await waitFor(() => client.messages[0], "the ready message");
    const opening = `${DEFAULT_RECORDING_NOTICE} Clínica Bem Viver, bom dia.`;
    await waitFor(() => client.audioBytes >= (simulatedSpeechMs(opening) / 20) * 320, "the opening speech");
    for (let sent = 0; sent < 400; sent += 20) client.socket.send(Buffer.alloc(320), { binary: true });
    await ended(callId);
    const events = await eventsOf(app, callId);
    const result = events.find((event) => event.kind === "tool_result" && event.payload.name === "create_task");
    expect(result?.payload).toMatchObject({ ok: true });
    expect(result?.payload.withheld).toBeUndefined();
    const tasks = await withSystem(app, (q) => q.many("select id from follow_ups where call_id = $1", [callId]));
    expect(tasks).toHaveLength(1);
  });
});
