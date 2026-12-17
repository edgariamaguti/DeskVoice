import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createOrganization, openTestDbs } from "../test/helpers";
import { createAccount, createMember, describeAccountForGrant, grantInstallationAdmin, grantInstallationAdminBy, isInstallationAdmin } from "./accounts";
import { acceptInvite } from "./invites";
import { hashToken } from "./password";
import type { Db } from "./types";
import { withOrg, withSystem } from "./with-org";

// Dar a marca de quem administra a instalação confere a organização de origem da conta: a do vínculo
// de nascimento (o `member` com o `created_at` da conta). Só o nome dela vale, sem os espaços das
// pontas e sem diferença de maiúsculas. Sem o vínculo de nascimento, nenhum nome vale.

const { app, owner } = openTestDbs();
const now = new Date("2026-03-01T15:00:00.000Z");
const later = new Date(now.getTime() + 7 * 86_400_000);
afterAll(async () => {
  await app.close();
  await owner.close();
});

const id = randomUUID().slice(0, 8);
const nameA = `Origem A ${id}`;
const nameB = `Origem B ${id}`;
let orgA: string;
let orgB: string;
/** Quem dá a marca pela tela: uma conta qualquer (a rota é que confere se ela administra). */
let actor: string;
const ownerOf = new Map<string, string>();

beforeAll(async () => {
  orgA = await createOrganization(app, nameA);
  orgB = await createOrganization(app, nameB);
  for (const org of [orgA, orgB]) {
    const created = await withSystem(app, (q) => createMember(q, { organizationId: org, email: `dono-${randomUUID()}@example.test`, name: "Dono", passwordHash: "x", role: "owner" }));
    if (!created) throw new Error("owner not created");
    ownerOf.set(org, created.userId);
    if (org === orgB) actor = created.accountId;
  }
});

async function invite(organizationId: string, email: string): Promise<string> {
  const token = `token-${randomUUID()}`;
  await withOrg(app, organizationId, (q) =>
    q.exec("insert into invites (organization_id, email, name, role, token_hash, expires_at, created_by) values ($1, $2, 'Convidada', 'operator', $3, $4, $5)", [
      organizationId,
      email,
      hashToken(token),
      later,
      ownerOf.get(organizationId),
    ]),
  );
  return token;
}

/** A conta nasce pelo convite de `organizationId` (o caminho da conta nova no aceite). */
async function accountByInvite(organizationId: string): Promise<{ email: string; accountId: string }> {
  const email = `pessoa-${randomUUID()}@example.test`;
  const result = await acceptInvite(app, await invite(organizationId, email), { account: "new", name: "Pessoa", passwordHash: "senha" }, now);
  if (!result.ok) throw new Error(result.reason);
  return { email, accountId: result.accountId };
}

const textVerify = async (password: string, stored: string): Promise<boolean> => password === stored;

/** A conta nasce em A pelo convite de A e depois entra em B pelo convite de B. */
async function bornInAJoinedB(): Promise<{ email: string; accountId: string }> {
  const person = await accountByInvite(orgA);
  const joined = await acceptInvite(app, await invite(orgB, person.email), { account: "existing", name: "Pessoa", password: "senha", verify: textVerify }, now);
  expect(joined).toMatchObject({ ok: true, organizationId: orgB });
  return person;
}

/** A dona da organização tira a conta da equipe: a mesma consulta de `DELETE /team/users/[id]`, pela organização. */
const removeFrom = (organizationId: string, accountId: string): Promise<number> =>
  withOrg(app, organizationId, (q) => q.exec("delete from users where account_id = $1 and organization_id = $2", [accountId, organizationId]));

/** Os vínculos `member` da conta, e se o `created_at` de cada um é exatamente o da conta. */
const birthTimes = async (accountId: string) =>
  (
    await owner.pool.query("select u.organization_id, u.created_at = a.created_at as equal from users u join accounts a on a.id = u.account_id where u.account_id = $1 and u.kind = 'member' order by u.created_at", [
      accountId,
    ])
  ).rows;

