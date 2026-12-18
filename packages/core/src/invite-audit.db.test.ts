import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createOrganization, openTestDbs } from "../test/helpers";
import { createAccount, createMember, grantInstallationAdmin } from "./accounts";
import { acceptInvite } from "./invites";
import { hashToken } from "./password";
import { withOrg, withSystem } from "./with-org";

// A auditoria do aceite de convite: a conta criada por convite e a recusa da senha da conta que já
// usa o e-mail. O aceite responde como antes; aqui se confere só o que fica gravado.
const { app, owner } = openTestDbs();
const now = new Date("2026-03-01T15:00:00.000Z");
const minutes = (n: number) => new Date(now.getTime() + n * 60_000);
let orgA: string;
let orgB: string;
let creatorA: string;

beforeAll(async () => {
  orgA = await createOrganization(app, "Invite audit A");
  orgB = await createOrganization(app, "Invite audit B");
  const email = `${randomUUID()}@example.test`;
  const account = await withSystem(app, (q) => createAccount(q, { email, passwordHash: "x" }));
  const row = await withOrg(app, orgA, (q) =>
    q.one<{ id: string }>("insert into users (organization_id, account_id, email, name, role) values ($1, $2, $3, 'Quem convida', 'owner') returning id", [orgA, account, email]),
  );
  creatorA = row?.id ?? "";
});
afterAll(async () => {
  await app.close();
  await owner.close();
});

async function invite(email = `${randomUUID()}@example.test`): Promise<{ token: string; email: string; id: string }> {
  const token = `token-${randomUUID()}`;
  const id = await withOrg(app, orgA, async (q) => {
    const inserted = await q.one<{ id: string }>(
      `insert into invites (organization_id, email, name, role, token_hash, expires_at, created_by)
       values ($1, $2, 'Convidada', 'operator', $3, $4, $5) returning id`,
      [orgA, email, hashToken(token), new Date(now.getTime() + 7 * 86_400_000), creatorA],
    );
    return inserted?.id ?? "";
  });
  return { token, email, id };
}

// A senha "certa" de cada conta é o próprio texto guardado: `verify` compara texto, sem scrypt.
const textVerify = async (password: string, stored: string): Promise<boolean> => password === stored;
const existing = (password: string, verify = textVerify) => ({ account: "existing" as const, name: "Nome aqui", password, verify });
const fresh = { account: "new" as const, name: "Conta nova", passwordHash: "hash-novo" };

async function personIn(organizationId: string, passwordHash: string) {
  const email = `pessoa-${randomUUID()}@example.test`;
  const created = await withSystem(app, (q) => createMember(q, { organizationId, email, name: "Pessoa", passwordHash, role: "operator" }));
  if (!created) throw new Error("member not created");
  return { ...created, email };
}

/** As linhas inteiras dos eventos de um convite, como estão no banco, e a linha em texto. */
const eventsOf = async (inviteId: string) =>
  (
    await owner.pool.query<{ kind: string; organization_id: string | null; actor_account_id: string | null; payload: Record<string, unknown>; row: string }>(
      "select kind, organization_id, actor_account_id, payload, to_jsonb(e)::text as row from installation_events e where payload->>'invite_id' = $1 order by id",
      [inviteId],
    )
  ).rows;
const pending = async (inviteId: string) =>
  (await owner.pool.query("select accepted_at, accepted_user_id, revoked_at from invites where id = $1", [inviteId])).rows[0];

describe("account_created_by_invite", () => {
  it("T1: a new account by invite records one event, with the organization and ids of the invite, and never the e-mail", async () => {
    const { token, email, id } = await invite();
    const result = await acceptInvite(app, token, fresh, now);
    expect(result).toMatchObject({ ok: true, organizationId: orgA });
    if (!result.ok) return;
    const events = await eventsOf(id);
    expect(events.map(({ row: _row, ...event }) => event)).toEqual([
      { kind: "account_created_by_invite", organization_id: orgA, actor_account_id: null, payload: { account_id: result.accountId, invite_id: id } },
    ]);
    expect(events[0]?.row).not.toContain(email);
    expect(events[0]?.row.toLowerCase()).not.toContain(email.split("@")[0]);
  });

  it("T2: a new account over an orphan keeps the orphan_on_invite revocation and also records the creation", async () => {
    const person = await personIn(orgB, "velha");
    expect(await grantInstallationAdmin(app, person.email, "Invite audit B", now)).toMatchObject({ granted: true });
    await withOrg(app, orgB, (q) => q.exec("delete from users where id = $1", [person.userId]));
    const { token, id } = await invite(person.email);
    const result = await acceptInvite(app, token, fresh, now);
    expect(result).toMatchObject({ ok: true });
    if (!result.ok) return;
    const revoked = (
      await owner.pool.query("select kind, payload->>'source' as source, organization_id from installation_events where payload->>'account_id' = $1 and kind = 'installation_admin_revoked'", [
        person.accountId,
      ])
    ).rows;
    expect(revoked).toEqual([{ kind: "installation_admin_revoked", source: "orphan_on_invite", organization_id: orgA }]);
    expect((await eventsOf(id)).map(({ kind, payload }) => ({ kind, payload }))).toEqual([
      { kind: "account_created_by_invite", payload: { account_id: result.accountId, invite_id: id } },
    ]);
  });

  it("T3: accepting with an account that already exists records no account_created_by_invite", async () => {
    const person = await personIn(orgB, "certa");
    const { token, id } = await invite(person.email);
    expect(await acceptInvite(app, token, existing("certa"), now)).toMatchObject({ ok: true });
    expect(await eventsOf(id)).toEqual([]);
    const forAccount = (await owner.pool.query("select 1 from installation_events where kind = 'account_created_by_invite' and payload->>'account_id' = $1", [person.accountId])).rows;
    expect(forAccount).toEqual([]);
  });
});

