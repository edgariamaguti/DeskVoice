import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { SIGNATURE_TOLERANCE_SECONDS, generateIntegrationSecret, verifyDeliverySignature } from "./integration-keys";

/**
 * A conferência da assinatura do `call_webhook` do DeskcommCRM (registro 0023, fatia 2). O formato
 * vem de `lib/automation/actions/call-webhook.ts` do CRM: `t=<segundos>,v1=<hex>`, com o HMAC-SHA256
 * de `"<t>.<delivery>.<corpo>"`.
 */

const SECRET = "dvik_segredo-de-teste-inventado";
const DELIVERY = "6f1c2b9e-0d3a-5c4e-9b7a-1f2e3d4c5b6a";
const BODY = '{"event":"lead.created","delivery_id":"6f1c2b9e-0d3a-5c4e-9b7a-1f2e3d4c5b6a","data":{"contact":{"phone_number":"+14155550100"}}}';
const NOW = new Date("2026-11-30T13:00:00Z");
const NOW_SECONDS = Math.floor(NOW.getTime() / 1000);

/** Assina como o CRM assina. */
function sign(secret: string, stamp: number, delivery: string, body: string): string {
  return `t=${stamp},v1=${createHmac("sha256", secret).update(`${stamp}.${delivery}.${body}`).digest("hex")}`;
}

const valid = { secret: SECRET, signature: sign(SECRET, NOW_SECONDS, DELIVERY, BODY), delivery: DELIVERY, body: BODY, now: NOW };

describe("verifyDeliverySignature", () => {
  it("aceita o envio assinado como o CRM assina", () => {
    expect(verifyDeliverySignature(valid)).toEqual({ ok: true });
  });

  it("aceita o carimbo no limite da tolerância, para os dois lados", () => {
    for (const stamp of [NOW_SECONDS - SIGNATURE_TOLERANCE_SECONDS, NOW_SECONDS + SIGNATURE_TOLERANCE_SECONDS]) {
      expect(verifyDeliverySignature({ ...valid, signature: sign(SECRET, stamp, DELIVERY, BODY) })).toEqual({ ok: true });
    }
  });

  it("recusa sem assinatura: o CRM manda sem quando não decifra o segredo dele", () => {
    expect(verifyDeliverySignature({ ...valid, signature: null })).toEqual({ ok: false, reason: "missing_signature" });
    expect(verifyDeliverySignature({ ...valid, signature: "" })).toEqual({ ok: false, reason: "missing_signature" });
  });

  it("recusa a assinatura fora do formato, inclusive a legada, só do corpo", () => {
    const legacy = createHmac("sha256", SECRET).update(BODY).digest("hex");
    for (const signature of [legacy, `t=${NOW_SECONDS}`, `v1=${"a".repeat(64)}`, `t=abc,v1=${"a".repeat(64)}`, `t=${NOW_SECONDS},v1=${"a".repeat(63)}`]) {
      expect(verifyDeliverySignature({ ...valid, signature })).toEqual({ ok: false, reason: "malformed_signature" });
    }
  });

  it("recusa sem o id da entrega", () => {
    expect(verifyDeliverySignature({ ...valid, delivery: null })).toEqual({ ok: false, reason: "missing_delivery" });
    expect(verifyDeliverySignature({ ...valid, delivery: "  " })).toEqual({ ok: false, reason: "missing_delivery" });
  });

  it("recusa o carimbo fora da tolerância, mesmo com o HMAC certo", () => {
    for (const stamp of [NOW_SECONDS - SIGNATURE_TOLERANCE_SECONDS - 1, NOW_SECONDS + SIGNATURE_TOLERANCE_SECONDS + 1]) {
      expect(verifyDeliverySignature({ ...valid, signature: sign(SECRET, stamp, DELIVERY, BODY) })).toEqual({ ok: false, reason: "stale_timestamp" });
    }
  });

  it("recusa outro segredo, outro corpo, outra entrega ou outro carimbo", () => {
    expect(verifyDeliverySignature({ ...valid, secret: "dvik_outro" })).toEqual({ ok: false, reason: "bad_signature" });
    expect(verifyDeliverySignature({ ...valid, body: `${BODY} ` })).toEqual({ ok: false, reason: "bad_signature" });
    expect(verifyDeliverySignature({ ...valid, delivery: "outra-entrega" })).toEqual({ ok: false, reason: "bad_signature" });
    const otherStamp = sign(SECRET, NOW_SECONDS - 1, DELIVERY, BODY).replace(/^t=\d+/, `t=${NOW_SECONDS}`);
    expect(verifyDeliverySignature({ ...valid, signature: otherStamp })).toEqual({ ok: false, reason: "bad_signature" });
  });
});

describe("generateIntegrationSecret", () => {
  it("nasce com prefixo, 32 bytes e nunca se repete", () => {
    const a = generateIntegrationSecret();
    expect(a).toMatch(/^dvik_[A-Za-z0-9_-]{43}$/);
    expect(generateIntegrationSecret()).not.toBe(a);
  });
});
