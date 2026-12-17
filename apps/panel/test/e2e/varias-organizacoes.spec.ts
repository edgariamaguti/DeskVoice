import { expect, test, type Page } from "@playwright/test";
import common from "../../src/i18n/pt-BR/common";
import installation from "../../src/i18n/pt-BR/installation";
import invite from "../../src/i18n/pt-BR/invite";
import { fill } from "../../src/i18n/locales";
import team from "../../src/i18n/pt-BR/team";
import update from "../../src/i18n/pt-BR/update";
import { signIn, unique } from "./session";

const org = installation.organizations;

// Critério 1 da seção 4 do desenho do R8 (fatia 3): quem administra a instalação cria duas
// organizações e convida a mesma pessoa para as duas. Ela aceita o segundo convite com a senha que
// já tem, troca entre as duas pelo seletor, sem sair, e em cada uma vê só o que é dela.
//
// ATENÇÃO À ORDEM: criar organização fixa a lista de quem administra a instalação para sempre, e
// `installation-area.spec.ts` conta com a lista implícita. Os testes de tela rodam em série, na ordem
// dos nomes dos arquivos, e este nome vem depois de todos os outros. Um arquivo novo que dependa da
// lista implícita precisa vir antes deste na ordem alfabética.

/** O caminho do link do convite: a página abre pelo endereço do teste, qualquer que seja o do link. */
const pathOf = (link: string): string => new URL(link).pathname;

async function createOrganization(page: Page, name: string): Promise<void> {
  const form = page.locator("form").filter({ has: page.getByRole("button", { name: org.create, exact: true }) });
  await form.getByLabel(org.nameLabel, { exact: true }).fill(name);
  await form.getByRole("button", { name: org.create, exact: true }).click();
  // Se a lista de quem administra ainda é implícita, a tela mostra quem muda e pede a confirmação.
  const confirm = page.getByRole("button", { name: org.confirm, exact: true });
  const created = page.getByText(fill(org.createdTitle, { name }), { exact: true });
  await expect(confirm.or(created)).toBeVisible();
  if (await confirm.isVisible()) await confirm.click();
  await expect(created).toBeVisible();
}

async function firstOwnerLink(page: Page, organization: string, email: string): Promise<string> {
  await page.getByRole("listitem").filter({ hasText: organization }).getByRole("button", { name: org.inviteOwner, exact: true }).click();
  const form = page.locator("form").filter({ has: page.getByRole("button", { name: org.inviteSend, exact: true }) });
  await form.getByLabel(org.inviteName, { exact: true }).fill("Pessoa das duas");
  await form.getByLabel(org.inviteEmail, { exact: true }).fill(email);
  await form.getByRole("button", { name: org.inviteSend, exact: true }).click();
  const link = await page.getByLabel(org.linkLabel).inputValue();
  await page.getByRole("button", { name: org.close, exact: true }).click();
  return link;
}

/** Espera a lista de organizações da sessão chegar à tela: só depois dela a ausência do seletor vale. */
const organizationsListed = (page: Page) => page.waitForResponse((response) => response.url().endsWith("/api/v1/auth/organizations") && response.ok());

