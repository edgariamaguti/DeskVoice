import { afterAll, describe, expect, it } from "vitest";
import { createDb, INBOUND_SEEN_MAX, withOrg, withSystem, type Db } from "@deskvoice/core";
import { openTestDbs } from "../../../packages/core/test/helpers";
import { createRefusedCallsRecorder, ENDPOINT_ACL_NAME, REFUSED_FLUSH_MS, REFUSED_SESSIONS_MAX } from "./inbound-refused";
import type { Logger } from "./log";
import { createOrganization, createTrunk, fakeClock, testSchedule } from "./testing/db";

const { app, owner } = openTestDbs();
afterAll(async () => {
  await app.close();
  await owner.close();
});

/** O `FailedACL` que o Asterisk publica quando o filtro de entrada da linha recusa um pedido. */
const failedAcl = (trunkId: string, remote: string, sessionId: string): Map<string, string> =>
  new Map([
    ["Event", "FailedACL"],
    ["Privilege", "security,all"],
    ["Service", "PJSIP"],
    ["AccountID", `trunk-${trunkId}`],
    ["SessionID", sessionId],
    ["RemoteAddress", remote],
    ["ACLName", ENDPOINT_ACL_NAME],
  ]);

async function line(label: string): Promise<{ organizationId: string; trunkId: string }> {
  const organizationId = await createOrganization(app, label);
  const trunkId = await createTrunk(app, organizationId, { authMode: "register", host: "sip.operadora.example" });
  return { organizationId, trunkId };
}

/** A URL do ambiente, com toda transação só de leitura (`default_transaction_read_only`). */
function readOnlyUrl(name: string): string {
  const url = process.env[name];
  if (!url) throw new Error(`${name} is not set`);
  const parsed = new URL(url);
  parsed.searchParams.set("options", "-c default_transaction_read_only=on");
  return parsed.toString();
}

const refusedOf = async (trunkId: string): Promise<unknown> =>
  (await withSystem(app, (q) => q.one<{ inbound_refused: unknown }>("select inbound_refused from trunks where id = $1", [trunkId])))?.inbound_refused;

function recorder(options: { db?: Db } = {}) {
  const clock = fakeClock();
  const time = testSchedule();
  const logged: Array<{ level: string; message: string }> = [];
  const log: Logger = (level, message) => void logged.push({ level, message });
  const refused = createRefusedCallsRecorder({ db: options.db ?? app, clock, log, schedule: time.schedule });
  return { refused, clock, time, logged };
}

