import { randomBytes, randomUUID } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { createOrganization, openTestDbs } from "../test/helpers";
import { CALL_REQUEST_PER_NUMBER_HOURS, callRequestSettings, consentValueOf, dueCallRequests, receiveCallRequest, setCallRequestSettings, type CallRequestDelivery } from "./call-requests";
import { eraseCaller } from "./erasures";
import { issueIntegrationKey } from "./integration-keys";
import type { OrgQuery } from "./types";
import { withOrg } from "./with-org";

// Registro 0023, fatia 3a: a chegada do pedido de ligação, aceito ou recusado com o motivo.
const { app, owner } = openTestDbs();
const KEY = randomBytes(32);
const NOW = new Date("2026-11-30T15:00:00.000Z");
const HOUR_MS = 60 * 60 * 1000;
const FIELD = "custom_disclaimer_tcpa";

afterAll(async () => {
  await app.close();
  await owner.close();
});

const addAgent = async (q: OrgQuery): Promise<string> =>
  (await q.one<{ id: string }>("insert into agents (organization_id, name, engine) values ($1, 'Ava', 'simulated') returning id", [q.organizationId]))?.id ?? "";

/** Uma organização com a chave criada e, se `configured`, o agente e a regra do consentimento. */
async function scene(configured = true): Promise<{ org: string; keyId: string; agentId: string }> {
  const org = await createOrganization(app, `pedido-${randomUUID()}`);
  return withOrg(app, org, async (q) => {
    const key = await issueIntegrationKey(q, { kind: "deskcomm_call_requests", secretKey: KEY, now: NOW, actorUserId: null });
    const agentId = await addAgent(q);
    if (configured) await setCallRequestSettings(q, { agentId, consentField: FIELD, consentValue: "true", consentText: "I agree to be called and texted about my estimate." }, NOW, null);
    return { org, keyId: key.id, agentId };
  });
}

const delivery = (extra: Partial<CallRequestDelivery> = {}): CallRequestDelivery => ({
  deliveryId: randomUUID(),
  occurredAt: new Date(NOW.getTime() - 5000),
  phone: "+14155550100",
  leadId: "lead-1",
  contactId: "contact-1",
  customFields: { [FIELD]: "true" },
  ...extra,
});

const receive = (org: string, keyId: string, d: CallRequestDelivery, now = NOW) => withOrg(app, org, (q) => receiveCallRequest(q, { integrationKeyId: keyId, delivery: d, now }));
const rowOf = async (id: string) =>
  (await owner.pool.query("select status, refusal_code, to_e164, agent_id, consent_field, consent_value, crm_lead_id, crm_contact_id, requested_at, due_at from call_requests where id = $1", [id])).rows[0] as Record<string, unknown>;

