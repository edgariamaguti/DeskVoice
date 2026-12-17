import { toE164 } from "@deskvoice/core";
import type { ToolContext } from "./types";

/**
 * Quem está na linha: o número do registro da ligação (quem ligou, na recebida; quem foi chamado, na
 * feita), em E.164. Nunca um argumento do modelo. O que não se normaliza (número oculto, o `@lid` da
 * ligação pelo WhatsApp) volta `null`.
 */
export async function callerOf(ctx: ToolContext): Promise<string | null> {
  const call = await ctx.q.one<{ direction: "inbound" | "outbound"; from_e164: string | null; to_e164: string | null }>(
    "select direction, from_e164, to_e164 from calls where id = $1",
    [ctx.callId],
  );
  const raw = call === null ? null : call.direction === "inbound" ? call.from_e164 : call.to_e164;
  return raw === null ? null : toE164(raw);
}
