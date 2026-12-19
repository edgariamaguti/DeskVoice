import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { CRM_CONSENT_VERSION_MAX, CRM_IDEMPOTENCY_KEY_MAX, crmConsentGranted, crmConsentVersion, crmIdempotencyKey, verifyCrmSignature } from "./crm-call-request";

const NOW = new Date("2026-12-18T15:00:00.000Z");
const STAMP = Math.floor(NOW.getTime() / 1000);
const SECRET = "segredo-do-crm-com-16+";
const BODY = '{"event":"lead.created","delivery_id":"d-1"}';
const sign = (stamp: number, delivery: string, body: string, secret = SECRET): string => `t=${stamp},v1=${createHmac("sha256", secret).update(`${stamp}.${delivery}.${body}`).digest("hex")}`;

describe("crmConsentGranted", () => {
  it.each([true, 1, "true", "TRUE", " yes ", "sim", "on", "checked", "1", "x"])("%s autoriza", (value) => {
    expect(crmConsentGranted(value)).toBe(true);
  });

  it.each([false, 0, 2, "", " ", "false", "no", "não", "off", "maybe", null, undefined, {}, ["true"]])("%s não autoriza", (value) => {
    expect(crmConsentGranted(value)).toBe(false);
  });
});

describe("crmConsentVersion", () => {
  it.each([
    ["v3", "v3"],
    [" 2026-12-01 ", "2026-12-01"],
    [4, "4"],
    ["x".repeat(CRM_CONSENT_VERSION_MAX), "x".repeat(CRM_CONSENT_VERSION_MAX)],
  ])("%s vale como versão", (value, expected) => {
    expect(crmConsentVersion(value)).toBe(expected);
  });

  it.each([undefined, null, "", "   ", true, {}, ["v1"], Number.NaN, "x".repeat(CRM_CONSENT_VERSION_MAX + 1)])("%s não é versão", (value) => {
    expect(crmConsentVersion(value)).toBeNull();
  });
});

describe("crmIdempotencyKey", () => {
  it("aceita a chave visível, sem os espaços das pontas", () => {
    expect(crmIdempotencyKey(" lead-42:pedido-1 ")).toBe("lead-42:pedido-1");
    expect(crmIdempotencyKey("k".repeat(CRM_IDEMPOTENCY_KEY_MAX))).toBe("k".repeat(CRM_IDEMPOTENCY_KEY_MAX));
  });

  it.each([null, "", "   ", "com espaço", "acentuação", "k".repeat(CRM_IDEMPOTENCY_KEY_MAX + 1)])("%s não é chave", (value) => {
    expect(crmIdempotencyKey(value)).toBeNull();
  });
});

describe("verifyCrmSignature", () => {
  it("assinatura do CRM, no carimbo de agora: ok", () => {
    expect(verifyCrmSignature(SECRET, sign(STAMP, "d-1", BODY), "d-1", BODY, NOW)).toBe("ok");
  });

  it("corpo mexido, outra entrega ou outro segredo: mismatch", () => {
    expect(verifyCrmSignature(SECRET, sign(STAMP, "d-1", BODY), "d-1", `${BODY} `, NOW)).toBe("mismatch");
    expect(verifyCrmSignature(SECRET, sign(STAMP, "d-1", BODY), "d-2", BODY, NOW)).toBe("mismatch");
    expect(verifyCrmSignature(SECRET, sign(STAMP, "d-1", BODY, "outro-segredo-qualquer"), "d-1", BODY, NOW)).toBe("mismatch");
  });

  it("carimbo a mais de 5 minutos do relógio: stale", () => {
    expect(verifyCrmSignature(SECRET, sign(STAMP - 301, "d-1", BODY), "d-1", BODY, NOW)).toBe("stale");
    expect(verifyCrmSignature(SECRET, sign(STAMP + 301, "d-1", BODY), "d-1", BODY, NOW)).toBe("stale");
    expect(verifyCrmSignature(SECRET, sign(STAMP - 299, "d-1", BODY), "d-1", BODY, NOW)).toBe("ok");
  });

  it("sem cabeçalho, sem entrega ou fora da forma: missing", () => {
    expect(verifyCrmSignature(SECRET, null, "d-1", BODY, NOW)).toBe("missing");
    expect(verifyCrmSignature(SECRET, sign(STAMP, "d-1", BODY), null, BODY, NOW)).toBe("missing");
    expect(verifyCrmSignature(SECRET, "v1=abc", "d-1", BODY, NOW)).toBe("missing");
    expect(verifyCrmSignature(SECRET, `t=${STAMP},v1=zz`, "d-1", BODY, NOW)).toBe("missing");
  });
});
