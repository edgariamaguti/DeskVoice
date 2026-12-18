import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import en from "../i18n/en/timeline";
import es from "../i18n/es/timeline";
import { LocaleProvider } from "../i18n/provider";
import ptBR from "../i18n/pt-BR/timeline";
import type { CallEvent } from "./types";
import { Timeline } from "./timeline";

/** O começo da ligação recebida, como a sessão o grava: `source` só quando o número tinha nome (issue 801). */
const started = (payload: Record<string, unknown>): CallEvent =>
  ({ id: "1", kind: "call_started", at: "2026-12-18T12:00:00.000Z", payload: { direction: "inbound", from: "+5531999998888", to: "+553133334444", ...payload } }) as CallEvent;

const fill = (template: string, values: Record<string, string>): string => template.replace(/\{(\w+)\}/g, (_, key: string) => values[key] ?? "");

const visible = (locale: "pt-BR" | "en" | "es", events: CallEvent[]): string =>
  renderToStaticMarkup(createElement(LocaleProvider, { locale, children: createElement(Timeline, { events, live: false, agentName: "Ana" }) }))
    .replace(/<[^>]+>/g, " ")
    .replace(/&#x27;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, "&");

const DICTS = [["pt-BR", ptBR], ["en", en], ["es", es]] as const;

describe("linha do tempo: de onde veio a ligação (issue 801)", () => {
  it("com o nome do número, o começo da ligação diz a origem, nos três idiomas", () => {
    for (const [locale, dict] of DICTS) {
      const html = visible(locale, [started({ source: "Perfil do Google" })]);
      expect(html).toContain(dict.events.call_started);
      expect(html).toContain(fill(dict.events.call_started_source, { source: "Perfil do Google" }));
    }
  });

  it("sem nome, a frase é a de antes, sem rótulo de origem", () => {
    for (const [locale, dict] of DICTS) {
      const html = visible(locale, [started({})]);
      expect(html).toContain(dict.events.call_started);
      expect(html).not.toContain(fill(dict.events.call_started_source, { source: "" }).trim());
    }
  });
});
