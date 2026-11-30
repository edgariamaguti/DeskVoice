import { createHmac, randomUUID } from "node:crypto";
import { withOrg } from "@deskvoice/core";
import { afterAll, describe, expect, it } from "vitest";
import { call, createOrganization, createUser, NOW, startPanel } from "../../../../test/kit";
import { MAX_REQUEST_BYTES } from "../../../server/integration-keys";
import { DELETE as disable, GET as read, POST as issue } from "./integrations/deskcomm/route";
import { PUT as saveSettings } from "./integrations/deskcomm/settings/route";
import { POST as receive } from "./integrations/deskcomm/call-requests/[id]/route";

/**
 * A chave de integração pela tela e a rota pública que o DeskcommCRM chama (registro 0023, fatia 2).
 * A assinatura dos envios é feita aqui como o `call_webhook` do CRM faz.
 */
const panel = startPanel();
afterAll(() => panel.close());

interface Issued {
  key: { id: string; enabled: boolean };
  url: string;
  publicAddress: boolean;
  secret: string;
}

async function scene(label: string) {
  const org = await createOrganization(panel.app, `Integração ${label}`);
  const admin = await createUser(panel.app, org, "admin");
  const operator = await createUser(panel.app, org, "operator");
  return { org, admin, operator };
}

const BODY = JSON.stringify({ event: "lead.created", delivery_id: "entrega-1", data: { contact: { phone_number: "+14155550100" } } });
const seconds = (at: Date): number => Math.floor(at.getTime() / 1000);

/** Um envio como o CRM manda: corpo cru, assinatura com carimbo e id da entrega. */
function delivery(secret: string, options: { body?: string; stamp?: number; deliveryId?: string; signature?: string | null } = {}): Request {
  const body = options.body ?? BODY;
  const stamp = options.stamp ?? seconds(NOW);
  const deliveryId = options.deliveryId ?? randomUUID();
  const hmac = createHmac("sha256", secret).update(`${stamp}.${deliveryId}.${body}`).digest("hex");
  const headers: Record<string, string> = { "content-type": "application/json", "x-webhook-delivery": deliveryId, "x-webhook-timestamp": String(stamp) };
  const signature = options.signature === undefined ? `t=${stamp},v1=${hmac}` : options.signature;
  if (signature !== null) headers["x-webhook-signature"] = signature;
  return new Request("https://panel.test/api/v1/integrations/deskcomm/call-requests/x", { method: "POST", headers, body });
}

/** O status e, na recusa antes de gravar, o código; gravado o pedido, o status dele e o motivo. */
async function send(id: string, request: Request): Promise<{ status: number; code: string | undefined }> {
  const response = await receive(request, { params: Promise.resolve({ id }) });
  const json = (await response.json()) as { error?: { code: string }; data?: { status: string; reason?: string } };
  return { status: response.status, code: json.error?.code ?? (json.data ? `${json.data.status}${json.data.reason ? `:${json.data.reason}` : ""}` : undefined) };
}

describe("a chave pela tela", () => {
  it("o admin cria, vê sem o segredo e troca; o segredo aparece só na criação e na troca", async () => {
    const { admin } = await scene("tela");
    expect((await call(read, { cookie: admin.cookie })).data).toEqual({ key: null, settings: { agentId: null, consentField: null, consentValue: null, consentText: null, consentTextVersion: null }, url: null, publicAddress: true });

    const created = await call(issue, { method: "POST", cookie: admin.cookie });
    expect(created.status).toBe(200);
    const first = created.data as Issued;
    expect(first.secret).toMatch(/^dvik_/);
    expect(first.url).toBe(`https://panel.test/api/v1/integrations/deskcomm/call-requests/${first.key.id}`);

    const shown = await call(read, { cookie: admin.cookie });
    expect(shown.text).not.toContain(first.secret);
    expect(shown.data).toMatchObject({ key: { id: first.key.id, enabled: true }, url: first.url });

    const rotated = (await call(issue, { method: "POST", cookie: admin.cookie })).data as Issued;
    expect(rotated.key.id).toBe(first.key.id);
    expect(rotated.secret).not.toBe(first.secret);
    // A anterior deixa de valer na hora.
    expect(await send(first.key.id, delivery(first.secret))).toEqual({ status: 401, code: "bad_signature" });
    expect(await send(first.key.id, delivery(rotated.secret))).toEqual({ status: 200, code: "refused:not_configured" });
  });

  it("o operador não cria, não vê e não desliga", async () => {
    const { operator } = await scene("operador");
    expect((await call(read, { cookie: operator.cookie })).status).toBe(403);
    expect((await call(issue, { method: "POST", cookie: operator.cookie })).status).toBe(403);
    expect((await call(disable, { method: "DELETE", cookie: operator.cookie })).status).toBe(403);
  });

  it("desligar recusa todo pedido, mesmo bem assinado; trocar religa", async () => {
    const { admin } = await scene("desligar");
    const issued = (await call(issue, { method: "POST", cookie: admin.cookie })).data as Issued;
    const off = await call(disable, { method: "DELETE", cookie: admin.cookie });
    expect(off.data).toMatchObject({ key: { enabled: false } });
    expect(await send(issued.key.id, delivery(issued.secret))).toEqual({ status: 403, code: "integration_disabled" });
    const again = (await call(issue, { method: "POST", cookie: admin.cookie })).data as Issued;
    expect(await send(again.key.id, delivery(again.secret))).toEqual({ status: 200, code: "refused:not_configured" });
  });
});

