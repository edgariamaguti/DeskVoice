import { createHmac } from "node:crypto";
import { withOrg } from "@deskvoice/core";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { NOW, call, createOrganization, createUser, insert, startPanel } from "../../../../test/kit";
import { POST as request } from "./crm/call-requests/[organizationId]/route";
import { GET as readSetting, PUT as writeSetting } from "./settings/[key]/route";

const panel = startPanel();
const SECRET = "segredo-da-regra-do-crm";
const KEY = { key: "deskcomm.call_request" };
let org: string;
let otherOrg: string;
let admin: string;
let agent: string;
let otherAgent: string;
let delivery = 0;

/** O envelope de um evento do CRM. Os campos vêm com a versão do texto aceito, a não ser que o teste a tire. */
const envelope = (fields: Record<string, unknown>, phone: string | null = "+15555550142", id = `entrega-${++delivery}`) => ({
  id,
  body: JSON.stringify({
    event: "lead.created",
    occurred_at: NOW.toISOString(),
    delivery_id: id,
    data: { lead: { id: "l-1", custom_fields: { consent_text_version: "v3", ...fields } }, contact: { id: "c-1", phone_number: phone } },
  }),
});
const CONFIG = { agentId: "", consentField: "sms_consent", consentVersionField: "consent_text_version" };

async function send(
  body: string,
  id: string,
  options: { secret?: string; stamp?: number; organizationId?: string; deliveryHeader?: string | null; idempotencyKey?: string } = {},
): Promise<{ status: number; body: Record<string, unknown> }> {
  const stamp = options.stamp ?? Math.floor(panel.clock.at.getTime() / 1000);
  const v1 = createHmac("sha256", options.secret ?? SECRET).update(`${stamp}.${id}.${body}`).digest("hex");
  // Como a ação "Chamar webhook" do CRM manda: sem `Idempotency-Key`, a não ser que o teste peça uma.
  const delivery = options.deliveryHeader === undefined ? id : options.deliveryHeader;
  const response = await request(
    new Request("https://panel.test/api/v1/crm/call-requests/x", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-webhook-signature": `t=${stamp},v1=${v1}`,
        ...(delivery !== null && { "x-webhook-delivery": delivery }),
        ...(options.idempotencyKey !== undefined && { "idempotency-key": options.idempotencyKey }),
      },
      body,
    }),
    { params: Promise.resolve({ organizationId: options.organizationId ?? org }) },
  );
  return { status: response.status, body: (await response.json()) as Record<string, unknown> };
}

interface Row {
  id: string;
  delivery_id: string;
  idempotency_key: string;
  call_id: string | null;
  refusal_code: string | null;
  consent_field: string;
  consent_value: string;
  consent_version_field: string;
  consent_version: string;
}
const rows = () => withOrg(panel.app, org, (q) => q.many<Row>("select id, delivery_id, idempotency_key, call_id, refusal_code, consent_field, consent_value, consent_version_field, consent_version from crm_call_requests order by created_at, delivery_id"));
const row = async (deliveryId: string) => (await rows()).find((item) => item.delivery_id === deliveryId);
const CALL = "11111111-2222-4333-8444-555555555555";
const OTHER_CALL = "99999999-2222-4333-8444-555555555555";
const events = (callId: string) => withOrg(panel.app, org, (q) => q.many<{ kind: string; payload: Record<string, unknown> }>("select kind, payload from call_events where call_id = $1 order by id", [callId]));
const outboundRequests = () => panel.voice.requests.filter((item) => item.url.endsWith("/calls/outbound"));

beforeAll(async () => {
  org = await createOrganization(panel.app, "pedido de ligação pelo crm");
  otherOrg = await createOrganization(panel.app, "outra organização");
  admin = (await createUser(panel.app, org, "admin")).cookie;
  agent = await insert(panel.app, org, "insert into agents (organization_id, name, engine) values ($1, 'Ava', 'simulated') returning id", [org]);
  otherAgent = await insert(panel.app, otherOrg, "insert into agents (organization_id, name, engine) values ($1, 'Outro', 'simulated') returning id", [otherOrg]);
  CONFIG.agentId = agent;
  // As ligações que o processo de voz falso devolve: existem de verdade, para a linha do tempo.
  for (const id of [CALL, OTHER_CALL]) {
    await insert(panel.app, org, "insert into calls (id, organization_id, agent_id, direction, channel, status, started_at) values ($1, $2, $3, 'outbound', 'phone', 'ringing', $4) returning id", [id, org, agent, NOW]);
  }
});

