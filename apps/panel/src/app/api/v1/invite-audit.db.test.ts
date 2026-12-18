import { randomUUID } from "node:crypto";
import { INSTALLATION_EVENT_KINDS, withSystem } from "@deskvoice/core";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { NOW, PASSWORD, call, createOrganization, createUser, startPanel } from "../../../../test/kit";
import enInstallation from "../../../i18n/en/installation";
import esInstallation from "../../../i18n/es/installation";
import ptBRInstallation from "../../../i18n/pt-BR/installation";
import { loginLimiter } from "../../../server/rate-limit";
import { POST as acceptInvite } from "./invites/[token]/accept/route";
import { POST as createInvite } from "./team/invites/route";

// A auditoria do aceite de convite vista pela rota: a resposta do aceite é a mesma de antes, e o
// evento fica gravado por baixo.
const panel = startPanel();
beforeEach(() => {
  loginLimiter.clear();
  panel.clock.at = NOW;
});
afterAll(() => panel.close());

const inviteBy = async (cookie: string, email: string): Promise<{ token: string; id: string }> => {
  const created = await call(createInvite, { method: "POST", cookie, body: { email, name: "Convidada", role: "operator" } });
  expect(created.status).toBe(200);
  const data = created.data as { id: string; link: string };
  return { token: data.link.split("/invite/")[1] ?? "", id: data.id };
};
const accept = (token: string, password: string) =>
  call(acceptInvite, { method: "POST", params: { token }, body: { name: "Nome no vínculo", password }, headers: { "x-forwarded-for": "203.0.113.70" } });
const eventsOf = (inviteId: string) =>
  withSystem(panel.app, (q) =>
    q.many<{ kind: string; organization_id: string; payload: Record<string, unknown> }>(
      "select kind, organization_id, payload from installation_events where payload->>'invite_id' = $1 order by id",
      [inviteId],
    ),
  );

describe("POST /invites/[token]/accept keeps its answer and the audit records underneath (T9)", () => {
  it("a new account: 200 with the same body and a session, and account_created_by_invite", async () => {
    const org = await createOrganization(panel.app, "invite audit route new");
    const owner = await createUser(panel.app, org, "owner");
    const email = `nova-${randomUUID()}@example.test`;
    const { token, id } = await inviteBy(owner.cookie, email);
    const accepted = await accept(token, "uma senha nova e longa");
    expect([accepted.status, accepted.ok, accepted.data]).toEqual([200, true, { name: "Nome no vínculo", email, role: "operator" }]);
    expect(accepted.headers.get("set-cookie")).toMatch(/^dv_session=/);
    expect((await eventsOf(id)).map(({ kind, organization_id }) => ({ kind, organization_id }))).toEqual([{ kind: "account_created_by_invite", organization_id: org }]);
  });

  it("a wrong password of an account that already exists: the same 401, the same text, and invite_existing_account_refused", async () => {
    const org = await createOrganization(panel.app, "invite audit route refused");
    const owner = await createUser(panel.app, org, "owner");
    const person = await createUser(panel.app, await createOrganization(panel.app, "invite audit route refused B"), "operator");
    const { token, id } = await inviteBy(owner.cookie, person.email);
    const wrong = await accept(token, `not ${PASSWORD}`);
    expect(wrong.status).toBe(401);
    expect(JSON.parse(wrong.text)).toEqual({
      ok: false,
      error: { code: "invite_password_refused", message: "If this e-mail already has an account, enter its password. If not, choose a new password with at least 10 characters." },
    });
    expect(wrong.headers.get("set-cookie")).toBeNull();
    expect(await eventsOf(id)).toEqual([{ kind: "invite_existing_account_refused", organization_id: org, payload: { invite_id: id } }]);
    // O convite continua valendo.
    expect((await accept(token, PASSWORD)).status).toBe(200);
  });
});

describe("every kind of the installation audit has its sentence in the three languages (T8)", () => {
  // Sem frase, a tela mostra o nome do tipo. `organization_deletion_started` já estava assim antes
  // desta fatia; fica anotado aqui, e o teste avisa quando ele ganhar frase.
  const WITHOUT_SENTENCE = ["organization_deletion_started"];

  it("pt-BR, en and es cover every kind, and the two of the invite name the organization", () => {
    for (const dictionary of [ptBRInstallation, enInstallation, esInstallation]) {
      const kinds = dictionary.audit.kinds as Record<string, string>;
      for (const kind of INSTALLATION_EVENT_KINDS) {
        if (WITHOUT_SENTENCE.includes(kind)) expect(Object.hasOwn(kinds, kind)).toBe(false);
        else expect(kinds[kind], kind).toMatch(/\S/);
      }
      expect(kinds.account_created_by_invite).toContain("{subject}");
      expect(kinds.account_created_by_invite).toContain("{org}");
      expect(kinds.invite_existing_account_refused).toContain("{org}");
    }
    expect(ptBRInstallation.audit.kinds.account_created_by_invite).toBe("A conta {subject} foi criada ao aceitar um convite de {org}.");
    expect(ptBRInstallation.audit.kinds.invite_existing_account_refused).toBe("Um convite de {org} foi recusado: a senha da conta que já usa aquele e-mail não confere.");
  });
});