describe("invite_existing_account_refused", () => {
  it("T4: a wrong password records one event with only the invite, never the e-mail, and the invite stays pending", async () => {
    const person = await personIn(orgB, "certa");
    const { token, id } = await invite(person.email);
    expect(await acceptInvite(app, token, existing("errada"), now)).toEqual({ ok: false, reason: "invalid_credentials" });
    const events = await eventsOf(id);
    expect(events.map(({ row: _row, ...event }) => event)).toEqual([
      { kind: "invite_existing_account_refused", organization_id: orgA, actor_account_id: null, payload: { invite_id: id } },
    ]);
    expect(events[0]?.row).not.toContain(person.email);
    expect(events[0]?.row.toLowerCase()).not.toContain(person.email.split("@")[0]);
    expect(await pending(id)).toEqual({ accepted_at: null, accepted_user_id: null, revoked_at: null });
    // O convite continua valendo: a senha certa ainda entra.
    expect(await acceptInvite(app, token, existing("certa"), now)).toMatchObject({ ok: true });
  });

  it("T5: a password changed between the check and the transaction records one event, which survives the rollback", async () => {
    const person = await personIn(orgB, "antes");
    const { token, id } = await invite(person.email);
    const changePassword = async (password: string, stored: string) => {
      await owner.pool.query("update accounts set password_hash = 'depois' where id = $1", [person.accountId]);
      return password === stored;
    };
    expect(await acceptInvite(app, token, existing("antes", changePassword), now)).toEqual({ ok: false, reason: "invalid_credentials" });
    expect((await eventsOf(id)).map(({ kind, organization_id, payload }) => ({ kind, organization_id, payload }))).toEqual([
      { kind: "invite_existing_account_refused", organization_id: orgA, payload: { invite_id: id } },
    ]);
    expect(await pending(id)).toEqual({ accepted_at: null, accepted_user_id: null, revoked_at: null });
  });

  it("T6: at most one per invite every 24 hours; another invite has its own", async () => {
    const person = await personIn(orgB, "certa");
    const one = await invite(person.email);
    for (let i = 0; i < 3; i++) expect(await acceptInvite(app, one.token, existing(`errada-${i}`), now)).toEqual({ ok: false, reason: "invalid_credentials" });
    expect(await eventsOf(one.id)).toHaveLength(1);
    // Ainda dentro das 24 horas.
    expect(await acceptInvite(app, one.token, existing("errada"), minutes(24 * 60 - 1))).toMatchObject({ reason: "invalid_credentials" });
    expect(await eventsOf(one.id)).toHaveLength(1);
    // 24 horas e 1 minuto depois do primeiro.
    expect(await acceptInvite(app, one.token, existing("errada"), minutes(24 * 60 + 1))).toMatchObject({ reason: "invalid_credentials" });
    expect((await eventsOf(one.id)).map(({ kind }) => kind)).toEqual(["invite_existing_account_refused", "invite_existing_account_refused"]);

    // Um convite pendente por e-mail na organização: o outro convite é de outra pessoa.
    const other = await personIn(orgB, "certa");
    const two = await invite(other.email);
    // Recusas ao mesmo tempo no mesmo convite também gravam uma só.
    const refused = await Promise.all([1, 2, 3, 4].map((i) => acceptInvite(app, two.token, existing(`errada-${i}`), now)));
    expect(refused).toEqual(Array(4).fill({ ok: false, reason: "invalid_credentials" }));
    expect((await eventsOf(two.id)).map(({ payload }) => payload)).toEqual([{ invite_id: two.id }]);
    expect(await eventsOf(one.id)).toHaveLength(2);
  });

  it("T7: invalid, no_account, already_member and existing_account record nothing", async () => {
    const expired = await invite();
    await owner.pool.query("update invites set expires_at = $2 where id = $1", [expired.id, now]);
    expect(await acceptInvite(app, expired.token, existing("x"), now)).toEqual({ ok: false, reason: "invalid" });
    expect(await acceptInvite(app, expired.token, fresh, now)).toEqual({ ok: false, reason: "invalid" });

    const nobody = await invite();
    expect(await acceptInvite(app, nobody.token, existing("x"), now)).toEqual({ ok: false, reason: "no_account" });

    const inA = await personIn(orgA, "a");
    const member = await invite(inA.email);
    expect(await acceptInvite(app, member.token, existing("a"), now)).toEqual({ ok: false, reason: "already_member" });

    const inB = await personIn(orgB, "b");
    const taken = await invite(inB.email);
    expect(await acceptInvite(app, taken.token, fresh, now)).toEqual({ ok: false, reason: "existing_account" });

    for (const { id } of [expired, nobody, member, taken]) expect(await eventsOf(id)).toEqual([]);
    for (const accountId of [inA.accountId, inB.accountId]) {
      expect((await owner.pool.query("select kind from installation_events where payload->>'account_id' = $1", [accountId])).rows).toEqual([]);
    }
  });
});