afterAll(() => panel.close());

beforeEach(() => {
  panel.voice.requests.length = 0;
  panel.voice.respond = () => Response.json({ callId: CALL });
});

describe("configuração do pedido de ligação pelo CRM", () => {
  it("sem nada gravado, a entrada responde 404, e não há ligação", async () => {
    const { id, body } = envelope({ sms_consent: "true" });
    expect(await send(body, id)).toEqual({ status: 404, body: expect.objectContaining({ code: "not_configured" }) as unknown });
    expect(outboundRequests()).toEqual([]);
  });

  it("a primeira gravação pede o segredo, e a leitura nunca devolve o segredo", async () => {
    expect(await call(writeSetting, { method: "PUT", cookie: admin, params: KEY, body: { value: { ...CONFIG } } })).toMatchObject({ status: 400, code: "secret_required" });
    expect(await call(writeSetting, { method: "PUT", cookie: admin, params: KEY, body: { value: { ...CONFIG, secret: SECRET } } })).toMatchObject({ status: 200 });
    const read = await call(readSetting, { cookie: admin, params: KEY });
    expect(read.data).toEqual({ key: "deskcomm.call_request", value: { ...CONFIG, secret: { configured: true } } });
    expect(read.text).not.toContain(SECRET);
  });

  it("agente de outra organização é recusado", async () => {
    expect(await call(writeSetting, { method: "PUT", cookie: admin, params: KEY, body: { value: { ...CONFIG, agentId: otherAgent } } })).toMatchObject({ status: 400, code: "agent_not_found" });
  });

  it("gravar de novo sem segredo mantém o segredo gravado", async () => {
    expect(await call(writeSetting, { method: "PUT", cookie: admin, params: KEY, body: { value: { ...CONFIG } } })).toMatchObject({ status: 200 });
    const { id, body } = envelope({ sms_consent: "yes" });
    expect((await send(body, id)).status).toBe(200);
  });
});

