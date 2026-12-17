import { describe, expect, it } from "vitest";
import { z } from "zod";
import { defineTool } from "./define-tool";
import { runTool, WITHHELD_MESSAGE } from "./run-tool";
import transferToHuman from "./tools/transfer_to_human";
import type { ToolContext } from "./types";

const AGORA = new Date("2026-12-17T12:00:00-03:00");

/** Um contexto sem banco: guarda cada evento gravado e recusa qualquer outra consulta. */
function contexto(withholdEffects?: boolean): ToolContext & { events: { kind: string; payload: Record<string, unknown> }[] } {
  const events: { kind: string; payload: Record<string, unknown> }[] = [];
  const semBanco = async (): Promise<never> => {
    throw new Error("o runTool só grava eventos neste teste");
  };
  const one = async <T>(sql: string, params?: unknown[]): Promise<T | null> => {
    if (!sql.startsWith("insert into call_events")) return semBanco();
    events.push({ kind: String(params?.[2]), payload: JSON.parse(String(params?.[3])) as Record<string, unknown> });
    return { id: String(events.length) } as T;
  };
  return {
    organizationId: "org-1",
    callId: "call-1",
    agentId: "agent-1",
    language: "pt-BR",
    ...(withholdEffects !== undefined && { withholdEffects }),
    q: { organizationId: "org-1", many: semBanco, one, exec: semBanco },
    clock: { now: () => AGORA },
    telephony: { canTransfer: false, transfer: async () => undefined, hangup: async () => undefined, pauseRecording: async () => "not_recording" },
    say: () => undefined,
    waitForApproval: async () => "denied",
    events,
  };
}

function ferramentaDeFora() {
  const calls: unknown[] = [];
  const tool = defineTool({
    name: "teste_fora",
    description: "Ferramenta de teste que escreve fora",
    inputSchema: z.object({ texto: z.string() }),
    effect: "outside",
    async run(input) {
      calls.push(input);
      return { ok: true, message: "enviado" };
    },
  });
  return { tool, calls };
}

describe("runTool na sessão sem efeitos reais", () => {
  it("segura a ferramenta que escreve fora: não roda, responde anotado e marca withheld no tool_result", async () => {
    const { tool, calls } = ferramentaDeFora();
    const ctx = contexto(true);

    const result = await runTool(tool, { texto: "oi" }, ctx);

    expect(calls).toEqual([]);
    expect(result).toEqual({ ok: true, withheld: true, message: WITHHELD_MESSAGE });
    expect(ctx.events.map((event) => event.kind)).toEqual(["tool_called", "tool_result"]);
    expect(ctx.events[1]?.payload).toMatchObject({ name: "teste_fora", ok: true, withheld: true });
  });

  it("argumento inválido continua sendo erro de argumento, não um anotado", async () => {
    const { tool, calls } = ferramentaDeFora();
    const ctx = contexto(true);

    const result = await runTool(tool, { texto: 7 }, ctx);

    expect(calls).toEqual([]);
    expect(result.ok).toBe(false);
    expect(result.withheld).toBeUndefined();
    expect(result.message).toContain("Argumentos inválidos para teste_fora");
    expect(ctx.events[1]?.payload).not.toHaveProperty("withheld");
  });

  it("sem withholdEffects, a ferramenta roda como sempre", async () => {
    for (const ctx of [contexto(), contexto(false)]) {
      const { tool, calls } = ferramentaDeFora();

      const result = await runTool(tool, { texto: "oi" }, ctx);

      expect(calls).toEqual([{ texto: "oi" }]);
      expect(result).toEqual({ ok: true, message: "enviado" });
      expect(ctx.events[1]?.payload).not.toHaveProperty("withheld");
    }
  });

  it("segura a transferência a um humano: a ligação não é passada adiante e o tool_result marca withheld", async () => {
    const ctx = contexto(true);

    const result = await runTool(transferToHuman, { reason: "Pediu um atendente.", summary: "Ricardo quer falar com alguém sobre o plano." }, ctx);

    expect(transferToHuman.effect).toBe("outside");
    expect(result).toEqual({ ok: true, withheld: true, message: WITHHELD_MESSAGE });
    expect(ctx.events.map((event) => event.kind)).toEqual(["tool_called", "tool_result"]);
    expect(ctx.events[1]?.payload).toMatchObject({ name: "transfer_to_human", ok: true, withheld: true });
  });
});
