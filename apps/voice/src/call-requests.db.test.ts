// O pedido de ligação do DeskcommCRM, do lado do processo de voz (registro 0023, fatia 3b). A rota
// pública grava o pedido `due`, e aqui ele vira chamada, só por `startOutboundCall`.
import { randomBytes, randomUUID } from "node:crypto";
import {
  CALL_REQUEST_EXPIRE_AFTER_MINUTES,
  CALL_REQUEST_INSTRUCTION,
  callRequestFailedTitle,
  issueIntegrationKey,
  receiveCallRequest,
  recordEvent,
  setCallRequestSettings,
  withOrg,
  withSystem,
} from "@deskvoice/core";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { openTestDbs } from "../../../packages/core/test/helpers";
import { reviewCall } from "../../routines/src/routines/review_call";
import { AsteriskCalls } from "./asterisk-transport";
import { placeCallRequest, startCallRequests, type CallRequests } from "./call-requests";
import { startCallSession } from "./call-session";
import type { OutboundDeps } from "./outbound";
import {
  callOf,
  createAgent,
  createOrganization,
  createPhoneNumber,
  createTrunk,
  fakeAri,
  fakeClock,
  kindsOf,
  manualEngine,
  manualTransport,
  sessionHarness,
  type AgentOptions,
  type SessionHarness,
} from "./testing/db";
import { waitFor } from "./testing/helpers";

const { app, owner } = openTestDbs();
let running: CallRequests | undefined;
let harness: SessionHarness | undefined;
afterEach(async () => {
  await running?.close();
  running = undefined;
  await harness?.approvals.close();
  harness = undefined;
});
afterAll(async () => {
  await app.close();
  await owner.close();
});

const LEAD = "+14155550100";
const LINE = "+14155550199";
const MINUTE = 60_000;
const FIELD = "custom_disclaimer_tcpa";
const KEY = randomBytes(32);

/**
 * Uma organização com a política de saída ligada (janela do dia inteiro), um agente com número e linha,
 * e a integração com a chave, o agente e a regra do consentimento.
 */
async function scene(label: string, agent: AgentOptions = {}) {
  const organizationId = await createOrganization(app, label);
  const agentId = await createAgent(app, organizationId, agent);
  const trunkId = await createTrunk(app, organizationId, { callerId: LINE });
  await createPhoneNumber(app, organizationId, trunkId, LINE, agentId);
  await withSystem(app, (q) => q.exec("insert into outbound_policy (organization_id, enabled, window_start, window_end, timezone) values ($1, true, '00:00', '23:59', 'UTC')", [organizationId]));
  const ari = fakeAri();
  const clock = fakeClock();
  const calls = new AsteriskCalls({ ari, db: app, clock, log: () => undefined });
  const deps: OutboundDeps = { db: app, ari, clock, calls, log: () => undefined };
  const keyId = await withOrg(app, organizationId, async (q) => {
    const key = await issueIntegrationKey(q, { kind: "deskcomm_call_requests", secretKey: KEY, now: clock.now(), actorUserId: null });
    await setCallRequestSettings(q, { agentId, consentField: FIELD, consentValue: "true", consentText: "I agree to be called and texted about my estimate." }, clock.now(), null);
    return key.id;
  });
  /** Um pedido aceito, como a rota grava. */
  async function request(phone = LEAD): Promise<string> {
    const result = await withOrg(app, organizationId, (q) =>
      receiveCallRequest(q, {
        integrationKeyId: keyId,
        now: clock.now(),
        delivery: { deliveryId: randomUUID(), occurredAt: clock.now(), phone, leadId: "lead-1", contactId: "contact-1", customFields: { [FIELD]: "true" } },
      }),
    );
    expect(result.status).toBe("accepted");
    return result.id;
  }
  const policy = (set: string) => withSystem(app, (q) => q.exec(`update outbound_policy set ${set} where organization_id = $1`, [organizationId]));
  const review = (callId: string) => withOrg(app, organizationId, (q) => reviewCall(q, callId, clock.now()));
  const row = (id: string) =>
    withSystem(app, (q) => q.one<{ status: string; refusal_code: string | null; result_call_id: string | null }>("select status, refusal_code, result_call_id from call_requests where id = $1", [id]));
  const place = (id: string) => placeCallRequest(deps, organizationId, id);
  const followUps = () => withSystem(app, (q) => q.many<{ call_id: string | null; title: string }>("select call_id, title from follow_ups where organization_id = $1 order by created_at", [organizationId]));
  const outboundCalls = () =>
    withSystem(app, (q) =>
      q.many<{ id: string; status: string; end_reason: string | null; call_request_id: string | null; to_e164: string | null }>(
        "select id, status, end_reason, call_request_id, to_e164 from calls where organization_id = $1 and direction = 'outbound' order by started_at, id",
        [organizationId],
      ),
    );
  const requestEvent = async (callId: string) =>
    (await withSystem(app, (q) => q.one<{ payload: Record<string, unknown> }>("select payload from call_events where call_id = $1 and kind = 'call_request'", [callId])))?.payload;
  return { organizationId, agentId, trunkId, keyId, ari, clock, calls, deps, request, policy, review, row, place, followUps, outboundCalls, requestEvent };
}

