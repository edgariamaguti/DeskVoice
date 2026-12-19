import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import en from "../i18n/en/timeline";
import es from "../i18n/es/timeline";
import { LocaleProvider } from "../i18n/provider";
import ptBR from "../i18n/pt-BR/timeline";
import type { CallEvent } from "./types";
import { Timeline } from "./timeline";

/** A prova da autorização, como `receiveCrmCallRequest` a grava na ligação pedida pelo CRM (#330). */
const requested = {
  id: "1",
  kind: "crm_call_requested",
  at: "2026-12-19T12:00:00.000Z",
  payload: { requestId: "r-1", consentField: "sms_consent", consentValue: "true", consentVersionField: "consent_text_version", consentVersion: "v3" },
} as CallEvent;

const fill = (template: string, values: Record<string, string>): string => template.replace(/\{(\w+)\}/g, (_, key: string) => values[key] ?? "");

const visible = (locale: "pt-BR" | "en" | "es", events: CallEvent[]): string =>
  renderToStaticMarkup(createElement(LocaleProvider, { locale, children: createElement(Timeline, { events, live: false, agentName: "Ana" }) }))
    .replace(/<[^>]+>/g, " ")
    .replace(/&#x27;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, "&");

describe("linha do tempo: a ligação pedida pelo CRM (issue 330)", () => {
  it("mostra o campo e o valor da autorização e a versão do texto aceito, nos três idiomas", () => {
    for (const [locale, dict] of [["pt-BR", ptBR], ["en", en], ["es", es]] as const) {
      const html = visible(locale, [requested]);
      expect(html).toContain(dict.events.crm_call_requested);
      expect(html).toContain(fill(dict.events.crm_call_requested_consent, { field: "sms_consent", value: "true" }));
      expect(html).toContain(fill(dict.events.crm_call_requested_version, { field: "consent_text_version", version: "v3" }));
      expect(html).not.toContain(dict.events.unknown);
      expect(html).not.toContain("crm_call_requested");
    }
  });
});