describe("as ligações recusadas pelo filtro da linha (T3, T4)", { timeout: 120_000 }, () => {
  it("T3: três eventos com o mesmo Call-ID e um com outro são duas ligações, gravadas de uma vez, no minuto", async () => {
    const { trunkId } = await line("refused-t3");
    const { refused, clock, time } = recorder();
    // A sonda retransmite o INVITE, e o ACK da recusa também passa pelo filtro: o mesmo Call-ID.
    refused.record(failedAcl(trunkId, "IPV4/UDP/203.0.113.9/5060", "chamada-1@operadora"));
    refused.record(failedAcl(trunkId, "IPV4/UDP/203.0.113.9/5060", "chamada-1@operadora"));
    refused.record(failedAcl(trunkId, "IPV4/UDP/203.0.113.9/5060", "chamada-1@operadora"));
    refused.record(failedAcl(trunkId, "IPV4/UDP/203.0.113.9/5062", "chamada-2@operadora"));
    // Nada vai ao banco na hora: um relógio só, de um minuto, para a linha.
    expect(time.held()).toEqual([REFUSED_FLUSH_MS]);
    expect(await refusedOf(trunkId)).toEqual({});

    clock.advance(REFUSED_FLUSH_MS);
    expect(time.fire(REFUSED_FLUSH_MS)).toBe(1);
    await refused.flush();
    expect(await refusedOf(trunkId)).toEqual({ "203.0.113.9": { at: clock.now().toISOString(), calls: 2 } });

    // A retransmissão que chega depois da gravação continua sendo a mesma ligação.
    refused.record(failedAcl(trunkId, "IPV4/UDP/203.0.113.9/5060", "chamada-2@operadora"));
    expect(time.held()).toEqual([]);
    // Uma ligação nova, de outro endereço, espera o próximo minuto, e soma ao que já estava.
    refused.record(failedAcl(trunkId, "IPV6/UDP/2001:db8::1/5060", "chamada-3@operadora"));
    expect(time.held()).toEqual([REFUSED_FLUSH_MS]);
    const before = clock.now().toISOString();
    clock.advance(REFUSED_FLUSH_MS);
    time.fire(REFUSED_FLUSH_MS);
    await refused.flush();
    expect(await refusedOf(trunkId)).toEqual({ "203.0.113.9": { at: before, calls: 2 }, "2001:db8::1": { at: clock.now().toISOString(), calls: 1 } });
  });

  it("cada linha na sua organização; a linha que não existe e o endpoint que não é de linha não gravam nada", async () => {
    const a = await line("refused-a");
    const b = await line("refused-b");
    const { refused, time } = recorder();
    refused.record(failedAcl(a.trunkId, "IPV4/UDP/203.0.113.9/5060", "a-1"));
    refused.record(failedAcl(b.trunkId, "IPV4/UDP/198.51.100.7/5060", "b-1"));
    refused.record(failedAcl("6f1d2c3b-4a59-4687-9a1b-2c3d4e5f6a7b", "IPV4/UDP/198.51.100.8/5060", "ninguem-1"));
    refused.record(new Map([...failedAcl(a.trunkId, "IPV4/UDP/198.51.100.9/5060", "unknown-1"), ["AccountID", "<unknown>"]]));
    expect(time.held()).toHaveLength(3);
    await refused.close();
    expect(await refusedOf(a.trunkId)).toMatchObject({ "203.0.113.9": { calls: 1 } });
    expect(Object.keys((await refusedOf(a.trunkId)) as object)).toEqual(["203.0.113.9"]);
    expect(Object.keys((await refusedOf(b.trunkId)) as object)).toEqual(["198.51.100.7"]);
    // Fechado, não soma mais.
    refused.record(failedAcl(a.trunkId, "IPV4/UDP/203.0.113.9/5060", "a-2"));
    await refused.flush();
    expect(await refusedOf(a.trunkId)).toMatchObject({ "203.0.113.9": { calls: 1 } });
  });

  it("o teto de Call-IDs lembrados: o mais antigo sai, e volta a contar se aparecer de novo", async () => {
    const { trunkId } = await line("refused-sessions");
    const { refused } = recorder();
    for (let index = 0; index <= REFUSED_SESSIONS_MAX; index++) refused.record(failedAcl(trunkId, "IPV4/UDP/203.0.113.9/5060", `s-${index}`));
    // `s-0` saiu do conjunto; `s-1` ainda está.
    refused.record(failedAcl(trunkId, "IPV4/UDP/203.0.113.9/5060", "s-1"));
    refused.record(failedAcl(trunkId, "IPV4/UDP/203.0.113.9/5060", "s-0"));
    await refused.flush();
    expect(await refusedOf(trunkId)).toMatchObject({ "203.0.113.9": { calls: REFUSED_SESSIONS_MAX + 2 } });
  });

  it("T4: os mesmos tetos da lista de quem entrou: 32 endereços, os mais recentes, e 30 dias", async () => {
    const { trunkId } = await line("refused-t4");
    const { refused, clock } = recorder();
    const now = clock.now().getTime();
    const ago = (days: number): string => new Date(now - days * 24 * 60 * 60 * 1000).toISOString();
    const stored = Object.fromEntries(Array.from({ length: INBOUND_SEEN_MAX }, (_, index) => [`198.51.100.${index + 1}`, { at: ago((index + 1) / 2), calls: 1 }]));
    stored["192.0.2.1"] = { at: ago(31), calls: 5 };
    await withSystem(app, (q) => q.exec("update trunks set inbound_refused = $2::jsonb where id = $1", [trunkId, JSON.stringify(stored)]));
    refused.record(failedAcl(trunkId, "IPV4/UDP/203.0.113.9/5060", "t4-1"));
    await refused.flush();
    const after = (await refusedOf(trunkId)) as Record<string, { at: string; calls: number }>;
    expect(Object.keys(after)).toHaveLength(INBOUND_SEEN_MAX);
    expect(after["203.0.113.9"]).toEqual({ at: clock.now().toISOString(), calls: 1 });
    expect(after["192.0.2.1"]).toBeUndefined();
    expect(after[`198.51.100.${INBOUND_SEEN_MAX}`]).toBeUndefined();
    expect(after[`198.51.100.${INBOUND_SEEN_MAX - 1}`]).toEqual({ at: ago((INBOUND_SEEN_MAX - 1) / 2), calls: 1 });
  });

  it("a gravação roda sob o papel da aplicação (RLS), no escopo da organização da linha; o papel de sistema só lê", async () => {
    const a = await line("refused-rls-a");
    const b = await line("refused-rls-b");
    // O papel de sistema (que atravessa organizações) com toda transação só de leitura: ele descobre
    // a organização da linha, e a gravação só passa se for pelo papel da aplicação, no escopo certo.
    const system = createDb(readOnlyUrl("TEST_SYSTEM_DATABASE_URL"));
    try {
      const { refused, logged } = recorder({ db: { pool: app.pool, systemPool: system.pool, close: () => system.close() } });
      refused.record(failedAcl(a.trunkId, "IPV4/UDP/203.0.113.9/5060", "rls-a-1"));
      refused.record(failedAcl(b.trunkId, "IPV4/UDP/198.51.100.7/5060", "rls-b-1"));
      await refused.flush();
      expect(logged).toEqual([]);
      expect(await refusedOf(a.trunkId)).toEqual({ "203.0.113.9": expect.objectContaining({ calls: 1 }) });
      expect(await refusedOf(b.trunkId)).toEqual({ "198.51.100.7": expect.objectContaining({ calls: 1 }) });
    } finally {
      await system.close();
    }
    // E pela leitura: sob o papel da aplicação, no escopo de B, a linha que A gravou não aparece.
    expect(await withOrg(app, b.organizationId, (q) => q.one("select inbound_refused from trunks where id = $1", [a.trunkId]))).toBeNull();
    expect(await withOrg(app, a.organizationId, (q) => q.one("select inbound_refused from trunks where id = $1", [a.trunkId]))).not.toBeNull();
  });

  it("o teto das linhas que esperam a gravação: a 257ª linha entre um minuto e outro não entra, e nada quebra", async () => {
    const PENDING_TRUNKS_MAX = 256;
    const { trunkId } = await line("refused-pending-trunks");
    const { refused, time, logged } = recorder();
    // Linhas que não existem bastam para encher a espera: só a gravação confere se a linha existe.
    const fillers = Array.from({ length: PENDING_TRUNKS_MAX }, (_, index) => `6f1d2c3b-4a59-4687-9a1b-${index.toString(16).padStart(12, "0")}`);
    fillers.forEach((filler, index) => refused.record(failedAcl(filler, "IPV4/UDP/198.51.100.7/5060", `cheia-${index}`)));
    expect(time.held()).toHaveLength(PENDING_TRUNKS_MAX);
    refused.record(failedAcl(trunkId, "IPV4/UDP/203.0.113.9/5060", "a-257"));
    expect(time.held()).toHaveLength(PENDING_TRUNKS_MAX);
    await refused.flush();
    expect(await refusedOf(trunkId)).toEqual({});
    expect(logged).toEqual([]);
    // Depois da gravação a espera esvazia, e a mesma linha, numa ligação nova, entra.
    refused.record(failedAcl(trunkId, "IPV4/UDP/203.0.113.9/5060", "a-258"));
    await refused.flush();
    expect(await refusedOf(trunkId)).toMatchObject({ "203.0.113.9": { calls: 1 } });
  });

  it("o teto de endereços de uma linha entre um minuto e outro: o 65º endereço não entra, e os outros somam", async () => {
    const PENDING_ADDRESSES_MAX = 64;
    const { trunkId } = await line("refused-pending-addresses");
    const { refused, logged } = recorder();
    const address = (index: number): string => `10.0.${Math.floor(index / 250)}.${(index % 250) + 1}`;
    for (let index = 0; index < PENDING_ADDRESSES_MAX - 1; index++) refused.record(failedAcl(trunkId, `IPV4/UDP/${address(index)}/5060`, `e-${index}`));
    // O 64º endereço entra na espera (o piso do teto): uma segunda ligação dele soma. Ele vem antes,
    // na ordem do texto, de todos os outros, para ficar na lista de 32 depois da gravação.
    refused.record(failedAcl(trunkId, "IPV4/UDP/1.0.0.64/5060", "e-64"));
    refused.record(failedAcl(trunkId, "IPV4/UDP/1.0.0.64/5060", "e-64-de-novo"));
    refused.record(failedAcl(trunkId, "IPV4/UDP/1.2.3.4/5060", "e-65"));
    // Com a mesma hora, a lista de 32 fica com os primeiros na ordem do texto: `1.2.3.4` ficaria, se
    // tivesse entrado. Um endereço que já espera continua somando.
    refused.record(failedAcl(trunkId, `IPV4/UDP/${address(0)}/5060`, "e-0-de-novo"));
    await refused.flush();
    const after = (await refusedOf(trunkId)) as Record<string, { at: string; calls: number }>;
    expect(after["1.2.3.4"]).toBeUndefined();
    expect(after["1.0.0.64"]).toMatchObject({ calls: 2 });
    expect(after[address(0)]).toMatchObject({ calls: 2 });
    expect(Object.keys(after)).toHaveLength(INBOUND_SEEN_MAX);
    expect(logged).toEqual([]);
    // O Call-ID descartado pelo teto não ficou lembrado: depois da gravação, a mesma ligação entra.
    refused.record(failedAcl(trunkId, "IPV4/UDP/1.2.3.4/5060", "e-65"));
    await refused.flush();
    expect(await refusedOf(trunkId)).toMatchObject({ "1.2.3.4": { calls: 1 } });
  });

  it("erro de banco: um warn, a soma daquela vez é descartada, e a próxima grava", async () => {
    const { trunkId } = await line("refused-db-error");
    const broken = { ...app, systemPool: undefined } as unknown as Db;
    const failing = recorder({ db: broken });
    failing.refused.record(failedAcl(trunkId, "IPV4/UDP/203.0.113.9/5060", "erro-1"));
    await expect(failing.refused.flush()).resolves.toBeUndefined();
    expect(failing.logged).toEqual([{ level: "warn", message: "could not record the calls refused by a line's inbound filter" }]);
    expect(failing.time.held()).toEqual([]);
    await failing.refused.flush();
    expect(failing.logged).toHaveLength(1);
    expect(await refusedOf(trunkId)).toEqual({});
  });
});