describe("pedido de ligação pelo CRM", () => {
  it("com assinatura certa, autorização e versão do texto: liga uma vez, grava a prova e a mostra na linha do tempo", async () => {
    const { id, body } = envelope({ sms_consent: "true" }, "+1 (555) 555-0199");
    const first = await send(body, id);
    expect(first).toEqual({ status: 200, body: { callId: CALL, requestId: expect.any(String) as unknown } });
    expect(outboundRequests().map((item) => item.body)).toEqual([{ organizationId: org, agentId: agent, toE164: "+15555550199" }]);
    expect(await row(id)).toEqual({
      id: first.body.requestId,
      delivery_id: id,
      idempotency_key: id,
      call_id: CALL,
      refusal_code: null,
      consent_field: "sms_consent",
      consent_value: "true",
      consent_version_field: "consent_text_version",
      consent_version: "v3",
    });
    expect((await events(CALL)).filter((event) => event.kind === "crm_call_requested" && event.payload.requestId === first.body.requestId)).toEqual([
      { kind: "crm_call_requested", payload: { requestId: first.body.requestId, consentField: "sms_consent", consentValue: "true", consentVersionField: "consent_text_version", consentVersion: "v3" } },
    ]);

    // A repetição da mesma entrega pelo CRM recebe a mesma ligação, sem discar de novo.
    expect(await send(body, id)).toEqual({ status: 200, body: { callId: CALL, requestId: first.body.requestId, repeated: true } });
    expect(outboundRequests()).toHaveLength(1);
  });

  it("sem a versão do texto aceito: 422 no_consent_version, e nada é pedido nem gravado", async () => {
    for (const version of [undefined, "", "   ", null, { v: 1 }]) {
      const { id, body } = envelope({ sms_consent: "true", consent_text_version: version });
      expect(await send(body, id)).toEqual({ status: 422, body: expect.objectContaining({ code: "no_consent_version" }) as unknown });
      expect(await row(id)).toBeUndefined();
    }
    expect(outboundRequests()).toEqual([]);
  });

  it("sem Idempotency-Key, a chave é a entrega do CRM: a mesma entrega repetida não disca de novo", async () => {
    const { id, body } = envelope({ sms_consent: "true" });
    const first = await send(body, id);
    expect(first).toEqual({ status: 200, body: { callId: CALL, requestId: expect.any(String) as unknown } });
    expect(await send(body, id)).toEqual({ status: 200, body: { callId: CALL, requestId: first.body.requestId, repeated: true } });
    expect(await send(body, id)).toEqual({ status: 200, body: { callId: CALL, requestId: first.body.requestId, repeated: true } });
    expect(outboundRequests()).toHaveLength(1);
    expect(await row(id)).toMatchObject({ delivery_id: id, idempotency_key: id });
  });

  it("sem Idempotency-Key e sem a entrega, ou com chave inválida: 400 idempotency_key_required, e nada é pedido nem gravado", async () => {
    const none = envelope({ sms_consent: "true" });
    expect(await send(none.body, none.id, { deliveryHeader: null })).toEqual({ status: 400, body: expect.objectContaining({ code: "idempotency_key_required" }) as unknown });
    expect(await row(none.id)).toBeUndefined();
    for (const key of ["", "com espaço"]) {
      const { id, body } = envelope({ sms_consent: "true" });
      expect(await send(body, id, { idempotencyKey: key })).toEqual({ status: 400, body: expect.objectContaining({ code: "idempotency_key_required" }) as unknown });
      expect(await row(id)).toBeUndefined();
    }
    expect(outboundRequests()).toEqual([]);
  });

  it("com Idempotency-Key, ela vale como chave: a mesma chave numa entrega nova devolve a primeira resposta, sem discar de novo", async () => {
    const one = envelope({ sms_consent: "true" });
    const first = await send(one.body, one.id, { idempotencyKey: "lead-77:pedido-1" });
    expect(first).toMatchObject({ status: 200, body: { callId: CALL } });
    expect(await row(one.id)).toMatchObject({ delivery_id: one.id, idempotency_key: "lead-77:pedido-1" });

    const two = envelope({ sms_consent: "true" }, "+15555550177");
    expect(await send(two.body, two.id, { idempotencyKey: "lead-77:pedido-1" })).toEqual({ status: 200, body: { callId: CALL, requestId: first.body.requestId, repeated: true } });
    expect(outboundRequests()).toHaveLength(1);
    expect(await row(two.id)).toBeUndefined();
  });

  it("a mesma Idempotency-Key de um pedido recusado pela política: a mesma recusa, sem discar de novo", async () => {
    panel.voice.respond = () => Response.json({ code: "daily_cap_reached", message: "Daily cap." }, { status: 409 });
    const one = envelope({ sms_consent: "true" });
    const first = await send(one.body, one.id, { idempotencyKey: "lead-78:pedido-1" });
    expect(first).toMatchObject({ status: 422, body: { code: "daily_cap_reached" } });
    panel.voice.respond = () => Response.json({ callId: CALL });
    const two = envelope({ sms_consent: "true" });
    expect(await send(two.body, two.id, { idempotencyKey: "lead-78:pedido-1" })).toMatchObject({ status: 422, body: { code: "daily_cap_reached", requestId: first.body.requestId, repeated: true } });
    expect(outboundRequests()).toHaveLength(1);
  });

  it("a chave é por organização: o banco recusa a mesma chave duas vezes na mesma organização", async () => {
    const insertRow = (deliveryId: string) =>
      withOrg(panel.app, org, (q) =>
        q.exec(
          "insert into crm_call_requests (organization_id, delivery_id, idempotency_key, consent_field, consent_value, consent_version_field, consent_version) values ($1, $2, 'chave-repetida-no-banco', 'a', 'true', 'b', 'v1')",
          [org, deliveryId],
        ),
      );
    await insertRow("banco-1");
    await expect(insertRow("banco-2")).rejects.toThrow(/crm_call_requests_idempotency_key_idx/);
    await withOrg(panel.app, org, (q) => q.exec("delete from crm_call_requests where idempotency_key = 'chave-repetida-no-banco'"));
  });

  it.each([
    ["o negócio como lista", (id: string) => ({ delivery_id: id, data: { lead: [{ custom_fields: { sms_consent: "true", consent_text_version: "v3" } }], contact: { phone_number: "+15555550142" } } })],
    ["o contato como lista", (id: string) => ({ delivery_id: id, data: { lead: { custom_fields: { sms_consent: "true", consent_text_version: "v3" } }, contact: [{ phone_number: "+15555550142" }] } })],
    ["o evento como lista", (id: string) => ({ delivery_id: id, data: [{ lead: { custom_fields: { sms_consent: "true", consent_text_version: "v3" } }, contact: { phone_number: "+15555550142" } }] })],
    ["o corpo como lista", (id: string) => [{ delivery_id: id }]],
  ])("um lead por pedido, sem lote (%s): 400 invalid_body, e nada é pedido", async (_label, make) => {
    const id = `lote-${++delivery}`;
    expect(await send(JSON.stringify(make(id)), id)).toEqual({ status: 400, body: expect.objectContaining({ code: "invalid_body" }) as unknown });
    expect(outboundRequests()).toEqual([]);
  });

  it.each([
    ["campo ausente", {}],
    ["campo vazio", { sms_consent: "" }],
    ["resposta negativa", { sms_consent: "false" }],
    ["outro campo afirmativo", { marketing: "true" }],
  ])("sem autorização (%s): 422 no_consent, e nada é pedido nem gravado", async (_label, fields) => {
    const { id, body } = envelope(fields);
    expect(await send(body, id)).toEqual({ status: 422, body: expect.objectContaining({ code: "no_consent" }) as unknown });
    expect(outboundRequests()).toEqual([]);
    expect(await row(id)).toBeUndefined();
  });

  it("contato sem telefone válido: 422 invalid_number", async () => {
    const { id, body } = envelope({ sms_consent: "true" }, "abc");
    expect((await send(body, id)).body).toMatchObject({ code: "invalid_number" });
    expect(outboundRequests()).toEqual([]);
  });

  it("assinatura errada, carimbo velho ou entrega trocada: 401, e nada é pedido", async () => {
    const one = envelope({ sms_consent: "true" });
    expect(await send(one.body, one.id, { secret: "outro-segredo-qualquer-123" })).toMatchObject({ status: 401, body: { code: "signature_mismatch" } });
    expect(await send(one.body, one.id, { stamp: Math.floor(NOW.getTime() / 1000) - 600 })).toMatchObject({ status: 401, body: { code: "signature_stale" } });
    expect(await send(one.body, one.id, { deliveryHeader: "outra-entrega" })).toMatchObject({ status: 401, body: { code: "signature_mismatch" } });
    expect(outboundRequests()).toEqual([]);
  });

  it("outra organização no endereço: 404, sem aprender nada", async () => {
    const { id, body } = envelope({ sms_consent: "true" });
    expect((await send(body, id, { organizationId: otherOrg })).status).toBe(404);
    expect((await send(body, id, { organizationId: "nao-e-uuid" })).status).toBe(404);
    expect(outboundRequests()).toEqual([]);
  });

  it("a política de saída recusa: 422 com o código dela, e a repetição não disca de novo", async () => {
    panel.voice.respond = () => Response.json({ code: "outside_window", message: "Outside the calling window." }, { status: 409 });
    const { id, body } = envelope({ sms_consent: "on" });
    expect(await send(body, id)).toMatchObject({ status: 422, body: { code: "outside_window" } });
    expect(await send(body, id)).toMatchObject({ status: 422, body: { code: "outside_window" } });
    expect(outboundRequests()).toHaveLength(1);
    expect(await row(id)).toMatchObject({ delivery_id: id, call_id: null, refusal_code: "outside_window", consent_value: "on", consent_version: "v3" });
  });

  it("processo de voz fora do ar: 502, a entrega fica livre e a repetição do CRM liga", async () => {
    panel.voice.respond = () => {
      throw new Error("connect ECONNREFUSED");
    };
    const { id, body } = envelope({ sms_consent: "1" });
    expect(await send(body, id)).toMatchObject({ status: 502, body: { code: "voice_unavailable" } });
    expect(await row(id)).toBeUndefined();

    panel.voice.respond = () => Response.json({ callId: OTHER_CALL });
    expect(await send(body, id)).toMatchObject({ status: 200, body: { callId: OTHER_CALL } });
    expect(outboundRequests()).toHaveLength(2);
  });

  it("desligar apaga a configuração, e a entrada volta a responder 404", async () => {
    expect(await call(writeSetting, { method: "PUT", cookie: admin, params: KEY, body: { value: null } })).toMatchObject({ status: 200 });
    const { id, body } = envelope({ sms_consent: "true" });
    expect((await send(body, id)).status).toBe(404);
  });
});