describe("a rota pública", () => {
  it("falha fechado em cada recusa da assinatura", async () => {
    const { admin } = await scene("recusas");
    const { key, secret } = (await call(issue, { method: "POST", cookie: admin.cookie })).data as Issued;
    expect(await send(key.id, delivery(secret, { signature: null }))).toEqual({ status: 401, code: "missing_signature" });
    expect(await send(key.id, delivery(secret, { signature: createHmac("sha256", secret).update(BODY).digest("hex") }))).toEqual({ status: 401, code: "malformed_signature" });
    expect(await send(key.id, delivery(secret, { stamp: seconds(NOW) - 301 }))).toEqual({ status: 401, code: "stale_timestamp" });
    expect(await send(key.id, delivery("dvik_outro-segredo"))).toEqual({ status: 401, code: "bad_signature" });
  });

  it("confere o corpo exato que chegou: o mesmo JSON com outro espaço não passa", async () => {
    const { admin } = await scene("corpo");
    const { key, secret } = (await call(issue, { method: "POST", cookie: admin.cookie })).data as Issued;
    const signed = delivery(secret);
    const tampered = new Request(signed.url, { method: "POST", headers: signed.headers, body: JSON.stringify(JSON.parse(BODY), null, 2) });
    expect(await send(key.id, tampered)).toEqual({ status: 401, code: "bad_signature" });
  });

  it("id que não existe, ou que não é uuid, é 404 sem conferir nada", async () => {
    expect(await send(randomUUID(), delivery("qualquer"))).toEqual({ status: 404, code: "not_found" });
    expect(await send("nao-e-uuid", delivery("qualquer"))).toEqual({ status: 404, code: "not_found" });
  });

  it("recusa corpo acima do teto", async () => {
    const { admin } = await scene("teto");
    const { key, secret } = (await call(issue, { method: "POST", cookie: admin.cookie })).data as Issued;
    expect(await send(key.id, delivery(secret, { body: "x".repeat(MAX_REQUEST_BYTES + 1) }))).toEqual({ status: 413, code: "payload_too_large" });
  });

  it("com agente e regra, o pedido com consentimento é aceito; o mesmo envio de novo devolve o mesmo pedido", async () => {
    const { org, admin } = await scene("aceito");
    const { key, secret } = (await call(issue, { method: "POST", cookie: admin.cookie })).data as Issued;
    const agentId = await withOrg(panel.app, org, async (q) => (await q.one<{ id: string }>("insert into agents (organization_id, name, engine) values ($1, 'Ava', 'simulated') returning id", [q.organizationId]))?.id ?? "");
    const saved = await call(saveSettings, { method: "PUT", cookie: admin.cookie, body: { agentId, consentField: "custom_disclaimer_tcpa", consentValue: "true", consentText: "I agree to be called and texted about my estimate." } });
    expect(saved.status).toBe(200);
    const body = JSON.stringify({ event: "lead.created", data: { lead: { id: "lead-9", custom_fields: { custom_disclaimer_tcpa: "true" } }, contact: { id: "contact-9", phone_number: "+14155550100" } } });
    const deliveryId = randomUUID();
    expect(await send(key.id, delivery(secret, { body, deliveryId }))).toEqual({ status: 200, code: "due" });
    expect(await send(key.id, delivery(secret, { body, deliveryId }))).toEqual({ status: 200, code: "due" });
    const noConsent = JSON.stringify({ event: "lead.created", data: { lead: { custom_fields: { custom_disclaimer_tcpa: "false" } }, contact: { phone_number: "+14155550199" } } });
    expect(await send(key.id, delivery(secret, { body: noConsent }))).toEqual({ status: 200, code: "refused:no_consent" });
    const rows = await withOrg(panel.app, org, (q) => q.many<{ status: string }>("select status from call_requests order by created_at, status"));
    expect(rows.map((row) => row.status).sort()).toEqual(["due", "refused"]);
  });

  it("as regras do agente e do consentimento: só o admin grava, os três juntos e um agente desta organização", async () => {
    const { admin, operator } = await scene("regras");
    expect((await call(saveSettings, { method: "PUT", cookie: admin.cookie, body: { agentId: null, consentField: null, consentValue: null, consentText: null } })).code).toBe("no_key");
    await call(issue, { method: "POST", cookie: admin.cookie });
    expect((await call(saveSettings, { method: "PUT", cookie: operator.cookie, body: { agentId: null, consentField: null, consentValue: null, consentText: null } })).status).toBe(403);
    expect((await call(saveSettings, { method: "PUT", cookie: admin.cookie, body: { agentId: null, consentField: "x", consentValue: null, consentText: null } })).code).toBe("validation_error");
    expect((await call(saveSettings, { method: "PUT", cookie: admin.cookie, body: { agentId: randomUUID(), consentField: "x", consentValue: "true", consentText: "I agree to be called and texted about my estimate." } })).code).toBe("agent_not_found");
  });

  it("corpo que não é JSON é recusado antes de gravar", async () => {
    const { admin } = await scene("json");
    const { key, secret } = (await call(issue, { method: "POST", cookie: admin.cookie })).data as Issued;
    expect(await send(key.id, delivery(secret, { body: "não é json" }))).toEqual({ status: 400, code: "invalid_json" });
  });

  it("a chave de uma organização não autoriza pelo id da outra", async () => {
    const a = await scene("isolamento A");
    const b = await scene("isolamento B");
    const keyA = (await call(issue, { method: "POST", cookie: a.admin.cookie })).data as Issued;
    const keyB = (await call(issue, { method: "POST", cookie: b.admin.cookie })).data as Issued;
    expect(await send(keyA.key.id, delivery(keyB.secret))).toEqual({ status: 401, code: "bad_signature" });
    expect(await send(keyB.key.id, delivery(keyA.secret))).toEqual({ status: 401, code: "bad_signature" });
  });
});