describe("a discagem do pedido", { timeout: 120_000 }, () => {
  it("o caminho inteiro: disca por startOutboundCall com call_request_id, grava o que autorizou, e a não atendida abre a pendência", async () => {
    const s = await scene("cr path");
    const id = await s.request();
    await s.place(id);

    const [placed] = await s.outboundCalls();
    expect(placed).toMatchObject({ status: "ringing", call_request_id: id, to_e164: LEAD });
    expect(s.ari.originated).toEqual([expect.objectContaining({ channelId: placed?.id })]);
    expect(await s.row(id)).toEqual({ status: "placed", refusal_code: null, result_call_id: placed?.id });
    expect(await s.requestEvent(placed?.id ?? "")).toMatchObject({ callRequestId: id, consentField: FIELD, consentValue: "true", consentTextVersion: 1 });
    // Nada do CRM vai para a linha do tempo da chamada.
    expect(JSON.stringify(await s.requestEvent(placed?.id ?? ""))).not.toMatch(/lead-1|contact-1/);

    await s.calls.channelDestroyed(placed?.id ?? "", "NOANSWER");
    expect(await callOf(app, placed?.id ?? "")).toMatchObject({ status: "failed", end_reason: "no_answer" });
    expect(await s.review(placed?.id ?? "")).toBe("call_request_result");
    expect(await s.followUps()).toEqual([{ call_id: placed?.id, title: callRequestFailedTitle(LEAD, "not_answered") }]);
    // Uma tentativa por pedido: nada mais sai.
    expect(await s.review(placed?.id ?? "")).toBe("already_reviewed");
    expect(s.ari.originated).toHaveLength(1);
  });

  it("atendida é o fim: nenhuma pendência", async () => {
    const s = await scene("cr answered");
    const id = await s.request();
    await s.place(id);
    const [placed] = await s.outboundCalls();
    await withOrg(app, s.organizationId, (q) => recordEvent(q, placed?.id ?? "", "call_answered", { engine: "simulated" }, s.clock.now()));
    await s.calls.channelDestroyed(placed?.id ?? "", "NORMAL_CLEARING");
    expect(await s.review(placed?.id ?? "")).toBe("call_request_result");
    expect(await s.followUps()).toEqual([]);
  });

  // A política é conferida na hora de discar.
  const refusals: Array<[string, string, (s: Awaited<ReturnType<typeof scene>>) => Promise<unknown>]> = [
    ["a política desligada", "outbound_disabled", (s) => s.policy("enabled = false")],
    ["fora da janela", "outside_window", (s) => s.policy("window_start = '00:00', window_end = '00:01', timezone = 'Pacific/Kiritimati'")],
  ];
  for (const [label, code, setup] of refusals) {
    it(`${label}: recusa com ${code}, grava o que autorizou e abre a pendência na hora, sem empurrar para depois`, async () => {
      const s = await scene(`cr ${code}`);
      const id = await s.request();
      await setup(s);
      await s.place(id);
      const [refused] = await s.outboundCalls();
      expect(refused).toMatchObject({ status: "refused", end_reason: code, call_request_id: id });
      expect(await s.row(id)).toEqual({ status: "refused", refusal_code: code, result_call_id: refused?.id });
      expect(await s.requestEvent(refused?.id ?? "")).toMatchObject({ callRequestId: id });
      expect(await s.followUps()).toEqual([{ call_id: refused?.id, title: callRequestFailedTitle(LEAD, code as "outside_window") }]);
      expect(s.ari.originated).toEqual([]);
    });
  }

  it("lista de não ligar: recusa e não abre pendência", async () => {
    const s = await scene("cr dnc");
    const id = await s.request();
    await withSystem(app, (q) => q.exec("insert into do_not_call (organization_id, e164) values ($1, $2)", [s.organizationId, LEAD]));
    await s.place(id);
    expect(await s.row(id)).toMatchObject({ status: "refused", refusal_code: "do_not_call" });
    expect(await s.followUps()).toEqual([]);
    expect(s.ari.originated).toEqual([]);
  });

  it("o pedido due há mais de 15 minutos expira sem discar", async () => {
    const s = await scene("cr expired");
    const id = await s.request();
    s.clock.advance(CALL_REQUEST_EXPIRE_AFTER_MINUTES * MINUTE + 1000);
    await s.place(id);
    expect(await s.row(id)).toMatchObject({ status: "expired" });
    expect(await s.outboundCalls()).toEqual([]);
    expect(s.ari.originated).toEqual([]);
  });

  it("o agente apagado depois do pedido recusa sem criar chamada", async () => {
    const s = await scene("cr agent gone");
    const id = await s.request();
    await withSystem(app, (q) => q.exec("update call_requests set agent_id = null where id = $1", [id]));
    await s.place(id);
    expect(await s.row(id)).toMatchObject({ status: "refused", refusal_code: "agent_not_found", result_call_id: null });
    expect(await s.outboundCalls()).toEqual([]);
  });

  it("não disca duas vezes: com a chamada do pedido já criada, só a liga ao pedido", async () => {
    const s = await scene("cr idempotent");
    const id = await s.request();
    await withSystem(app, (q) =>
      q.exec("insert into calls (organization_id, agent_id, direction, channel, trunk_id, from_e164, to_e164, status, started_at, call_request_id) values ($1, $2, 'outbound', 'phone', $3, $4, $5, 'ringing', $6, $7)", [
        s.organizationId,
        s.agentId,
        s.trunkId,
        LINE,
        LEAD,
        s.clock.now(),
        id,
      ]),
    );
    await s.place(id);
    expect(s.ari.originated).toEqual([]);
    expect((await s.row(id))?.status).toBe("placed");
  });

  it("o aviso do canal acorda o processo de voz, e a varredura ao subir pega o que ficou parado", async () => {
    const s = await scene("cr listen");
    running = await startCallRequests(s.deps);
    const id = await s.request();
    await waitFor(async () => s.ari.originated.length === 1, "the call request to be placed");
    await waitFor(async () => (await s.row(id))?.status === "placed", "the row to be placed");
    await running.close();
    running = undefined;

    const stopped = await scene("cr sweep");
    const parked = await stopped.request();
    expect(stopped.ari.originated).toEqual([]);
    running = await startCallRequests(stopped.deps);
    await waitFor(async () => stopped.ari.originated.length === 1, "the swept call request to be placed");
    expect((await stopped.row(parked))?.status).toBe("placed");
  });
});