test("a mesma pessoa em duas organizações: aceita o segundo convite com a senha que já tem, troca pelo seletor e em cada uma vê só o que é dela", async ({ page }) => {
  const id = unique();
  const first = `Cliente A ${id}`;
  const second = `Cliente B ${id}`;
  const email = `duas-${id}@example.test`;
  const password = `senha de teste ${id}`;
  const onlyInSecond = `so-em-b-${id}@example.test`;

  // Quem administra a instalação cria as duas e gera os dois convites para o mesmo e-mail.
  await signIn(page);
  await page.goto("/installation");
  await createOrganization(page, first);
  await createOrganization(page, second);
  const firstLink = await firstOwnerLink(page, first, email);
  const secondLink = await firstOwnerLink(page, second, email);
  await page.context().clearCookies();

  // O primeiro convite cria a conta, com a senha nova. Com um vínculo só, não há seletor.
  await page.goto(pathOf(firstLink));
  await expect(page.getByRole("heading", { level: 1, name: invite.title })).toBeVisible();
  // O nome acessível do campo com dica inclui a dica, por isso o nome inteiro.
  await page.getByRole("textbox", { name: `${invite.password} ${invite.passwordHint}`, exact: true }).fill(password);
  await page.getByLabel(invite.repeat, { exact: true }).fill(password);
  let listed = organizationsListed(page);
  await page.getByRole("button", { name: invite.submit, exact: true }).click();
  await expect(page).toHaveURL(/\/calls$/);
  await listed;
  await expect(page.getByRole("combobox", { name: common.shell.organization })).toHaveCount(0);

  // O segundo convite mostra a mesma página: a pessoa digita duas vezes a senha que a conta já tem.
  await page.goto(pathOf(secondLink));
  await expect(page.getByText(fill(invite.lead, { organization: second }), { exact: true })).toBeVisible();
  await page.getByRole("textbox", { name: `${invite.password} ${invite.passwordHint}`, exact: true }).fill(password);
  await page.getByLabel(invite.repeat, { exact: true }).fill(password);
  listed = organizationsListed(page);
  await page.getByRole("button", { name: invite.submit, exact: true }).click();
  await expect(page).toHaveURL(/\/calls$/);
  await listed;

  // A sessão nasceu na segunda. Lá, a pessoa deixa uma marca que só a segunda tem: um convite pendente.
  const selector = page.getByRole("combobox", { name: common.shell.organization });
  await expect(selector.locator("option:checked")).toHaveText(second);
  await expect(selector.locator("option")).toHaveText([first, second]);
  await page.goto("/team");
  await page.getByRole("button", { name: team.invite, exact: true }).click();
  await page.getByLabel(team.email, { exact: true }).fill(onlyInSecond);
  await page.getByLabel(team.name, { exact: true }).fill("Só da B");
  await page.getByRole("button", { name: team.createInvite, exact: true }).click();
  await page.getByRole("button", { name: team.done, exact: true }).click();
  await expect(page.getByText(onlyInSecond, { exact: true })).toBeVisible();

  // Troca para a primeira pelo seletor, sem sair: a página recarrega na mesma seção, e a marca da segunda não aparece.
  await selector.selectOption({ label: first });
  await expect(selector.locator("option:checked")).toHaveText(first);
  await expect(page).toHaveURL(/\/team$/);
  await expect(page.getByRole("heading", { name: team.peopleTitle, exact: true })).toBeVisible();
  await expect(page.getByText(email, { exact: true })).toBeVisible();
  await expect(page.getByText(onlyInSecond, { exact: true })).toHaveCount(0);

  // E volta: a marca da segunda continua lá.
  await selector.selectOption({ label: second });
  await expect(selector.locator("option:checked")).toHaveText(second);
  await expect(page.getByText(onlyInSecond, { exact: true })).toBeVisible();
});

/** Os endereços que o navegador pediu como página, na ordem: um laço de redirecionamento aparece aqui. */
function navigations(page: Page): string[] {
  const paths: string[] = [];
  page.on("request", (request) => {
    if (request.isNavigationRequest() && request.frame() === page.mainFrame()) paths.push(new URL(request.url()).pathname);
  });
  return paths;
}