describe("invite_existing_account_refused under contention and failure", () => {
  it("T10: two refusals of the same invite that reach the insert at the same time record one event", async () => {
    const person = await personIn(orgB, "certa");
    const { token, id } = await invite(person.email);
    // Segura as inserções na auditoria até as duas recusas estarem esperando no banco.
    const holder = await owner.pool.connect();
    let held = true;
    try {
      await holder.query("begin");
      await holder.query("lock table installation_events in share mode");
      const runs = [1, 2].map((i) => acceptInvite(app, token, existing(`errada-${i}`), now));
      let waiting = 0;
      for (let t = 0; t < 400 && waiting < 2; t++) {
        waiting = (await owner.pool.query<{ n: number }>("select count(*)::int as n from pg_locks l join pg_database d on d.oid = l.database where not l.granted and d.datname = current_database()")).rows[0]?.n ?? 0;
        if (waiting < 2) await new Promise((resolve) => setTimeout(resolve, 25));
      }
      expect(waiting).toBeGreaterThanOrEqual(2);
      await holder.query("commit");
      held = false;
      expect(await Promise.all(runs)).toEqual([
        { ok: false, reason: "invalid_credentials" },
        { ok: false, reason: "invalid_credentials" },
      ]);
    } finally {
      if (held) await holder.query("rollback");
      holder.release();
    }
    expect((await eventsOf(id)).map(({ kind, payload }) => ({ kind, payload }))).toEqual([{ kind: "invite_existing_account_refused", payload: { invite_id: id } }]);
  });

  it("T11: a failure recording the refusal rises from acceptInvite, and the invite stays pending, in both refusal paths", async () => {
    await owner.pool.query(
      `create or replace function invite_audit_test_fail() returns trigger language plpgsql as $$
       begin if new.kind = 'invite_existing_account_refused' then raise exception 'invite audit test failure'; end if; return new; end $$`,
    );
    await owner.pool.query("create trigger invite_audit_test_fail before insert on installation_events for each row execute function invite_audit_test_fail()");
    try {
      // A senha não confere.
      const wrong = await personIn(orgB, "certa");
      const first = await invite(wrong.email);
      await expect(acceptInvite(app, first.token, existing("errada"), now)).rejects.toThrow(/invite audit test failure/);
      expect(await pending(first.id)).toEqual({ accepted_at: null, accepted_user_id: null, revoked_at: null });

      // A senha muda entre a conferência e a transação.
      const changed = await personIn(orgB, "antes");
      const second = await invite(changed.email);
      const changePassword = async (password: string, stored: string) => {
        await owner.pool.query("update accounts set password_hash = 'depois' where id = $1", [changed.accountId]);
        return password === stored;
      };
      await expect(acceptInvite(app, second.token, existing("antes", changePassword), now)).rejects.toThrow(/invite audit test failure/);
      expect(await pending(second.id)).toEqual({ accepted_at: null, accepted_user_id: null, revoked_at: null });
      const linked = await owner.pool.query("select 1 from users where account_id = $1 and organization_id = $2", [changed.accountId, orgA]);
      expect(linked.rows).toEqual([]);

      await owner.pool.query("drop trigger invite_audit_test_fail on installation_events");
      expect(await acceptInvite(app, first.token, existing("certa"), now)).toMatchObject({ ok: true });
    } finally {
      await owner.pool.query("drop trigger if exists invite_audit_test_fail on installation_events");
      await owner.pool.query("drop function if exists invite_audit_test_fail()");
    }
  });
});
