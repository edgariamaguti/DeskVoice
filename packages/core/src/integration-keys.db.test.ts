import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import { createOrganization, openTestDbs } from "../test/helpers";
import { disableIntegrationKey, findIntegrationKeyForRequest, issueIntegrationKey, readIntegrationKey } from "./integration-keys";
import { withOrg } from "./with-org";

// Registro 0023, fatia 2: a chave de integração, uma por organização, cifrada e auditada.
const { app, owner } = openTestDbs();
const KEY = randomBytes(32);
const NOW = new Date("2026-11-30T13:00:00.000Z");
const LATER = new Date("2026-11-30T14:00:00.000Z");
const KIND = "deskcomm_call_requests" as const;

afterAll(async () => {
  await app.close();
  await owner.close();
});

const events = async (organizationId: string): Promise<{ kind: string; payload: Record<string, unknown> }[]> =>
  (
    await owner.pool.query<{ kind: string; payload: Record<string, unknown> }>(
      "select kind, payload from organization_events where organization_id = $1 and kind like 'integration_key_%' order by id",
      [organizationId],
    )
  ).rows;
const storedSecret = async (id: string): Promise<string> =>
  (await owner.pool.query<{ secret_enc: string }>("select secret_enc from integration_keys where id = $1", [id])).rows[0]?.secret_enc ?? "";

describe("issueIntegrationKey", () => {
  it("cria a chave cifrada, mostra o segredo uma vez e audita a criação", async () => {
    const org = await createOrganization(app, `integracao-${randomUUID()}`);
    const issued = await withOrg(app, org, (q) => issueIntegrationKey(q, { kind: KIND, secretKey: KEY, now: NOW, actorUserId: null }));
    expect(issued).toMatchObject({ kind: KIND, enabled: true, createdAt: NOW.toISOString(), rotatedAt: null });
    expect(issued.secret).toMatch(/^dvik_/);
    // Em repouso, o segredo nunca está em claro.
    expect(await storedSecret(issued.id)).not.toContain(issued.secret);
    // A leitura da tela não traz o segredo.
    const read = await withOrg(app, org, (q) => readIntegrationKey(q, KIND));
    expect(read).toEqual({ id: issued.id, kind: KIND, enabled: true, createdAt: NOW.toISOString(), rotatedAt: null });
    expect(read).not.toHaveProperty("secret");
    expect(await events(org)).toEqual([{ kind: "integration_key_created", payload: { kind: KIND, keyId: issued.id } }]);
  });

  it("trocar invalida o segredo anterior na hora, na mesma linha, e audita a troca", async () => {
    const org = await createOrganization(app, `integracao-${randomUUID()}`);
    const first = await withOrg(app, org, (q) => issueIntegrationKey(q, { kind: KIND, secretKey: KEY, now: NOW, actorUserId: null }));
    const second = await withOrg(app, org, (q) => issueIntegrationKey(q, { kind: KIND, secretKey: KEY, now: LATER, actorUserId: null }));
    expect(second.id).toBe(first.id);
    expect(second.secret).not.toBe(first.secret);
    expect(second.rotatedAt).toBe(LATER.toISOString());
    const found = await findIntegrationKeyForRequest(app, first.id, KEY);
    expect(found?.secret).toBe(second.secret);
    expect((await events(org)).map((event) => event.kind)).toEqual(["integration_key_created", "integration_key_rotated"]);
  });

  it("trocar religa a integração desligada", async () => {
    const org = await createOrganization(app, `integracao-${randomUUID()}`);
    await withOrg(app, org, (q) => issueIntegrationKey(q, { kind: KIND, secretKey: KEY, now: NOW, actorUserId: null }));
    await withOrg(app, org, (q) => disableIntegrationKey(q, { kind: KIND, now: NOW, actorUserId: null }));
    const again = await withOrg(app, org, (q) => issueIntegrationKey(q, { kind: KIND, secretKey: KEY, now: LATER, actorUserId: null }));
    expect(again.enabled).toBe(true);
  });
});

describe("disableIntegrationKey", () => {
  it("desliga uma vez, audita, e não grava nada quando já estava desligada ou não existia", async () => {
    const org = await createOrganization(app, `integracao-${randomUUID()}`);
    expect(await withOrg(app, org, (q) => disableIntegrationKey(q, { kind: KIND, now: NOW, actorUserId: null }))).toBe(false);
    const issued = await withOrg(app, org, (q) => issueIntegrationKey(q, { kind: KIND, secretKey: KEY, now: NOW, actorUserId: null }));
    expect(await withOrg(app, org, (q) => disableIntegrationKey(q, { kind: KIND, now: LATER, actorUserId: null }))).toBe(true);
    expect(await withOrg(app, org, (q) => disableIntegrationKey(q, { kind: KIND, now: LATER, actorUserId: null }))).toBe(false);
    expect((await findIntegrationKeyForRequest(app, issued.id, KEY))?.enabled).toBe(false);
    expect((await events(org)).map((event) => event.kind)).toEqual(["integration_key_created", "integration_key_disabled"]);
  });
});

describe("findIntegrationKeyForRequest", () => {
  it("acha pela chave primária e diz de qual organização ela é", async () => {
    const org = await createOrganization(app, `integracao-${randomUUID()}`);
    const issued = await withOrg(app, org, (q) => issueIntegrationKey(q, { kind: KIND, secretKey: KEY, now: NOW, actorUserId: null }));
    expect(await findIntegrationKeyForRequest(app, issued.id, KEY)).toEqual({ id: issued.id, organizationId: org, kind: KIND, enabled: true, secret: issued.secret });
  });

  it("id que não existe, ou que não é uuid, não acha nada", async () => {
    expect(await findIntegrationKeyForRequest(app, randomUUID(), KEY)).toBeNull();
    expect(await findIntegrationKeyForRequest(app, "nao-e-uuid' or 1=1 --", KEY)).toBeNull();
  });
});

describe("isolamento", () => {
  it("uma organização não lê, não troca e não desliga a chave da outra", async () => {
    const a = await createOrganization(app, `integracao-${randomUUID()}`);
    const b = await createOrganization(app, `integracao-${randomUUID()}`);
    const issuedA = await withOrg(app, a, (q) => issueIntegrationKey(q, { kind: KIND, secretKey: KEY, now: NOW, actorUserId: null }));
    expect(await withOrg(app, b, (q) => readIntegrationKey(q, KIND))).toBeNull();
    expect(await withOrg(app, b, (q) => disableIntegrationKey(q, { kind: KIND, now: LATER, actorUserId: null }))).toBe(false);
    const issuedB = await withOrg(app, b, (q) => issueIntegrationKey(q, { kind: KIND, secretKey: KEY, now: LATER, actorUserId: null }));
    expect(issuedB.id).not.toBe(issuedA.id);
    expect((await findIntegrationKeyForRequest(app, issuedA.id, KEY))?.secret).toBe(issuedA.secret);
    expect((await findIntegrationKeyForRequest(app, issuedA.id, KEY))?.enabled).toBe(true);
  });
});
