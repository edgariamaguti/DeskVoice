import { encryptSecret, enqueueTask, listenTasks, withOrg, withSystem } from "@deskvoice/core";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { AGENT_TOKEN, SECRET_KEY, call, createOrganization, createUser, startPanel } from "../../../../test/kit";
import type { HealthLine, HealthStatus } from "../../../server/health";
import { POST as agent } from "./system/agent/route";
import { GET as health } from "./system/health/route";

const panel = startPanel();
// A fila é uma só para o banco inteiro. Estes testes vivem em 2001: nenhuma tarefa de outro arquivo
// é elegível nesse "agora", e as sobras deste arquivo são apagadas antes de cada teste.
const T0 = new Date("2001-01-01T12:00:00.000Z");
const later = (minutes: number): Date => new Date(T0.getTime() + minutes * 60_000);
const stops: Array<() => Promise<void>> = [];

const voiceUp = () => {
  panel.voice.respond = (url) => {
    if (url === "http://voice.test/health") return Response.json({ asterisk: { status: "ok", detail: "connected" }, trunks: [] });
    throw new Error(`unexpected request to ${url}`);
  };
};
beforeEach(async () => {
  panel.clock.at = T0;
  voiceUp();
  await withSystem(panel.app, (q) => q.exec("delete from tasks where run_at < '2002-01-01'"));
});
afterEach(async () => {
  for (const stop of stops.splice(0)) await stop();
});
afterAll(() => panel.close());

interface Report {
  worst: HealthStatus;
  checks: HealthLine[];
  [id: string]: unknown;
}
const read = async (cookie?: string): Promise<Report> => {
  const result = await call(health, { cookie });
  expect(result.status).toBe(200);
  return result.data as Report;
};
const line = (report: Report, id: string): string => {
  const found = report.checks.find((check) => check.id === id);
  return found ? `${found.status} ${found.reason}` : "absent";
};
/** O processo de rotinas no ar: a escuta da fila, como `startRunner` a abre. */
const routinesRunning = async (): Promise<void> => {
  stops.push(await listenTasks(panel.app, () => undefined));
};
const speak = () => call(agent, { method: "POST", body: { version: "0.1.0" }, headers: { authorization: `Bearer ${AGENT_TOKEN}` } });