const marked = async (accountId: string): Promise<boolean> =>
  (await owner.pool.query<{ marked: boolean }>("select installation_admin_at is not null as marked from accounts where id = $1", [accountId])).rows[0]?.marked === true;
const grantEvents = async (accountId: string) =>
  (await owner.pool.query("select kind, actor_account_id, organization_id, payload from installation_events where kind = 'installation_admin_granted' and payload->>'account_id' = $1", [accountId])).rows;

/** Os dois caminhos da marca: o comando (saída de emergência) e a tela, com a mesma regra. */
const paths: Array<{ name: string; grant: (db: Db, email: string, organization: string) => Promise<{ ok: boolean; reason?: string; origin?: { name: string } }> }> = [
  {
    name: "command",
    grant: async (db, email, organization) => {
      const result = await grantInstallationAdmin(db, email, organization, now);
      if (result.granted) return { ok: true };
      const { granted: _granted, ...refusal } = result;
      return { ok: false, ...refusal };
    },
  },
  { name: "panel", grant: (db, email, organization) => grantInstallationAdminBy(db, actor, email, organization, now) },
];

describe.each(paths)("grant through the $name path checks the origin organization", ({ name, grant }) => {
  it("1. an account that came from organization A is refused with A's name when the giver types B, and nothing is recorded", async () => {
    const taken = await accountByInvite(orgA);
    expect(await grant(app, taken.email, nameB)).toEqual({ ok: false, reason: "organization_mismatch", origin: { name: nameA } });
    expect(await marked(taken.accountId)).toBe(false);
    expect(await isInstallationAdmin(app, taken.accountId)).toBe(false);
    expect(await grantEvents(taken.accountId)).toEqual([]);
  });

  it("2. an account from A that later joined B through B's invite: B is refused, only A grants", async () => {
    const person = await accountByInvite(orgA);
    const joined = await acceptInvite(app, await invite(orgB, person.email), { account: "existing", name: "Pessoa", password: "senha", verify: textVerify }, now);
    expect(joined).toMatchObject({ ok: true, organizationId: orgB });
    const card = await describeAccountForGrant(app, person.email);
    expect(card?.organizations.map((org) => org.name)).toEqual([nameA, nameB]);

    expect(await grant(app, person.email, nameB)).toEqual({ ok: false, reason: "organization_mismatch", origin: { name: nameA } });
    expect(await marked(person.accountId)).toBe(false);
    expect(await grant(app, person.email, nameA)).toEqual(expect.objectContaining({ ok: true }));
    expect(await marked(person.accountId)).toBe(true);
  });

  it("3. when the name matches, the mark is recorded with the origin organization in the payload and in the event's column", async () => {
    const person = await accountByInvite(orgA);
    expect(await grant(app, person.email, nameA)).toEqual(expect.objectContaining({ ok: true }));
    expect(await marked(person.accountId)).toBe(true);
    expect(await grantEvents(person.accountId)).toEqual([
      {
        kind: "installation_admin_granted",
        actor_account_id: name === "panel" ? actor : null,
        organization_id: orgA,
        payload: { account_id: person.accountId, source: name, origin_organization_id: orgA },
      },
    ]);
  });

  it("4. the comparison trims the edges and ignores case", async () => {
    const person = await accountByInvite(orgA);
    expect(await grant(app, person.email, `  ${nameA.toUpperCase()}  `)).toEqual(expect.objectContaining({ ok: true }));
    expect(await marked(person.accountId)).toBe(true);
  });

  it("5. an account with no organization link is refused with no_organization and stays without the mark", async () => {
    const email = `sem-vinculo-${randomUUID()}@example.test`;
    const accountId = await withSystem(app, (q) => createAccount(q, { email, passwordHash: "x" }));
    if (!accountId) throw new Error("account not created");
    expect(await grant(app, email, nameA)).toEqual({ ok: false, reason: "no_organization" });
    expect(await marked(accountId)).toBe(false);
    expect(await grantEvents(accountId)).toEqual([]);
  });

  it("6. already_granted still comes before the organization check", async () => {
    const person = await accountByInvite(orgA);
    expect(await grant(app, person.email, nameA)).toEqual(expect.objectContaining({ ok: true }));
    expect(await grant(app, person.email, "qualquer nome")).toEqual({ ok: false, reason: "already_granted" });
    expect(await grant(app, person.email, nameA)).toEqual({ ok: false, reason: "already_granted" });
    expect(await grantEvents(person.accountId)).toHaveLength(1);
  });

  it("an e-mail with no account is email_not_found", async () => {
    expect(await grant(app, `ninguem-${randomUUID()}@example.test`, nameA)).toEqual({ ok: false, reason: "email_not_found" });
  });

  it("11. born in A, joined B, then removed from A by A's owner: neither B nor A grants (origin_unknown), nothing recorded", async () => {
    const person = await bornInAJoinedB();
    await removeFrom(orgA, person.accountId);

    const card = await describeAccountForGrant(app, person.email);
    expect(card).toMatchObject({ origin: null, originLost: true });
    expect(card?.organizations.map((org) => org.name)).toEqual([nameB]);
    for (const typed of [nameB, nameA, ` ${nameB.toLowerCase()} `]) expect(await grant(app, person.email, typed)).toEqual({ ok: false, reason: "origin_unknown" });
    expect(await marked(person.accountId)).toBe(false);
    expect(await grantEvents(person.accountId)).toEqual([]);
  });

  it("12. the origin organization deleted (cascade), the account still in B: origin_unknown", async () => {
    const doomedName = `Apagada ${randomUUID().slice(0, 8)}`;
    const doomed = await createOrganization(app, doomedName);
    const doomedOwner = await withSystem(app, (q) => createMember(q, { organizationId: doomed, email: `dono-${randomUUID()}@example.test`, name: "Dono", passwordHash: "x", role: "owner" }));
    if (!doomedOwner) throw new Error("owner not created");
    ownerOf.set(doomed, doomedOwner.userId);
    const person = await accountByInvite(doomed);
    await acceptInvite(app, await invite(orgB, person.email), { account: "existing", name: "Pessoa", password: "senha", verify: textVerify }, now);
    await owner.pool.query("delete from organizations where id = $1", [doomed]);

    expect(await describeAccountForGrant(app, person.email)).toMatchObject({ origin: null, originLost: true });
    for (const typed of [nameB, doomedName]) expect(await grant(app, person.email, typed)).toEqual({ ok: false, reason: "origin_unknown" });
    expect(await marked(person.accountId)).toBe(false);
    expect(await grantEvents(person.accountId)).toEqual([]);
  });

  it("13. coming back to A through a new invite does not bring the origin back, even one second after the account was created", async () => {
    const person = await bornInAJoinedB();
    await removeFrom(orgA, person.accountId);
    const back = await acceptInvite(app, await invite(orgA, person.email), { account: "existing", name: "Pessoa", password: "senha", verify: textVerify }, now);
    expect(back).toMatchObject({ ok: true, organizationId: orgA });
    // O vínculo novo fica a um segundo da conta: só a igualdade exata o separa do de nascimento.
    await owner.pool.query("update users set created_at = a.created_at + interval '1 second' from accounts a where a.id = users.account_id and users.account_id = $1 and users.organization_id = $2", [
      person.accountId,
      orgA,
    ]);

    expect(await describeAccountForGrant(app, person.email)).toMatchObject({ origin: null, originLost: true });
    expect(await grant(app, person.email, nameA)).toEqual({ ok: false, reason: "origin_unknown" });
    expect(await marked(person.accountId)).toBe(false);
  });

  it("14. the birth link has exactly the account's created_at: through an invite and for an account from before accounts existed", async () => {
    const invited = await accountByInvite(orgA);
    expect(await birthTimes(invited.accountId)).toEqual([{ organization_id: orgA, equal: true }]);
    expect(await grant(app, invited.email, nameA)).toEqual(expect.objectContaining({ ok: true }));

    // A conta de antes da migration `20261117T053804`: o vínculo veio primeiro, e a conta copiou o `created_at` dele.
    const email = `antiga-${randomUUID()}@example.test`;
    const accountId = (
      await owner.pool.query<{ id: string }>("insert into accounts (email, password_hash, created_at) values ($1, 'x', '2026-01-10 08:30:15.123456+00') returning id", [email])
    ).rows[0]?.id;
    await owner.pool.query("insert into users (organization_id, account_id, kind, email, name, role, created_at) values ($1, $2, 'member', $3, 'Antiga', 'admin', '2026-01-10 08:30:15.123456+00')", [
      orgA,
      accountId,
      email,
    ]);
    await acceptInvite(app, await invite(orgB, email), { account: "existing", name: "Antiga", password: "x", verify: textVerify }, now);
    expect(await describeAccountForGrant(app, email)).toMatchObject({ origin: { organizationId: orgA, name: nameA }, originLost: false });
    expect(await grant(app, email, nameB)).toEqual({ ok: false, reason: "organization_mismatch", origin: { name: nameA } });
    expect(await grant(app, email, nameA)).toEqual(expect.objectContaining({ ok: true }));
  });

  it("15. a disabled birth link is still the origin, and its name grants", async () => {
    const person = await bornInAJoinedB();
    await withOrg(app, orgA, (q) => q.exec("update users set disabled_at = $2 where account_id = $1", [person.accountId, now]));
    expect(await grant(app, person.email, nameB)).toEqual({ ok: false, reason: "organization_mismatch", origin: { name: nameA } });
    expect(await grant(app, person.email, nameA)).toEqual(expect.objectContaining({ ok: true }));
    expect(await marked(person.accountId)).toBe(true);
  });

  it("already_granted still comes before origin_unknown", async () => {
    const person = await bornInAJoinedB();
    expect(await grant(app, person.email, nameA)).toEqual(expect.objectContaining({ ok: true }));
    await removeFrom(orgA, person.accountId);
    expect(await grant(app, person.email, nameB)).toEqual({ ok: false, reason: "already_granted" });
  });
});

