import { CRM_CALL_NOTE_SETTING, encryptSecret, withSystem } from "@deskvoice/core";
import { afterAll, describe, expect, it } from "vitest";
import { createCall, createOrganization, depsFor, openTestDbs, putSetting, secretKey, t0, task, tasksOf } from "../../test/helpers";
import reportUnansweredCall from "./report_unanswered_call";

/** O aviso da ligação feita que ninguém atendeu (issue 769): o relatório e a nota do CRM na fila. */
const { app, owner } = openTestDbs();
afterAll(async () => {
  await app.close();
  await owner.close();
});

const NUMERO = "+14155550123";

/** Uma ligação terminada como o transporte grava a que ninguém atendeu, com as colunas trocáveis. */
async function ligacao(label: string, colunas: { direction?: "inbound" | "outbound"; endReason?: string; callBackOf?: boolean; erased?: boolean } = {}): Promise<{ org: string; callId: string }> {
  const org = await createOrganization(app, label);
  const callId = await createCall(app, org, t0);
  const origem = colunas.callBackOf ? await createCall(app, org, t0) : null;
  await withSystem(app, (q) =>
    q.exec(
      `update calls set direction = $2, status = 'failed', end_reason = $3, ended_at = $4, from_e164 = '+14155550000', to_e164 = $5, call_back_of = $6, erased_at = $7 where id = $1`,
      [callId, colunas.direction ?? "outbound", colunas.endReason ?? "no_answer", t0, NUMERO, origem, colunas.erased ? t0 : null],
    ),
  );
  return { org, callId };
}

/** O webhook que pediu o relatório e a nota do CRM ligada, como o painel grava. */
async function ligaAvisos(org: string): Promise<void> {
  await putSetting(app, org, "webhooks.allowed", [{ name: "crm", url: "https://crm.example.com/calls", token: encryptSecret("tok-x", secretKey), events: ["call.report"] }]);
  await putSetting(app, org, "whatsapp.connector", { type: "deskcomm", url: "https://crm.example.com", token: encryptSecret("dsk_x", secretKey), crmUrl: "https://crm.example.com" });
  await putSetting(app, org, CRM_CALL_NOTE_SETTING, true);
}

const run = (org: string, callId: string) => reportUnansweredCall.run(task(org, "report_unanswered_call", {}, callId), depsFor(app));
const avisos = async (org: string) =>
  (await tasksOf(app, org))
    .filter((row) => row.kind === "deliver_webhook" || row.kind === "deliver_crm_note")
    .map((row) => row.kind)
    .sort();

describe("report_unanswered_call: a ligação feita que ninguém atendeu (issue 769)", () => {
  it("o relatório e a nota entram na fila uma vez, e rodar de novo não repete", async () => {
    const { org, callId } = await ligacao("aviso não atendida");
    await ligaAvisos(org);
    await run(org, callId);
    await run(org, callId);
    expect(await avisos(org)).toEqual(["deliver_crm_note", "deliver_webhook"]);
  });

  it("desligado de fábrica: sem webhook que peça e sem a nota ligada, nada entra na fila", async () => {
    const { org, callId } = await ligacao("aviso desligado");
    await run(org, callId);
    expect(await avisos(org)).toEqual([]);
  });

  it.each([
    ["a recebida em que quem ligou desistiu antes de atender", { direction: "inbound" as const }],
    ["a feita que terminou por outro motivo", { endReason: "agent_hangup" }],
    ["a religação, que a revisão já grava na original", { callBackOf: true }],
    ["a apagada a pedido do titular", { erased: true }],
  ])("%s não avisa", async (label, colunas) => {
    const { org, callId } = await ligacao(`aviso ${label}`, colunas);
    await ligaAvisos(org);
    await run(org, callId);
    expect(await avisos(org)).toEqual([]);
  });

  it("a ligação de outra organização não é lida: rodar com a fila da B não enfileira nada em nenhuma das duas", async () => {
    const a = await ligacao("aviso org A");
    const b = await ligacao("aviso org B");
    await ligaAvisos(a.org);
    await ligaAvisos(b.org);
    await run(b.org, a.callId);
    expect(await avisos(a.org)).toEqual([]);
    expect(await avisos(b.org)).toEqual([]);
  });
});
