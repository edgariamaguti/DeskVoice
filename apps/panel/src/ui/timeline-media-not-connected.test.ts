import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import en from "../i18n/en/timeline";
import es from "../i18n/es/timeline";
import { LocaleProvider } from "../i18n/provider";
import ptBR from "../i18n/pt-BR/timeline";
import type { CallEvent } from "./types";
import { Timeline } from "./timeline";

/** A ligação pelo WhatsApp atendida em que a mídia nunca conectou, como `whatsapp-calls.ts` a grava (DESA-666, #761). */
const events = [
  { id: "1", kind: "media_not_connected", at: "2026-12-01T12:00:25.000Z", payload: { channel: "whatsapp", messages: 0, samples: 0 } },
  { id: "2", kind: "call_ended", at: "2026-12-01T12:00:25.500Z", payload: { status: "completed", reason: "caller_hangup", costCents: 1, seconds: 25 } },
] as CallEvent[];

const visible = (locale: "pt-BR" | "en" | "es"): string =>
  renderToStaticMarkup(createElement(LocaleProvider, { locale, children: createElement(Timeline, { events, live: false, agentName: "Ana" }) }))
    .replace(/<[^>]+>/g, " ")
    .replace(/&#x27;/g, "'");

describe("linha do tempo: a ligação pelo WhatsApp atendida em que o áudio nunca conectou", () => {
  it("o evento tem frase própria nos três idiomas, e nunca o nome cru", () => {
    for (const [locale, dict] of [["pt-BR", ptBR], ["en", en], ["es", es]] as const) {
      const html = visible(locale);
      expect(html).toContain(dict.events.media_not_connected);
      expect(html).not.toContain("media_not_connected");
      expect(html).not.toContain(dict.events.unknown);
    }
  });
});
