import { describe, expect, it } from "vitest";
import { fakeFetch, fakeLookup, type RecordedRequest } from "../../test/helpers";
import { postUnansweredCallToDeskcomm } from "./deskcomm-unanswered";
import type { WhatsAppConnector } from "./whatsapp";

const TOKEN = "token-do-conector";
const CRM = "https://crm.exemplo.com";
const COM_CRM: WhatsAppConnector = { type: "deskcomm", url: "https://intermediario.exemplo.com/wa", token: TOKEN, crmUrl: CRM };
const LIGACAO = { phoneE164: "+14155550123", callId: "8f0c2a1e-3b4d-4c5e-9f6a-7b8c9d0e1f2a", endedAt: new Date("2026-12-18T14:05:00.000Z") };
const CONTATO = "c3a4b5d6-1e2f-4a3b-8c4d-5e6f7a8b9c33";

const responde = (status: number, data: unknown): Response => new Response(JSON.stringify(data), { status });
const publicou = (): Response => responde(200, { data: { publicado: true, ja_publicado: false, contact_id: CONTATO } });

function crm(responder: (request: RecordedRequest) => Response = publicou) {
  return fakeFetch(responder);
}

const avisa = (connector: WhatsAppConnector | null, net: ReturnType<typeof crm>) => postUnansweredCallToDeskcomm(connector, LIGACAO, { fetch: net.fetch, lookup: fakeLookup() });

describe("a ligação feita que ninguém atendeu, avisada ao CRM (issue 769)", () => {
  it("chama a rota com o número, o callId e a hora do fim, e o token do conector", async () => {
    const net = crm();
    expect(await avisa(COM_CRM, net)).toEqual({ ok: true, status: 200, outcome: "published" });

    const [pedido] = net.requests;
    expect(pedido?.url).toBe(`${CRM}/api/v1/voice/ligacao-feita-nao-atendida`);
    expect(pedido?.method).toBe("POST");
    expect(pedido?.body).toEqual({ phone_e164: LIGACAO.phoneE164, call_id: LIGACAO.callId, ended_at: "2026-12-18T14:05:00.000Z" });
    expect(pedido?.headers.authorization).toBe(`Bearer ${TOKEN}`);
    expect(net.requests).toHaveLength(1);
  });

  it("o mesmo callId avisado de novo: o CRM responde que já publicou, e é sucesso", async () => {
    const net = crm(() => responde(200, { data: { publicado: true, ja_publicado: true, contact_id: CONTATO } }));
    expect(await avisa(COM_CRM, net)).toEqual({ ok: true, status: 200, outcome: "already_published" });
  });

  it.each([
    ["contato_bloqueado", "contact_blocked"],
    ["contato_pessoal", "contact_personal"],
  ] as const)("contato %s: o CRM recebe e não publica, e não há nova tentativa", async (motivo, reason) => {
    const net = crm(() => responde(200, { data: { publicado: false, motivo, contact_id: CONTATO } }));
    expect(await avisa(COM_CRM, net)).toEqual({ ok: true, status: 200, outcome: "not_published", reason });
  });

  it.each<[string, WhatsAppConnector | null]>([
    ["sem conector", null],
    ["conector deskcomm sem o endereço do CRM", { type: "deskcomm", url: "https://intermediario.exemplo.com/wa", token: TOKEN }],
    ["conector webhook", { type: "webhook", url: "https://hooks.exemplo.com/aviso", token: TOKEN }],
    ["número conectado por QR Code", { type: "waha", session: "org" }],
  ])("%s: nada sai, e não há nova tentativa", async (_caso, connector) => {
    const net = crm();
    expect(await avisa(connector, net)).toEqual({ ok: false, reason: "no_crm", retry: false });
    expect(net.requests).toHaveLength(0);
  });

  it("número que o CRM não conhece (404): nada publicado, e não repete", async () => {
    const net = crm(() => responde(404, { error: { code: "not_found" } }));
    expect(await avisa(COM_CRM, net)).toEqual({ ok: false, reason: "no_contact", status: 404, retry: false });
  });

  it("o teto de escrita do token (429): repete", async () => {
    const net = crm(() => responde(429, { error: { code: "rate_limited" } }));
    expect(await avisa(COM_CRM, net)).toEqual({ ok: false, reason: "rate_limited", status: 429, retry: true });
  });

  it.each([400, 401, 403, 422])("recusa %i: não repete, porque dá o mesmo", async (status) => {
    const net = crm(() => responde(status, { error: { code: "x" } }));
    expect(await avisa(COM_CRM, net)).toEqual({ ok: false, reason: "http", status, retry: false });
  });

  it.each([500, 502, 503, 504])("falha %i: repete, porque o callId não deixa publicar duas vezes", async (status) => {
    const net = crm(() => new Response("<html>Bad Gateway</html>", { status }));
    expect(await avisa(COM_CRM, net)).toEqual({ ok: false, reason: "http", status, retry: true });
  });

  it("2xx fora da forma: o contrato mudou, e não repete", async () => {
    const net = crm(() => responde(200, { data: { ok: true } }));
    expect(await avisa(COM_CRM, net)).toEqual({ ok: false, reason: "http", status: 502, retry: false });
  });

  it("a conexão cai: repete", async () => {
    const corta: typeof fetch = async () => {
      throw new TypeError("fetch failed", { cause: Object.assign(new Error("other side closed"), { code: "UND_ERR_SOCKET" }) });
    };
    expect(await postUnansweredCallToDeskcomm(COM_CRM, LIGACAO, { fetch: corta, lookup: fakeLookup() })).toEqual({ ok: false, reason: "unreachable", retry: true });
  });

  it("o CRM não responde no prazo: repete", async () => {
    const semResposta: typeof fetch = (_input, init) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(init.signal?.reason));
      });
    expect(await postUnansweredCallToDeskcomm(COM_CRM, LIGACAO, { fetch: semResposta, lookup: fakeLookup(), timeoutMs: 20 })).toEqual({ ok: false, reason: "timeout", retry: true });
  });

  it("a guarda recusa o endereço interno: nada sai, e repete", async () => {
    const net = crm();
    expect(await postUnansweredCallToDeskcomm(COM_CRM, LIGACAO, { fetch: net.fetch, lookup: async () => ["10.0.0.5"] })).toEqual({ ok: false, reason: "unreachable", retry: true });
    expect(net.requests).toHaveLength(0);
  });
});