describe("a sessão do pedido", { timeout: 120_000 }, () => {
  it("soma a linha fixa às instruções, na língua do agente, só na ligação que nasceu de um pedido", async () => {
    for (const [language, line, instructions] of [
      [undefined, CALL_REQUEST_INSTRUCTION["pt-BR"], "Você é a recepção."],
      ["en-US", CALL_REQUEST_INSTRUCTION.en, "You are the front desk."],
    ] as const) {
      const s = await scene(`cr line ${language ?? "pt"}`, { engine: "manual", instructions, ...(language && { language }) });
      const id = await s.request();
      const manual = manualEngine({ keyless: true, centsPerMinute: 100 });
      harness = await sessionHarness(app, [manual.engine]);
      const call = await withSystem(app, (q) =>
        q.one<{ id: string }>(
          "insert into calls (organization_id, agent_id, direction, channel, from_e164, to_e164, status, started_at, call_request_id) values ($1, $2, 'outbound', 'phone', $3, $4, 'ringing', $5, $6) returning id",
          [s.organizationId, s.agentId, LINE, LEAD, harness?.clock.now(), id],
        ),
      );
      const transport = manualTransport();
      const started = startCallSession(harness.deps, { organizationId: s.organizationId, callId: call?.id ?? "", agentId: s.agentId, transport });
      await waitFor(async () => manual.configs.length === 1, "the engine to connect");
      expect(manual.configs[0]?.instructions).toBe(`${instructions}\n\n${line}`);
      transport.callerHangup();
      await started.done;
      expect(await kindsOf(app, call?.id ?? "")).toContain("call_ended");
      await harness.approvals.close();
      harness = undefined;
    }
  });
});
