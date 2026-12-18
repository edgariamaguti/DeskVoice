import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import en from "../i18n/en/timeline";
import es from "../i18n/es/timeline";
import { LocaleProvider } from "../i18n/provider";
import ptBR from "../i18n/pt-BR/timeline";
import type { CallEvent } from "./types";
import { Timeline } from "./timeline";

/** Os desfechos do aviso ao CRM da ligação feita não atendida, como `deliver_crm_unanswered` os grava. */
const event = (kind: string, payload: Record<string, unknown>): CallEvent => ({ id: `${kind}-${JSON.stringify(payload)}`, kind, at: "2026-12-18T12:00:00.000Z", payload }) as CallEvent;

const fill = (template: string, values: Record<string, string>): string => template.replace(/\{(\w+)\}/g, (_, key: string) => values[key] ?? "");

const visible = (locale: "pt-BR" | "en" | "es", events: CallEvent[]): string =>
  renderToStaticMarkup(createElement(LocaleProvider, { locale, children: createElement(Timeline, { events, live: false, agentName: "Ana" }) }))
    .replace(/<[^>]+>/g, " ")
    .replace(/&#x27;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, "&");

const DICTS = [["pt-BR", ptBR], ["en", en], ["es", es]] as const;
const must = (table: Record<string, string>, code: string): string => {
  const text = table[code];
  if (text === undefined) throw new Error(`falta ${code} no dicionário`);
  return text;
};

describe("linha do tempo: o aviso ao CRM da ligação feita não atendida (issue 769)", () => {
  it("cada desfecho de sucesso tem frase própria nos três idiomas", () => {
    const cases: [Record<string, unknown>, string][] = [
      [{ outcome: "published", status: 200, attempt: 1 }, "published"],
      [{ outcome: "already_published", status: 200, attempt: 1 }, "already_published"],
      [{ outcome: "not_published", status: 200, attempt: 1, reason: "contact_blocked" }, "contact_blocked"],
      [{ outcome: "not_published", status: 200, attempt: 1, reason: "contact_personal" }, "contact_personal"],
    ];
    for (const [locale, dict] of DICTS) {
      for (const [payload, key] of cases) {
        const html = visible(locale, [event("crm_unanswered_sent", payload)]);
        expect(html).toContain(fill(must(dict.events.crm_unanswered_sent, key), { status: "200" }));
        expect(html).not.toContain(dict.events.unknown);
      }
    }
  });

  it("cada motivo de falha tem frase, e só a falha que repete fala de tentativa", () => {
    const codes = ["no_contact", "rate_limited", "http", "timeout", "unreachable", "erased", "no_number"];
    for (const [locale, dict] of DICTS) {
      for (const code of codes) {
        const html = visible(locale, [event("crm_unanswered_failed", { reason: code, status: 404, attempt: 1, retrying: false })]);
        expect(html).toContain(dict.events.crm_unanswered_failed);
        expect(html).toContain(fill(must(dict.events.crm_unanswered_failed_reasons, code), { status: "404" }));
        expect(html).not.toContain("crm_unanswered_failed");
      }
      expect(visible(locale, [event("crm_unanswered_failed", { reason: "http", status: 503, attempt: 1, retrying: true })])).toContain(fill(dict.events.crm_unanswered_failed_retrying, { attempt: "1" }));
      expect(visible(locale, [event("crm_unanswered_failed", { reason: "http", status: 503, attempt: 5, retrying: false })])).toContain(fill(dict.events.crm_unanswered_failed_gave_up, { attempt: "5" }));
      expect(visible(locale, [event("crm_unanswered_failed", { reason: "no_contact", status: 404, attempt: 1, retrying: false })])).not.toContain(fill(dict.events.crm_unanswered_failed_gave_up, { attempt: "1" }));
    }
  });

  it("o conector que deixou de ser o do CRM: frase própria, sem o título de falha", () => {
    for (const [locale, dict] of DICTS) {
      const html = visible(locale, [event("crm_unanswered_skipped", { reason: "no_crm" })]);
      expect(html).toContain(dict.events.crm_unanswered_skipped);
      expect(html).not.toContain(dict.events.crm_unanswered_failed);
    }
  });
});