// Central de configuração, parte 8 (R1 do #518): com a lista de quem administra a instalação já
// explícita (a criação das organizações acima a fixou), o endereço antigo da tela de atualizar decide
// por administrar a instalação, e não pelo papel. A dona de outra organização volta à central, quem
// administra vai à área da instalação, e nenhum dos dois cai num laço.
test("com a lista explícita, a dona de outra organização volta de /settings/system à central, e quem administra vai à atualização, sem laço", async ({ page }) => {
  const id = unique();
  const organization = `Cliente C ${id}`;
  const email = `dona-c-${id}@example.test`;
  const password = `senha de teste ${id}`;

  await signIn(page);
  await page.goto("/installation");
  await createOrganization(page, organization);
  const link = await firstOwnerLink(page, organization, email);

  // Quem administra a instalação: vai à tela de atualizar na área da instalação, num pulo só.
  const paths = navigations(page);
  await page.goto("/settings/system");
  await expect(page).toHaveURL(/\/installation\/update$/);
  await expect(page.getByRole("heading", { name: update.title, exact: true })).toBeVisible();
  expect(paths).toEqual(["/settings/system", "/installation/update"]);

  // A dona da organização nova, que não administra a instalação: volta à central, num pulo só.
  await page.context().clearCookies();
  const accepted = await page.request.post(`/api/v1/invites/${pathOf(link).split("/invite/")[1] ?? ""}/accept`, { data: { name: `Dona C ${id}`, password } });
  expect(accepted.status(), "the new owner could not accept the invite").toBe(200);
  expect(((await (await page.request.get("/api/v1/auth/me")).json()) as { data: { role: string } }).data.role).toBe("owner");
  paths.length = 0;
  await page.goto("/settings/system");
  await expect(page).toHaveURL(/\/settings$/);
  await expect(page.locator('[data-card="engines"]')).toBeVisible();
  expect(paths).toEqual(["/settings/system", "/settings"]);
  expect((await page.goto("/installation/update"))?.status()).toBe(404);
});

// Pôr alguém na lista de quem administra a instalação: a tela mostra de qual organização a conta
// veio, e a pessoa só entra na lista depois que quem põe digita o nome dessa organização. A
// conferência é do servidor: com o nome errado, ninguém entra, e a recusa diz a origem.
test("pôr na lista de quem administra mostra a origem da conta e só põe com o nome dela digitado", async ({ page }) => {
  const id = unique();
  const organization = `Cliente D ${id}`;
  const email = `dona-d-${id}@example.test`;
  const admins = installation.admins;

  await signIn(page);
  await page.goto("/installation");
  await createOrganization(page, organization);
  const link = await firstOwnerLink(page, organization, email);
  const accepted = await page.request.post(`/api/v1/invites/${pathOf(link).split("/invite/")[1] ?? ""}/accept`, { data: { name: `Dona D ${id}`, password: `senha de teste ${id}` } });
  expect(accepted.status(), "the new owner could not accept the invite").toBe(200);

  // A aceitação trocou a sessão do navegador: volta quem administra a instalação.
  await page.context().clearCookies();
  await signIn(page);
  await page.goto("/installation/admins");
  const addForm = page.locator("form").filter({ has: page.getByRole("button", { name: admins.add, exact: true }) });
  await addForm.getByLabel(admins.email, { exact: true }).fill(email);
  await addForm.getByRole("button", { name: admins.add, exact: true }).click();

  // O cartão: a origem e as organizações, e o botão de confirmar desligado com o campo vazio.
  const card = page.getByRole("region", { name: admins.cardTitle });
  await expect(card.getByText(fill(admins.origin, { name: organization }), { exact: true })).toBeVisible();
  const field = card.getByRole("textbox", { name: `${admins.confirmLabel} ${admins.confirmHint}`, exact: true });
  await expect(field).toHaveValue("");
  const confirm = card.getByRole("button", { name: admins.confirm, exact: true });
  await expect(confirm).toBeDisabled();

  // O nome errado: a recusa diz de onde a conta veio, e ninguém entra na lista.
  await field.fill(`Outra ${id}`);
  await expect(confirm).toBeEnabled();
  await confirm.click();
  await expect(card.getByText(fill(installation.errors.organization_mismatch, { origin: organization }), { exact: true })).toBeVisible();
  const list = async () => ((await (await page.request.get("/api/v1/installation/admins")).json()) as { data: { admins: Array<{ email: string; accountId: string }> } }).data.admins;
  expect((await list()).map((admin) => admin.email)).not.toContain(email);

  // O nome certo: entra na lista.
  await field.fill(organization);
  await confirm.click();
  await expect(page.getByText(email, { exact: true })).toBeVisible();
  const added = (await list()).find((admin) => admin.email === email);
  expect(added, "the account was not added to the list").toBeTruthy();

  // Devolve a lista como estava.
  expect((await page.request.delete(`/api/v1/installation/admins/${added?.accountId ?? ""}`)).status()).toBe(200);
});
