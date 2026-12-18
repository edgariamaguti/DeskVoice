import { encryptSecret, withSystem } from "@deskvoice/core";
import { afterAll, describe, expect, it } from "vitest";
import { createCall, createOrganization, depsFor, eventsOf, fakeFetch, fakeLookup, openTestDbs, putSetting, secretKey, t0, task, tasksOf } from "../../test/helpers";
import deliverCrmUnanswered from "./deliver_crm_unanswered";
import reportUnansweredCall from "./report_unanswered_call";

/** O aviso ao CRM da ligação feita que ninguém atendeu (issue 769). */
const { app, owner } = openTestDbs();
afterAll(async () => {
  await app.close();
  await owner.close();
});

/** O token do conector, em claro: o teste procura este texto onde ele não pode aparecer. */
const TOKEN = "dsk_token-de-teste-do-crm";
const CRM = "https://crm.exemplo.com";
const NUMERO = "+14155550123";
const FIM = new Date(t0.getTime() + 30_000);

const conectaCrm = (org: string): Promise<void> => putSetting(app, org, "whatsapp.connector", { type: "deskcomm", url: CRM, token: encryptSecret(TOKEN, secretKey), crmUrl: CRM });

/** Uma ligação feita que ninguém atendeu, como o transporte a grava. */
async function naoAtendida(label: string, colunas: { erased?: boolean; semNumero?: boolean } = {}): Promise<{ org: string; callId: string }> {
  const org = await createOrganization(app, label);
  const callId = await createCall(app, org, t0);
  await withSystem(app, (q) =>
    q.exec(`update calls set direction = 'outbound', status = 'failed', end_reason = 'no_answer', ended_at = $2, from_e164 = '+14155550000', to_e164 = $3, erased_at = $4 where id = $1`, [
      callId,
      FIM,
      colunas.semNumero ? null : NUMERO,
      colunas.erased ? t0 : null,
    ]),
  );
  return { org, callId };
}

const avisos = async (org: string) => (await tasksOf(app, org)).filter((row) => row.kind === "deliver_crm_unanswered");
const eventos = async (callId: string, kind: string) => (await eventsOf(app, callId)).filter((event) => event.kind === kind).map((event) => event.payload);
const comTentativa = (org: string, callId: string, attempts: number) => ({ ...task(org, "deliver_crm_unanswered", {}, callId), attempts });
const crmQueResponde = (status = 200, data: unknown = { publicado: true, ja_publicado: false, contact_id: "c3a4b5d6-1e2f-4a3b-8c4d-5e6f7a8b9c33" }) =>
  fakeFetch(() => new Response(JSON.stringify(status < 300 ? { data } : { error: { code: "x" } }), { status }));