describe("receiveCallRequest", () => {
  it("aceita o pedido com o consentimento certo: nasce due, com o agente, o campo e o valor lidos", async () => {
    const { org, keyId, agentId } = await scene();
    const d = delivery();
    const result = await receive(org, keyId, d);
    expect(result.status).toBe("accepted");
    expect(await rowOf(result.id)).toMatchObject({
      status: "due",
      refusal_code: null,
      to_e164: "+14155550100",
      agent_id: agentId,
      consent_field: FIELD,
      consent_value: "true",
      crm_lead_id: "lead-1",
      crm_contact_id: "contact-1",
      requested_at: d.occurredAt,
      due_at: NOW,
    });
    expect((await dueCallRequests(app, 500)).map((row) => row.id)).toContain(result.id);
  });

  it("o consentimento booleano conta como o texto configurado", async () => {
    const { org, keyId } = await scene();
    expect((await receive(org, keyId, delivery({ customFields: { [FIELD]: true } }))).status).toBe("accepted");
  });

  it("recusa sem agente ou sem regra, e não liga", async () => {
    const { org, keyId } = await scene(false);
    const result = await receive(org, keyId, delivery());
    expect(result).toMatchObject({ status: "refused", reason: "not_configured" });
    expect(await rowOf(result.id)).toMatchObject({ status: "refused", refusal_code: "not_configured" });
  });

  it("recusa sem o campo, com outro valor ou com valor que não é texto, e guarda o que leu", async () => {
    const { org, keyId } = await scene();
    for (const customFields of [{}, { [FIELD]: "false" }, { [FIELD]: "" }, { [FIELD]: { yes: true } }, { outro_campo: "true" }]) {
      const result = await receive(org, keyId, delivery({ customFields }));
      expect(result).toMatchObject({ status: "refused", reason: "no_consent" });
    }
    const falsy = await receive(org, keyId, delivery({ customFields: { [FIELD]: false } }));
    expect(await rowOf(falsy.id)).toMatchObject({ status: "refused", refusal_code: "no_consent", consent_value: "false" });
  });

  it("recusa número que não é telefone", async () => {
    const { org, keyId } = await scene();
    for (const phone of [null, "", "abc", "123"]) {
      expect(await receive(org, keyId, delivery({ phone }))).toMatchObject({ status: "refused", reason: "invalid_number" });
    }
  });

  it("um pedido aceito por número a cada 24 horas; a recusa não conta", async () => {
    const { org, keyId } = await scene();
    expect((await receive(org, keyId, delivery({ customFields: {} }))).status).toBe("refused");
    expect((await receive(org, keyId, delivery())).status).toBe("accepted");
    expect(await receive(org, keyId, delivery({ phone: "+1 (415) 555-0100" }))).toMatchObject({ status: "refused", reason: "recently_requested" });
    const later = new Date(NOW.getTime() + CALL_REQUEST_PER_NUMBER_HOURS * HOUR_MS + 1000);
    expect((await receive(org, keyId, delivery(), later)).status).toBe("accepted");
    // Outro número não é afetado.
    expect((await receive(org, keyId, delivery({ phone: "+14155550199" }))).status).toBe("accepted");
  });

  it("o mesmo envio (retentativa ou Reenviar) devolve a mesma linha, sem criar outra", async () => {
    const { org, keyId } = await scene();
    const d = delivery();
    const first = await receive(org, keyId, d);
    const again = await receive(org, keyId, d);
    expect(again).toEqual({ status: "duplicate", id: first.id, current: "due" });
    const refusedOnce = delivery({ customFields: {} });
    const r1 = await receive(org, keyId, refusedOnce);
    expect(await receive(org, keyId, refusedOnce)).toEqual({ status: "duplicate", id: r1.id, current: "refused" });
    const count = (await owner.pool.query<{ n: number }>("select count(*)::int as n from call_requests where organization_id = $1", [org])).rows[0]?.n;
    expect(count).toBe(2);
  });

  it("o mesmo delivery_id em outra organização é outro pedido", async () => {
    const a = await scene();
    const b = await scene();
    const d = delivery();
    expect((await receive(a.org, a.keyId, d)).status).toBe("accepted");
    expect((await receive(b.org, b.keyId, d)).status).toBe("accepted");
  });
});

describe("apagamento a pedido do titular", () => {
  it("tira o número e os ids do CRM do pedido, e cancela o que ainda não saiu", async () => {
    const { org, keyId } = await scene();
    const due = await receive(org, keyId, delivery());
    const refused = await receive(org, keyId, delivery({ customFields: {} }));
    const other = await receive(org, keyId, delivery({ phone: "+14155550199" }));
    const dir = mkdtempSync(join(tmpdir(), "deskvoice-erase-"));
    await withOrg(app, org, (q) => eraseCaller(q, { dir, phoneE164: "+14155550100", now: NOW }));
    expect(await rowOf(due.id)).toMatchObject({ status: "cancelled", to_e164: null, crm_lead_id: null, crm_contact_id: null });
    expect(await rowOf(refused.id)).toMatchObject({ status: "refused", to_e164: null, crm_lead_id: null });
    expect(await rowOf(other.id)).toMatchObject({ status: "due", to_e164: "+14155550199" });
  });
});

