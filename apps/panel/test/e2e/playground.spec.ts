import { expect, test, type Page } from "@playwright/test";
import common from "../../src/i18n/pt-BR/common";
import { fill } from "../../src/i18n/locales";
import playground from "../../src/i18n/pt-BR/playground";
import { signIn, unique } from "./session";

// A tela do Playground de ligação (desenho docs/specs/2026-12-16-playground-de-ligacao.md). Nenhum
// teste aqui inicia a ligação de teste: ela gasta provedor.

const SLUG_PREFIX = "e2e-playground-";

/** A tela só mostra a biblioteca com um agente ligado. Simulado: não gasta nada. */
const createAgent = async (page: Page): Promise<void> => {
  const created = await page.request.post("/api/v1/agents", { data: { name: `Playground ${unique()}`, engine: "simulated" } });
  expect(created.status()).toBe(200);
};

/** Tira o que uma tentativa anterior deste arquivo deixou (uma nova tentativa no CI começa daqui). */
const removeLeftovers = async (page: Page): Promise<void> => {
  const listed = (await (await page.request.get("/api/v1/playground/scenarios")).json()) as { data: { id: string; slug: string }[] };
  for (const scenario of listed.data.filter((candidate) => candidate.slug.startsWith(SLUG_PREFIX))) {
    expect((await page.request.delete(`/api/v1/playground/scenarios/${scenario.id}`)).status()).toBe(200);
  }
};

const scenarioSelect = (page: Page) => page.getByRole("combobox", { name: playground.scenario });

test("pelo menu Montar, o Playground carrega logado, a biblioteca começa vazia e a transferência é só anotada", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await signIn(page);
  await createAgent(page);
  await removeLeftovers(page);
  await page.goto("/calls");

  await page
    .getByRole("navigation", { name: common.shell.mainNav })
    .getByRole("group", { name: common.navGroups.build })
    .getByRole("link", { name: common.nav.playground })
    .click();
  await expect(page).toHaveURL(/\/playground$/);
  await expect(page.getByRole("heading", { level: 1, name: playground.title })).toBeVisible();

  // Nenhum cenário vem semeado (decisão 0024): o estado vazio de quem pode criar.
  await expect(page.getByText(playground.noScenarios, { exact: true })).toBeVisible();
  await expect(scenarioSelect(page).getByRole("option")).toHaveText([playground.freeChat]);

  // Os efeitos reais nascem desligados, e o aviso aparece antes de qualquer ligação.
  await expect(page.getByRole("switch", { name: playground.realEffects })).toHaveAttribute("aria-checked", "false");
  await expect(page.getByText(playground.transferHeld, { exact: true })).toBeVisible();

  expect(errors).toEqual([]);
});

test("um cenário criado pela tela aparece na lista, o Cancelar da confirmação o mantém, e o Apagar confirmado o tira", async ({ page }) => {
  await signIn(page);
  await createAgent(page);
  const id = unique();
  const name = `Cenário ${id}`;
  await page.goto("/playground");

  // Criar.
  await page.getByRole("button", { name: playground.editor.new, exact: true }).click();
  // O editor tem dois campos "Nome": o do cenário vem antes do da pessoa que liga.
  await page.getByRole("textbox", { name: playground.editor.name, exact: true }).first().fill(name);
  await page.getByRole("textbox", { name: playground.editor.slug, exact: true }).fill(`${SLUG_PREFIX}${id}`);
  await page.getByRole("button", { name: playground.editor.save, exact: true }).click();
  await expect(scenarioSelect(page).getByRole("option", { name, exact: true })).toHaveCount(1);
  await expect(page.getByText(playground.noScenarios, { exact: true })).toHaveCount(0);

  const openDelete = async (): Promise<void> => {
    await scenarioSelect(page).selectOption({ label: name });
    await page.getByRole("button", { name: playground.editor.edit, exact: true }).click();
    await page.getByRole("button", { name: playground.editor.delete, exact: true }).click();
  };
  const confirmation = page.getByRole("alert").filter({ hasText: fill(playground.editor.deleteConfirm, { name }) });

  // A confirmação nomeia o cenário, e Cancelar não apaga: depois de recarregar, ele continua.
  await openDelete();
  await expect(confirmation).toBeVisible();
  await expect(confirmation.getByRole("button", { name: fill(playground.editor.deleteYes, { name }), exact: true })).toBeVisible();
  await confirmation.getByRole("button", { name: common.actions.cancel, exact: true }).click();
  await expect(confirmation).toHaveCount(0);
  await page.reload();
  await expect(scenarioSelect(page).getByRole("option", { name, exact: true })).toHaveCount(1);

  // Apagar confirmando: ele some, também depois de recarregar.
  await openDelete();
  await confirmation.getByRole("button", { name: fill(playground.editor.deleteYes, { name }), exact: true }).click();
  await expect(scenarioSelect(page).getByRole("option", { name, exact: true })).toHaveCount(0);
  await page.reload();
  await expect(scenarioSelect(page)).toBeVisible();
  await expect(scenarioSelect(page).getByRole("option", { name, exact: true })).toHaveCount(0);
});
