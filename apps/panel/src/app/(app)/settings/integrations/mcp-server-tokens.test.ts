// Os tokens do DeskVoice como servidor MCP: a revogação nomeia o token, revogado fica na lista
// marcado, a sessão de suporte vê os botões desativados, e o valor criado vem com o aviso de que
// não aparece de novo.
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import en from "../../../../i18n/en/mcp";
import es from "../../../../i18n/es/mcp";
import { LocaleProvider } from "../../../../i18n/provider";
import ptBR from "../../../../i18n/pt-BR/mcp";
import type { ServerTokenView } from "../../../../server/mcp-server-tokens";
import { McpServerTokenCreated, McpServerTokenRow } from "./mcp-server-tokens";

const LOCALES = [["pt-BR", ptBR], ["en", en], ["es", es]] as const;
type Locale = (typeof LOCALES)[number][0];

const token: ServerTokenView = {
  id: "7c0f8f5e-0000-4000-8000-000000000001",
  name: "ERP da loja",
  scopes: ["read"],
  createdAt: "2026-12-10T12:00:00.000Z",
  lastUsedAt: null,
  revokedAt: null,
};
const revoked: ServerTokenView = { ...token, lastUsedAt: "2026-12-10T13:00:00.000Z", revokedAt: "2026-12-10T14:00:00.000Z" };

const fill = (template: string, values: Record<string, string>): string => template.replace(/\{(\w+)\}/g, (_, key: string) => values[key] ?? "");
const text = (html: string): string => html.replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, "&");
const noop = (): void => undefined;

const row = (locale: Locale, view: ServerTokenView, options: { support?: boolean; confirming?: boolean } = {}): string =>
  renderToStaticMarkup(
    createElement(LocaleProvider, {
      locale,
      children: createElement(McpServerTokenRow, { token: view, support: options.support ?? false, confirming: options.confirming ?? false, busy: false, error: "", onAsk: noop, onCancel: noop, onRevoke: noop }),
    }),
  );

/** O `<button>` cujo texto é `label`, para ler se está desativado. */
const button = (html: string, label: string): string | undefined => [...html.matchAll(/<button[^>]*>.*?<\/button>/g)].map((match) => match[0]).find((tag) => text(tag).trim() === label);

describe("a tela dos tokens do servidor MCP", () => {
  it("a confirmação de revogar nomeia o token, nos três idiomas", () => {
    for (const [locale, dict] of LOCALES) {
      const html = row(locale, token, { confirming: true });
      expect(text(html)).toContain(fill(dict.serverTokens.revokeTitle, { name: token.name }));
      expect(button(html, fill(dict.serverTokens.revokeYes, { name: token.name }))).toBeDefined();
      expect(button(html, dict.cancel)).toBeDefined();
    }
  });

  it("o botão de revogar só abre a confirmação: sem pedir, não há botão que revogue", () => {
    const html = row("pt-BR", token);
    expect(button(html, ptBR.serverTokens.revoke)).toBeDefined();
    expect(text(html)).not.toContain(fill(ptBR.serverTokens.revokeTitle, { name: token.name }));
  });

  it("revogado continua na lista, marcado, e não oferece revogar de novo", () => {
    const html = text(row("pt-BR", revoked));
    expect(html).toContain(token.name);
    expect(html).toContain(ptBR.serverTokens.revoked);
    expect(html).not.toContain(ptBR.serverTokens.active);
    expect(button(row("pt-BR", revoked), ptBR.serverTokens.revoke)).toBeUndefined();
    expect(text(row("pt-BR", token))).toContain(ptBR.serverTokens.neverUsed);
  });

  it("na sessão de suporte os botões de revogar ficam desativados", () => {
    expect(button(row("pt-BR", token, { support: true }), ptBR.serverTokens.revoke)).toContain('disabled=""');
    expect(button(row("pt-BR", token, { support: true, confirming: true }), fill(ptBR.serverTokens.revokeYes, { name: token.name }))).toContain('disabled=""');
    expect(button(row("pt-BR", token), ptBR.serverTokens.revoke)).not.toContain('disabled=""');
  });

  it("o token criado aparece com o valor e o aviso de que não aparece de novo", () => {
    for (const [locale, dict] of LOCALES) {
      const html = renderToStaticMarkup(
        createElement(LocaleProvider, {
          locale,
          children: createElement(McpServerTokenCreated, { created: { ...token, token: "dvm_valor-de-exemplo" }, onDone: noop }),
        }),
      );
      expect(html).toContain('value="dvm_valor-de-exemplo"');
      expect(text(html)).toContain(dict.serverTokens.createdBody);
      expect(button(html, dict.serverTokens.copy)).toBeDefined();
    }
  });
});
