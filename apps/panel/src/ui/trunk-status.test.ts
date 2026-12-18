import { describe, expect, it } from "vitest";
import { allowedView, refusedView, seenView, trunkFailure } from "./trunk-status";

describe("trunkFailure", () => {
  const leftOut = "This line was left out of the telephony configuration: a line recognized by IP accepts an address block of at most /16 (IPv4) or /32 (IPv6).";

  it("shows the reason of a line left out of the configuration, and of a line that asks for attention", () => {
    expect(trunkFailure({ status: "fail", lastError: leftOut })).toBe(leftOut);
    expect(trunkFailure({ status: "warn", lastError: "Try again in a minute." })).toBe("Try again in a minute.");
  });

  it("shows nothing for a working line, a line not tested yet, a new line or a failure without a reason", () => {
    expect(trunkFailure({ status: "ok", lastError: leftOut })).toBeNull();
    expect(trunkFailure({ status: "unverified", lastError: leftOut })).toBeNull();
    expect(trunkFailure(null)).toBeNull();
    expect(trunkFailure({ status: "fail", lastError: null })).toBeNull();
    expect(trunkFailure({ status: "fail", lastError: "" })).toBeNull();
  });
});

describe("allowedView", () => {
  const REFUSES_ALL = "The exchange refuses this line's calls until the name sip.operadora.example resolves. Add the provider's addresses to Extra addresses.";
  const ONLY_EXTRAS = "Until the name sip.operadora.example resolves, the exchange accepts this line's calls only from Extra addresses.";
  const line = (inboundAllowed: string[], inboundWarning: string | null = null) => ({ inboundAllowed, inboundWarning });

  it("with addresses: accepts only from the list and refuses the others", () => {
    expect(allowedView(line(["203.0.113.7"]))).toEqual({ value: "list", others: true, warning: null });
  });

  it("an empty list always means the server refuses every call for the line (not applied, left out, provider down)", () => {
    expect(allowedView(line([]))).toEqual({ value: "allowedNone", others: false, warning: null });
  });

  it("contract 8: a name that never resolved and no extras: no address, and the warning says the server refuses all until the name resolves", () => {
    expect(allowedView(line([], REFUSES_ALL))).toEqual({ value: "allowedNone", others: false, warning: "nameRefusesAll" });
  });

  it("contract 8: a name that never resolved with extras: the list is only the extras, and the warning says so", () => {
    expect(allowedView(line(["198.51.100.1"], ONLY_EXTRAS))).toEqual({ value: "list", others: true, warning: "nameOnlyExtras" });
  });

  it("the warning only goes with the list it describes", () => {
    expect(allowedView(line(["198.51.100.1"], REFUSES_ALL)).warning).toBeNull();
    expect(allowedView(line([], ONLY_EXTRAS)).warning).toBeNull();
    expect(allowedView(line([], "The provider name could not be resolved (sip.operadora.example: ESERVFAIL).")).warning).toBeNull();
  });

  it("the warning comes from its own field, whatever the line's health says (provider down, just reloaded, answering)", () => {
    for (const health of [
      { status: "fail", lastError: "The provider does not answer." },
      { status: "warn", lastError: "The line is loaded, but the provider has not been checked yet. Try again in a minute." },
      { status: "ok", lastError: null },
    ]) {
      const refusesAll = { ...health, ...line([], REFUSES_ALL) };
      const onlyExtras = { ...health, ...line(["198.51.100.1"], ONLY_EXTRAS) };
      expect(allowedView(refusesAll).warning).toBe("nameRefusesAll");
      expect(allowedView(onlyExtras).warning).toBe("nameOnlyExtras");
    }
    // O texto do aviso só na saúde (como antes da coluna) não é o aviso.
    const onlyInHealth = { status: "warn", lastError: REFUSES_ALL, ...line([]) };
    expect(allowedView(onlyInHealth).warning).toBeNull();
  });

  it("the screen recognizes the same beginning the voice process writes", async () => {
    const voice = await import("../../../voice/src/trunks");
    expect(REFUSES_ALL.startsWith(voice.EMPTY_ALLOWED)).toBe(true);
    expect(ONLY_EXTRAS.startsWith(voice.ONLY_EXTRAS)).toBe(true);
  });
});

