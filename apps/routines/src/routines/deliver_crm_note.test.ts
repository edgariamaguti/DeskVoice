import { describe, expect, it } from "vitest";
import { noteBody } from "./deliver_crm_note";

const t0 = new Date("2026-12-19T14:05:00Z");
const quando = "2026-12-19 14:05 UTC";
const base = { direction: "inbound" as const, started_at: t0, ended_at: new Date(t0.getTime() + 125_000), summary: "Pediu orçamento de pintura externa." };

describe("noteBody: a origem da ligação na nota do CRM (#801, fatia 3)", () => {
  it("número com nome: a linha da origem vem logo abaixo do cabeçalho, no idioma do agente", () => {
    expect(noteBody({ ...base, language: "pt-BR", source_label: "Perfil do Google" })).toBe(
      `Ligação pelo DeskVoice · recebida · ${quando} · 2 min\nLigou para: Perfil do Google\n\nPediu orçamento de pintura externa.`,
    );
    expect(noteBody({ ...base, language: "en", source_label: "Google profile" })).toBe(
      `DeskVoice call · inbound · ${quando} · 2 min\nCalled: Google profile\n\nPediu orçamento de pintura externa.`,
    );
    expect(noteBody({ ...base, language: "es", source_label: "Anuncio" })).toBe(
      `Llamada por DeskVoice · recibida · ${quando} · 2 min\nLlamó a: Anuncio\n\nPediu orçamento de pintura externa.`,
    );
  });

  it("número sem nome: a nota fica como antes, sem linha da origem", () => {
    const sem = `Ligação pelo DeskVoice · recebida · ${quando} · 2 min\n\nPediu orçamento de pintura externa.`;
    expect(noteBody({ ...base, language: "pt-BR", source_label: null })).toBe(sem);
    expect(noteBody({ ...base, language: "pt-BR" })).toBe(sem);
    expect(noteBody({ ...base, language: "pt-BR", source_label: "   " })).toBe(sem);
  });
});
