import { describe, expect, it } from "vitest";
import { ENDPOINT_ACL_NAME, refusedCallOf } from "./inbound-refused";

const TRUNK = "0b0e8f4c-5d1a-4c2e-9f3b-7a6d5c4b3a21";

const event = (fields: Record<string, string>): Map<string, string> =>
  new Map(
    Object.entries({
      Event: "FailedACL",
      Privilege: "security,all",
      Severity: "Error",
      Service: "PJSIP",
      EventVersion: "1",
      AccountID: `trunk-${TRUNK}`,
      SessionID: "a84b4c76e66710@sonda",
      LocalAddress: "IPV4/UDP/172.18.0.5/5060",
      RemoteAddress: "IPV4/UDP/203.0.113.9/5062",
      ACLName: ENDPOINT_ACL_NAME,
      ...fields,
    }),
  );

describe("refusedCallOf (T2)", () => {
  it("IPv4: a linha do endpoint, o endereço de origem sem a porta e o Call-ID", () => {
    expect(refusedCallOf(event({}))).toEqual({ trunkId: TRUNK, address: "203.0.113.9", sessionId: "a84b4c76e66710@sonda" });
  });

  it("IPv6, com ou sem colchetes, na forma canônica; o IPv4 dentro do IPv6 vira IPv4", () => {
    expect(refusedCallOf(event({ RemoteAddress: "IPV6/UDP/2001:DB8:0:0::1/5060" }))?.address).toBe("2001:db8::1");
    expect(refusedCallOf(event({ RemoteAddress: "IPV6/UDP/[2001:db8::1]/5060" }))?.address).toBe("2001:db8::1");
    expect(refusedCallOf(event({ RemoteAddress: "IPV6/UDP/::ffff:203.0.113.9/5060" }))?.address).toBe("203.0.113.9");
  });

  it("<unknown>, endpoint que não é de linha, nome parecido e linha em maiúsculas são ignorados", () => {
    for (const account of ["<unknown>", "", "deskvoice", "trunk-", "trunk-123", `trunk-${TRUNK}-auth`, `xtrunk-${TRUNK}`, `trunk-${TRUNK.toUpperCase()}`, `trunk-${TRUNK} `]) {
      expect(refusedCallOf(event({ AccountID: account })), account).toBeNull();
    }
    const missing = event({});
    missing.delete("AccountID");
    expect(refusedCallOf(missing)).toBeNull();
  });

  it("ACLName de outro tipo e outro evento são ignorados", () => {
    for (const aclName of ["not_match_endpoint_contact_acl", "acl", "", "NOT_MATCH_ENDPOINT_ACL"]) {
      expect(refusedCallOf(event({ ACLName: aclName })), aclName).toBeNull();
    }
    for (const name of ["InvalidAccountID", "ChallengeResponseFailed", "failedacl", "SuccessfulAuth"]) {
      expect(refusedCallOf(event({ Event: name })), name).toBeNull();
    }
  });

  it("endereço que não se lê, e evento sem Call-ID, são ignorados", () => {
    for (const remote of ["", "203.0.113.9", "IPV4/UDP/203.0.113.9", "IPV4/UDP/sip.operadora.example/5060", "IPV4/UDP/203.0.113.0/24/5060", "IPV4/UDP/999.1.1.1/5060", "IPV4/UDP//5060", "lixo"]) {
      expect(refusedCallOf(event({ RemoteAddress: remote })), remote).toBeNull();
    }
    expect(refusedCallOf(event({ SessionID: "" }))).toBeNull();
  });
});