describe("seenView (T6)", () => {
  const NOW = new Date("2026-11-30T12:00:00.000Z");
  const yesterday = "2026-11-29T12:00:00.000Z";
  const line = (inboundAllowed: string[], inboundSeen: Record<string, { at: string; calls: number }>) => seenView({ authMode: "register", inboundAllowed, inboundSeen }, NOW);

  it("every call came from the list", () => {
    expect(line(["203.0.113.9"], { "203.0.113.9": { at: yesterday, calls: 41 } })).toEqual({ rows: [{ address: "203.0.113.9", calls: 41, at: yesterday, inList: true }] });
  });

  it("some call came from outside the list: marked, from the most recent, nothing is added", () => {
    const view = line(["203.0.113.9"], { "203.0.113.9": { at: yesterday, calls: 41 }, "198.51.100.7": { at: "2026-11-30T10:00:00.000Z", calls: 2 } });
    expect(view?.rows.map((row) => [row.address, row.inList])).toEqual([
      ["198.51.100.7", false],
      ["203.0.113.9", true],
    ]);
    expect(Object.keys(view ?? {})).toEqual(["rows"]);
  });

  it("no call in the last 30 days, or an empty list", () => {
    expect(line(["203.0.113.9"], {})).toEqual({ rows: [] });
    expect(line(["203.0.113.9"], { "203.0.113.9": { at: "2026-10-30T11:59:59.000Z", calls: 9 } })).toEqual({ rows: [] });
    expect(line([], { "203.0.113.9": { at: yesterday, calls: 3 } })).toEqual({ rows: [{ address: "203.0.113.9", calls: 3, at: yesterday, inList: false }] });
  });

  it("an address inside a /24 and an IPv6 inside a /48 are on the list; one off by one is not", () => {
    const allowed = ["203.0.113.0/24", "2001:db8::/48"];
    const inList = (seen: Record<string, { at: string; calls: number }>, list = allowed) => Object.fromEntries((line(list, seen)?.rows ?? []).map((row) => [row.address, row.inList]));
    expect(inList({ "203.0.113.200": { at: yesterday, calls: 1 }, "2001:db8:0:9::1": { at: yesterday, calls: 1 } })).toEqual({ "203.0.113.200": true, "2001:db8:0:9::1": true });
    expect(inList({ "203.0.114.0": { at: yesterday, calls: 1 }, "2001:db8:1::": { at: yesterday, calls: 1 } })).toEqual({ "203.0.114.0": false, "2001:db8:1::": false });
    expect(inList({ "203.0.113.10": { at: yesterday, calls: 1 } }, ["203.0.113.9"])).toEqual({ "203.0.113.10": false });
  });

  it("a line recognized by IP has no block", () => {
    expect(seenView({ authMode: "ip", inboundAllowed: ["203.0.113.9"], inboundSeen: { "203.0.113.9": { at: yesterday, calls: 1 } } }, NOW)).toBeNull();
  });
});

describe("refusedView (T1)", () => {
  const NOW = new Date("2026-11-30T12:00:00.000Z");
  const yesterday = "2026-11-29T12:00:00.000Z";
  const refused = { "198.51.100.7": { at: "2026-11-30T10:00:00.000Z", calls: 2 }, "203.0.113.9": { at: yesterday, calls: 1 }, "192.0.2.50": { at: "2026-10-30T11:59:59.000Z", calls: 5 } };
  const line = (authMode: "register" | "ip", inboundAllowed: string[]) => refusedView({ authMode, inboundAllowed, inboundRefused: refused }, NOW);

  it("the line by IP shows no refused calls", () => {
    expect(line("ip", [])).toBeNull();
  });

  it("from the most recent, each marked outside the list or already on it, and older than 30 days left out", () => {
    expect(line("register", ["203.0.113.0/24"])).toEqual({
      rows: [
        { address: "198.51.100.7", calls: 2, at: "2026-11-30T10:00:00.000Z", inList: false },
        { address: "203.0.113.9", calls: 1, at: yesterday, inList: true },
      ],
    });
  });

  it("reads the refused calls, not the received ones", () => {
    expect(refusedView({ authMode: "register", inboundAllowed: [], inboundRefused: {}, inboundSeen: refused } as Parameters<typeof refusedView>[0], NOW)).toEqual({ rows: [] });
  });
});