describe("describeAccountForGrant (the account card)", () => {
  it("shows when the account was created, its origin and its organizations in order, a disabled link included", async () => {
    const person = await accountByInvite(orgA);
    await acceptInvite(app, await invite(orgB, person.email), { account: "existing", name: "Pessoa", password: "senha", verify: textVerify }, now);
    // O vínculo de origem desativado continua sendo a origem.
    await withOrg(app, orgA, (q) => q.exec("update users set disabled_at = $2 where account_id = $1", [person.accountId, now]));

    const card = await describeAccountForGrant(app, person.email.toUpperCase());
    expect(card).toMatchObject({ accountId: person.accountId, email: person.email, alreadyAdmin: false, origin: { organizationId: orgA, name: nameA }, originLost: false });
    expect(card?.createdAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect(card?.organizations).toEqual([
      { name: nameA, role: "operator", since: expect.any(String), disabled: true },
      { name: nameB, role: "operator", since: expect.any(String), disabled: false },
    ]);
    expect(await grantInstallationAdmin(app, person.email, nameB, now)).toEqual({ granted: false, reason: "organization_mismatch", origin: { name: nameA } });
  });

  it("is null for an e-mail with no account, and has no origin for an account with no link", async () => {
    expect(await describeAccountForGrant(app, `ninguem-${randomUUID()}@example.test`)).toBeNull();
    const email = `sem-vinculo-${randomUUID()}@example.test`;
    await withSystem(app, (q) => createAccount(q, { email, passwordHash: "x" }));
    expect(await describeAccountForGrant(app, email)).toMatchObject({ origin: null, originLost: false, organizations: [] });
  });

  it("never lists a support link", async () => {
    const person = await accountByInvite(orgA);
    await owner.pool.query("insert into users (organization_id, account_id, kind, email, name, role) values ($1, $2, 'support', $3, 'Suporte', 'admin')", [
      orgB,
      person.accountId,
      `suporte-${randomUUID()}@example.test`,
    ]);
    expect((await describeAccountForGrant(app, person.email))?.organizations.map((org) => org.name)).toEqual([nameA]);
  });
});