describe("system health", () => {
  it("without a session: the installation's parts, in order, each also under its id for the terminal check", async () => {
    await routinesRunning();
    const report = await read();
    expect(report.checks.map((check) => check.id)).toEqual(["panel", "database", "voice", "telephony", "routines", "trunk", "engine"]);
    expect(line(report, "routines")).toBe("ok routines_ok");
    // O `install/healthcheck.sh` lê `data.<id>.status` e `data.<id>.detail`.
    for (const id of ["panel", "trunk", "engine"]) {
      expect(report[id]).toMatchObject({ status: expect.stringMatching(/^(ok|warn|fail)$/), detail: expect.any(String) });
    }
    expect(report.panel).toMatchObject({ status: "ok", detail: "respondendo" });
    expect(report.trunk).toMatchObject({ status: "warn", detail: "nenhuma linha cadastrada" });
  });

  it("stopped routines show up: no listener is a failure even with an empty queue, and a stuck queue too", async () => {
    const org = await createOrganization(panel.app, "health routines");
    const owner = await createUser(panel.app, org, "owner");
    // Ninguém escutando: o processo de rotinas parou.
    let report = await read(owner.cookie);
    expect(line(report, "routines")).toBe("fail routines_not_listening");
    expect(report.worst).toBe("fail");

    await routinesRunning();
    expect(line(await read(owner.cookie), "routines")).toBe("ok routines_ok");

    // Escutando, mas uma tarefa vencida há 10 minutos ninguém pegou.
    await withOrg(panel.app, org, (q) => enqueueTask(q, { kind: "summarize_call", payload: {}, runAt: later(-10) }));
    report = await read(owner.cookie);
    expect(line(report, "routines")).toBe("fail routines_stuck");
    expect(report.checks.find((check) => check.id === "routines")?.params).toEqual({ when: later(-10).toISOString() });
  });

  it("with a session: the update agent, from never installed to talking to silent", async () => {
    const org = await createOrganization(panel.app, "health agent");
    const owner = await createUser(panel.app, org, "owner");
    await routinesRunning();
    let report = await read(owner.cookie);
    expect(report.checks.map((check) => check.id)).toEqual(["panel", "database", "voice", "telephony", "routines", "agent", "trunk", "engine", "whatsapp", "whatsapp_calls"]);
    // A fala do agente é copiada para as organizações que existem quando ele fala: esta é nova.
    expect(line(report, "agent")).toBe("warn agent_never");

    expect((await speak()).status).toBe(200);
    report = await read(owner.cookie);
    expect(line(report, "agent")).toBe("ok agent_ok");
    expect(report.checks.find((check) => check.id === "agent")?.params).toEqual({ when: T0.toISOString() });

    panel.clock.at = later(6);
    expect(line(await read(owner.cookie), "agent")).toBe("warn agent_silent");
    // WhatsApp não instalado é o padrão, e não pede atenção.
    expect(line(await read(owner.cookie), "whatsapp")).toBe("ok whatsapp_absent");
  });

  it("the CRM schedule line: only for the organization that saved the CRM address, and a warning when its token does not open", async () => {
    const save = (org: string, key: Buffer, crmUrl?: string) =>
      withOrg(panel.app, org, (q) =>
        q.exec("insert into settings (organization_id, key, value, secret) values ($1, 'whatsapp.connector', $2, true)", [
          org,
          JSON.stringify({ type: "deskcomm", url: "https://crm.example.com/api/v1/whatsapp/send", token: encryptSecret("dsk_token", key), ...(crmUrl !== undefined && { crmUrl }) }),
        ]),
      );
    const ids = async (cookie: string) => (await read(cookie)).checks.map((check) => check.id);

    const without = await createOrganization(panel.app, "health crm none");
    expect(await ids((await createUser(panel.app, without, "owner")).cookie)).not.toContain("crm_agenda");

    const noAddress = await createOrganization(panel.app, "health crm no address");
    await save(noAddress, SECRET_KEY);
    expect(await ids((await createUser(panel.app, noAddress, "owner")).cookie)).not.toContain("crm_agenda");

    const ready = await createOrganization(panel.app, "health crm ready");
    await save(ready, SECRET_KEY, "https://crm.example.com");
    const readyReport = await read((await createUser(panel.app, ready, "owner")).cookie);
    expect(line(readyReport, "crm_agenda")).toBe("ok crm_agenda_ready");
    expect(readyReport.checks.at(-1)?.id).toBe("crm_agenda");
    // O token não sai na conferência.
    expect(JSON.stringify(readyReport)).not.toContain("dsk_token");

    const broken = await createOrganization(panel.app, "health crm broken");
    await save(broken, Buffer.alloc(32, 9), "https://crm.example.com");
    expect(line(await read((await createUser(panel.app, broken, "owner")).cookie), "crm_agenda")).toBe("warn crm_agenda_unreadable");

    // Configuração malformada (sem o endereço de envio) não é token que não abre: a linha não manda
    // colar o token, e o motivo fica no registro do painel.
    const malformed = await createOrganization(panel.app, "health crm malformed");
    await withOrg(panel.app, malformed, (q) =>
      q.exec("insert into settings (organization_id, key, value, secret) values ($1, 'whatsapp.connector', $2, true)", [
        malformed,
        JSON.stringify({ type: "deskcomm", crmUrl: "https://crm.example.com" }),
      ]),
    );
    expect(line(await read((await createUser(panel.app, malformed, "owner")).cookie), "crm_agenda")).toBe("warn crm_agenda_unchecked");

    // Sem sessão a linha não existe: ela é da organização.
    expect((await read()).checks.map((check) => check.id)).not.toContain("crm_agenda");
  });

  it("with a session, the line check counts only the organization's own lines; without one, the installation's", async () => {
    const a = await createOrganization(panel.app, "health lines A");
    const b = await createOrganization(panel.app, "health lines B");
    const ownerA = await createUser(panel.app, a, "owner");
    const ownerB = await createUser(panel.app, b, "owner");
    const trunk = "insert into trunks (organization_id, name, host, auth_mode) values ($1, 'Operadora', 'sip.example.test', 'ip') returning id";
    const lineA = await withOrg(panel.app, a, async (q) => (await q.one<{ id: string }>(trunk, [a]))?.id);
    const lineB = await withOrg(panel.app, b, async (q) => (await q.one<{ id: string }>(trunk, [b]))?.id);
    // O processo de voz devolve as linhas da instalação inteira: a de A no ar, a de B caída.
    panel.voice.respond = (url) => {
      if (url === "http://voice.test/health")
        return Response.json({
          asterisk: { status: "ok", detail: "connected" },
          trunks: [
            { id: lineA, status: "ok", detail: "The provider answers." },
            { id: lineB, status: "fail", detail: "The provider does not answer." },
          ],
        });
      throw new Error(`unexpected request to ${url}`);
    };
    expect(line(await read(ownerA.cookie), "trunk")).toBe("ok trunk_ok");
    const ofB = (await read(ownerB.cookie)).checks.find((check) => check.id === "trunk");
    expect(ofB).toMatchObject({ status: "fail", reason: "trunk_down", params: { down: 1, total: 1 } });
    // Sem sessão, a rota pública segue somando a instalação.
    expect((await read()).checks.find((check) => check.id === "trunk")).toMatchObject({ status: "fail", reason: "trunk_down", params: { down: 1, total: 2 } });
  });

  it("T3: the refusal of the line filter warns only the organization of the line, only with a session, and goes away when the address is on the list", async () => {
    const a = await createOrganization(panel.app, "health refused A");
    const b = await createOrganization(panel.app, "health refused B");
    const ownerA = await createUser(panel.app, a, "owner");
    const ownerB = await createUser(panel.app, b, "owner");
    const refusedAt = new Date(T0.getTime() - 60 * 60_000).toISOString();
    const refused = JSON.stringify({ "198.51.100.7": { at: refusedAt, calls: 1 } });
    const insert = (org: string, authMode: "register" | "ip", inboundRefused: string) =>
      withOrg(panel.app, org, async (q) =>
        (
          await q.one<{ id: string }>(
            `insert into trunks (organization_id, name, host, auth_mode, inbound_allowed, inbound_refused) values ($1, $2, 'sip.example.test', $3, '{203.0.113.9}', $4::jsonb) returning id`,
            [org, `Operadora ${authMode}`, authMode, inboundRefused],
          )
        )?.id,
      );
    const lineA = await insert(a, "register", "{}");
    // A linha por IP de A com uma recusa gravada: a Saúde não a lê.
    const ipA = await insert(a, "ip", refused);
    const lineB = await insert(b, "register", refused);
    panel.voice.respond = (url) => {
      if (url === "http://voice.test/health")
        return Response.json({ asterisk: { status: "ok", detail: "connected" }, trunks: [lineA, ipA, lineB].map((id) => ({ id, status: "ok", detail: "The provider answers." })) });
      throw new Error(`unexpected request to ${url}`);
    };
    expect(line(await read(ownerA.cookie), "trunk")).toBe("ok trunk_ok");
    expect((await read(ownerB.cookie)).checks.find((check) => check.id === "trunk")).toMatchObject({
      status: "warn",
      reason: "trunk_refused",
      params: { line: "Operadora register", address: "198.51.100.7", when: refusedAt },
      action: "trunk_refused",
    });
    // Sem sessão (o `healthcheck.sh`), nada muda: nem aviso, nem nome de linha, nem endereço.
    const anonymous = await read();
    expect(line(anonymous, "trunk")).toBe("ok trunk_ok");
    expect(JSON.stringify(anonymous)).not.toContain("198.51.100.7");
    // O operador inclui o endereço: o aviso some.
    await withOrg(panel.app, b, (q) => q.exec(`update trunks set inbound_allowed = '{203.0.113.9,198.51.100.7}' where id = $1`, [lineB]));
    expect(line(await read(ownerB.cookie), "trunk")).toBe("ok trunk_ok");
  });

  it("with the voice process down: voice fails, and what depends on it says why it could not check", async () => {
    await routinesRunning();
    panel.voice.respond = () => {
      throw new Error("connect ECONNREFUSED");
    };
    const report = await read();
    expect(["voice", "telephony", "trunk"].map((id) => line(report, id))).toEqual(["fail voice_down", "warn needs_voice", "warn needs_voice"]);
    expect(report.worst).toBe("fail");
    expect(report.checks.find((check) => check.id === "voice")?.action).toBe("voice_down");
  });
});
