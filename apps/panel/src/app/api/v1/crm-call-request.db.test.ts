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

const envelope = (fields: Record<string, unknown>, phone: string | null = "+15555550142", id = `entrega-${++delivery}`) => ({
  id,
  body: JSON.stringify({ event: "lead.created", occurred_at: NOW.toISOString(), delivery_id: id, data: { lead: { id: "l-1", custom_fields: fields }, contact: { id: "c-1", phone_number: phone } } }),
});

async function send(
  body: string,
  id: string,
  options: { secret?: string; stamp?: number; organizationId?: string; deliveryHeader?: string } = {},
): Promise<{ status: number; body: Record<string, unknown> }> {
  const stamp = options.stamp ?? Math.floor(panel.clock.at.getTime() / 1000);
  const v1 = createHmac("sha256", options.secret ?? SECRET).update(`${stamp}.${id}.${body}`).digest("hex");
  const response = await request(
    new Request("https://panel.test/api/v1/crm/call-requests/x", {
      method: "POST",
      headers: { "content-type": "application/json", "x-webhook-delivery": options.deliveryHeader ?? id, "x-webhook-signature": `t=${stamp},v1=${v1}` },
      body,
    }),
    { params: Promise.resolve({ organizationId: options.organizationId ?? org }) },
  );
  return { status: response.status, body: (await response.json()) as Record<string, unknown> };
}

const rows = () => withOrg(panel.app, org, (q) => q.many<{ delivery_id: string; call_id: string | null; refusal_code: string | null }>("select delivery_id, call_id, refusal_code from crm_call_requests order by created_at, delivery_id"));
const outboundRequests = () => panel.voice.requests.filter((item) => item.url.endsWith("/calls/outbound"));

beforeAll(async () => {
  org = await createOrganization(panel.app, "pedido de ligação pelo crm");
  otherOrg = await createOrganization(panel.app, "outra organização");
  admin = (await createUser(panel.app, org, "admin")).cookie;
  agent = await insert(panel.app, org, "insert into agents (organization_id, name, engine) values ($1, 'Ava', 'simulated') returning id", [org]);
  otherAgent = await insert(panel.app, otherOrg, "insert into agents (organization_id, name, engine) values ($1, 'Outro', 'simulated') returning id", [otherOrg]);
});

afterAll(() => panel.close());

beforeEach(() => {
  panel.voice.requests.length = 0;
  panel.voice.respond = () => Response.json({ callId: "11111111-2222-4333-8444-555555555555" });
});

describe("configuração do pedido de ligação pelo CRM", () => {
  it("sem nada gravado, a entrada responde 404, e não há ligação", async () => {
    const { id, body } = envelope({ sms_consent: "true" });
    expect(await send(body, id)).toEqual({ status: 404, body: expect.objectContaining({ code: "not_configured" }) as unknown });
    expect(outboundRequests()).toEqual([]);
  });

  it("a primeira gravação pede o segredo, e a leitura nunca devolve o segredo", async () => {
    expect(await call(writeSetting, { method: "PUT", cookie: admin, params: KEY, body: { value: { agentId: agent, consentField: "sms_consent" } } })).toMatchObject({ status: 400, code: "secret_required" });
    expect(await call(writeSetting, { method: "PUT", cookie: admin, params: KEY, body: { value: { agentId: agent, consentField: "sms_consent", secret: SECRET } } })).toMatchObject({ status: 200 });
    const read = await call(readSetting, { cookie: admin, params: KEY });
    expect(read.data).toEqual({ key: "deskcomm.call_request", value: { agentId: agent, consentField: "sms_consent", secret: { configured: true } } });
    expect(read.text).not.toContain(SECRET);
  });

  it("agente de outra organização é recusado", async () => {
    expect(await call(writeSetting, { method: "PUT", cookie: admin, params: KEY, body: { value: { agentId: otherAgent, consentField: "sms_consent" } } })).toMatchObject({ status: 400, code: "agent_not_found" });
  });

  it("gravar de novo sem segredo mantém o segredo gravado", async () => {
    expect(await call(writeSetting, { method: "PUT", cookie: admin, params: KEY, body: { value: { agentId: agent, consentField: "sms_consent" } } })).toMatchObject({ status: 200 });
    const { id, body } = envelope({ sms_consent: "yes" });
    expect((await send(body, id)).status).toBe(200);
  });
});

describe("pedido de ligação pelo CRM", () => {
  it("com assinatura certa e autorização: pede a ligação ao processo de voz uma vez e guarda a ligação", async () => {
    const { id, body } = envelope({ sms_consent: "true" }, "+1 (555) 555-0199");
    expect(await send(body, id)).toEqual({ status: 200, body: { callId: "11111111-2222-4333-8444-555555555555" } });
    expect(outboundRequests().map((item) => item.body)).toEqual([{ organizationId: org, agentId: agent, toE164: "+15555550199" }]);
    expect((await rows()).find((row) => row.delivery_id === id)).toEqual({ delivery_id: id, call_id: "11111111-2222-4333-8444-555555555555", refusal_code: null });

    // A repetição da mesma entrega pelo CRM recebe a mesma ligação, sem discar de novo.
    expect(await send(body, id)).toEqual({ status: 200, body: { callId: "11111111-2222-4333-8444-555555555555", repeated: true } });
    expect(outboundRequests()).toHaveLength(1);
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
    expect((await rows()).some((row) => row.delivery_id === id)).toBe(false);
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
    expect((await rows()).find((row) => row.delivery_id === id)).toEqual({ delivery_id: id, call_id: null, refusal_code: "outside_window" });
  });

  it("processo de voz fora do ar: 502, a entrega fica livre e a repetição do CRM liga", async () => {
    panel.voice.respond = () => {
      throw new Error("connect ECONNREFUSED");
    };
    const { id, body } = envelope({ sms_consent: "1" });
    expect(await send(body, id)).toMatchObject({ status: 502, body: { code: "voice_unavailable" } });
    expect((await rows()).some((row) => row.delivery_id === id)).toBe(false);

    panel.voice.respond = () => Response.json({ callId: "99999999-2222-4333-8444-555555555555" });
    expect(await send(body, id)).toEqual({ status: 200, body: { callId: "99999999-2222-4333-8444-555555555555" } });
    expect(outboundRequests()).toHaveLength(2);
  });

  it("desligar apaga a configuração, e a entrada volta a responder 404", async () => {
    expect(await call(writeSetting, { method: "PUT", cookie: admin, params: KEY, body: { value: null } })).toMatchObject({ status: 200 });
    const { id, body } = envelope({ sms_consent: "true" });
    expect((await send(body, id)).status).toBe(404);
  });
});