describe("deliver_crm_unanswered: a ligação feita que ninguém atendeu, avisada ao CRM (issue 769)", () => {
  it("ponta a ponta: report_unanswered_call põe o aviso na fila, e ele chega à rota do CRM com o número, o callId e o fim", async () => {
    const { org, callId } = await naoAtendida("aviso crm ponta a ponta");
    await conectaCrm(org);

    await reportUnansweredCall.run(task(org, "report_unanswered_call", {}, callId), depsFor(app));
    const fila = await avisos(org);
    expect(fila).toHaveLength(1);
    expect(await eventos(callId, "task_queued")).toContainEqual({ taskId: fila[0]?.id, kind: "deliver_crm_unanswered" });

    const net = crmQueResponde();
    await deliverCrmUnanswered.run({ ...comTentativa(org, callId, 1), id: fila[0]?.id as string }, depsFor(app, { fetch: net.fetch, lookup: fakeLookup() }));

    expect(net.requests).toHaveLength(1);
    expect(net.requests[0]?.url).toBe(`${CRM}/api/v1/voice/ligacao-feita-nao-atendida`);
    expect(net.requests[0]?.body).toEqual({ phone_e164: NUMERO, call_id: callId, ended_at: FIM.toISOString() });
    expect(net.requests[0]?.headers.authorization).toBe(`Bearer ${TOKEN}`);
    expect(await eventos(callId, "crm_unanswered_sent")).toEqual([{ outcome: "published", status: 200, attempt: 1 }]);
    expect(JSON.stringify(await eventsOf(app, callId))).not.toContain(TOKEN);
  });

  it("sem o conector do CRM, nada entra na fila", async () => {
    const { org, callId } = await naoAtendida("aviso crm sem conector");
    await reportUnansweredCall.run(task(org, "report_unanswered_call", {}, callId), depsFor(app));
    expect(await avisos(org)).toEqual([]);
  });

  it("uma vez por ligação: rodar de novo não enfileira outro, nem depois do desfecho na linha do tempo", async () => {
    const { org, callId } = await naoAtendida("aviso crm uma vez");
    await conectaCrm(org);
    await reportUnansweredCall.run(task(org, "report_unanswered_call", {}, callId), depsFor(app));
    await reportUnansweredCall.run(task(org, "report_unanswered_call", {}, callId), depsFor(app));
    expect(await avisos(org)).toHaveLength(1);

    await withSystem(app, (q) => q.exec("delete from tasks where call_id = $1 and kind = 'deliver_crm_unanswered'", [callId]));
    await deliverCrmUnanswered.run(comTentativa(org, callId, 1), depsFor(app, { fetch: crmQueResponde().fetch, lookup: fakeLookup() }));
    await reportUnansweredCall.run(task(org, "report_unanswered_call", {}, callId), depsFor(app));
    expect(await avisos(org)).toEqual([]);
  });

  it("o CRM já tinha publicado, ou o contato é pessoal: sucesso, com o que o CRM fez", async () => {
    const ja = await naoAtendida("aviso crm já publicado");
    await conectaCrm(ja.org);
    await deliverCrmUnanswered.run(comTentativa(ja.org, ja.callId, 1), depsFor(app, { fetch: crmQueResponde(200, { publicado: true, ja_publicado: true }).fetch, lookup: fakeLookup() }));
    expect(await eventos(ja.callId, "crm_unanswered_sent")).toEqual([{ outcome: "already_published", status: 200, attempt: 1 }]);

    const pessoal = await naoAtendida("aviso crm pessoal");
    await conectaCrm(pessoal.org);
    await deliverCrmUnanswered.run(comTentativa(pessoal.org, pessoal.callId, 1), depsFor(app, { fetch: crmQueResponde(200, { publicado: false, motivo: "contato_pessoal" }).fetch, lookup: fakeLookup() }));
    expect(await eventos(pessoal.callId, "crm_unanswered_sent")).toEqual([{ outcome: "not_published", status: 200, attempt: 1, reason: "contact_personal" }]);
  });

  it("número que o CRM não conhece (404): falha final, sem nova tentativa", async () => {
    const { org, callId } = await naoAtendida("aviso crm sem contato");
    await conectaCrm(org);
    await deliverCrmUnanswered.run(comTentativa(org, callId, 1), depsFor(app, { fetch: crmQueResponde(404).fetch, lookup: fakeLookup() }));
    expect(await eventos(callId, "crm_unanswered_failed")).toEqual([{ reason: "no_contact", status: 404, attempt: 1, retrying: false }]);
  });

  it("o CRM falha (503): marca que repete e devolve à fila; na última tentativa, desiste", async () => {
    const { org, callId } = await naoAtendida("aviso crm 503");
    await conectaCrm(org);
    await expect(deliverCrmUnanswered.run(comTentativa(org, callId, 1), depsFor(app, { fetch: crmQueResponde(503).fetch, lookup: fakeLookup() }))).rejects.toThrow(/HTTP 503/);
    await deliverCrmUnanswered.run(comTentativa(org, callId, 99), depsFor(app, { fetch: crmQueResponde(503).fetch, lookup: fakeLookup() }));
    expect(await eventos(callId, "crm_unanswered_failed")).toEqual([
      { reason: "http", status: 503, attempt: 1, retrying: true },
      { reason: "http", status: 503, attempt: 99, retrying: false },
    ]);
  });

  it("o conector deixou de ser o do CRM entre a fila e o envio: nada sai, e não é falha", async () => {
    const { org, callId } = await naoAtendida("aviso crm conector trocado");
    await putSetting(app, org, "whatsapp.connector", { type: "webhook", url: "https://hooks.exemplo.com/aviso", token: encryptSecret(TOKEN, secretKey) });
    const net = crmQueResponde();
    await deliverCrmUnanswered.run(comTentativa(org, callId, 1), depsFor(app, { fetch: net.fetch, lookup: fakeLookup() }));
    expect(net.requests).toHaveLength(0);
    expect(await eventos(callId, "crm_unanswered_skipped")).toEqual([{ reason: "no_crm" }]);
    expect(await eventos(callId, "crm_unanswered_failed")).toEqual([]);
  });

  it.each([
    ["apagada a pedido do titular", { erased: true }, "erased"],
    ["sem o número de quem foi chamado", { semNumero: true }, "no_number"],
  ] as const)("ligação %s: nada sai", async (label, colunas, reason) => {
    const { org, callId } = await naoAtendida(`aviso crm ${label}`, colunas);
    await conectaCrm(org);
    const net = crmQueResponde();
    await deliverCrmUnanswered.run(comTentativa(org, callId, 1), depsFor(app, { fetch: net.fetch, lookup: fakeLookup() }));
    expect(net.requests).toHaveLength(0);
    expect(await eventos(callId, "crm_unanswered_failed")).toEqual([{ reason, status: null, attempt: 1, retrying: false }]);
  });
});