describe("setCallRequestSettings", () => {
  it("não grava sem chave, e audita a mudança com o antes e o depois", async () => {
    const org = await createOrganization(app, `pedido-${randomUUID()}`);
    const agentId = await withOrg(app, org, addAgent);
    expect(await withOrg(app, org, (q) => setCallRequestSettings(q, { agentId, consentField: FIELD, consentValue: "true", consentText: "I agree to be called and texted about my estimate." }, NOW, null))).toBe("no_key");
    await withOrg(app, org, (q) => issueIntegrationKey(q, { kind: "deskcomm_call_requests", secretKey: KEY, now: NOW, actorUserId: null }));
    expect(await withOrg(app, org, (q) => setCallRequestSettings(q, { agentId, consentField: FIELD, consentValue: "true", consentText: "I agree to be called and texted about my estimate." }, NOW, null))).toBe("saved");
    const event = (await owner.pool.query("select payload from organization_events where organization_id = $1 and kind = 'integration_settings_changed'", [org])).rows[0] as { payload: unknown };
    expect(event.payload).toEqual({
      kind: "deskcomm_call_requests",
      before: { agentId: null, consentField: null, consentValue: null, consentTextVersion: null },
      after: { agentId, consentField: FIELD, consentValue: "true", consentTextVersion: 1 },
    });
  });
});

describe("o texto aceito", () => {
  it("cada mudança vira uma versão nova, o mesmo texto não cria versão, e o pedido guarda a versão que valia", async () => {
    const { org, keyId, agentId } = await scene();
    const save = (consentText: string) => withOrg(app, org, (q) => setCallRequestSettings(q, { agentId, consentField: FIELD, consentValue: "true", consentText }, NOW, null));
    const first = await receive(org, keyId, delivery({ phone: "+14155550101" }));
    await save("I agree to be called and texted about my estimate.");
    await save("I agree to be called and texted, including with an AI voice, about my estimate.");
    const second = await receive(org, keyId, delivery({ phone: "+14155550102" }));
    const versions = (await owner.pool.query<{ version: number; body: string }>("select version, body from integration_consent_texts where organization_id = $1 order by version", [org])).rows;
    expect(versions.map((v) => v.version)).toEqual([1, 2]);
    const versionOf = async (id: string) =>
      (await owner.pool.query<{ version: number | null }>("select t.version from call_requests r left join integration_consent_texts t on t.id = r.consent_text_id where r.id = $1", [id])).rows[0]?.version;
    expect(await versionOf(first.id)).toBe(1);
    expect(await versionOf(second.id)).toBe(2);
    const settings = await withOrg(app, org, (q) => callRequestSettings(q));
    expect(settings).toMatchObject({ consentTextVersion: 2, consentText: "I agree to be called and texted, including with an AI voice, about my estimate." });
  });

  it("sem texto aceito, nenhum pedido é aceito", async () => {
    const org = await createOrganization(app, `pedido-${randomUUID()}`);
    const { keyId } = await withOrg(app, org, async (q) => {
      const key = await issueIntegrationKey(q, { kind: "deskcomm_call_requests", secretKey: KEY, now: NOW, actorUserId: null });
      const agentId = await addAgent(q);
      await q.exec("update integration_keys set agent_id = $1, consent_field = $2, consent_value = 'true'", [agentId, FIELD]);
      return { keyId: key.id };
    });
    expect(await receive(org, keyId, delivery())).toMatchObject({ status: "refused", reason: "not_configured" });
  });
});

describe("consentValueOf", () => {
  it("texto, booleano e número viram texto; o resto não conta", () => {
    expect(consentValueOf("true")).toBe("true");
    expect(consentValueOf(" Yes, I agree ")).toBe("Yes, I agree");
    expect(consentValueOf(true)).toBe("true");
    expect(consentValueOf(1)).toBe("1");
    expect(consentValueOf(null)).toBeNull();
    expect(consentValueOf(["true"])).toBeNull();
    expect(consentValueOf({ v: "true" })).toBeNull();
  });
});
