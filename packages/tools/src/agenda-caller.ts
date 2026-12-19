import { toE164 } from "@deskvoice/core";
import type { ToolContext } from "./types";

/**
 * Ausente vale `false`: na ligação recebida, o agente não lê nem remarca compromissos pelo número exibido,
 * que pode ser forjado. Separada de `whatsapp.trust_caller_id`: lá o número forjado manda a mensagem para
 * a pessoa de verdade; aqui, a informação iria para quem forjou.
 */
export const AGENDA_TRUST_CALLER_ID_KEY = "agenda.trust_caller_id";

/**
 * Quem está na linha: o número do registro da ligação (quem ligou, na recebida; quem foi chamado, na
 * feita), em E.164, e se a ligação é recebida. Nunca um argumento do modelo. O que não se normaliza
 * (número oculto, o `@lid` da ligação pelo WhatsApp) volta `e164: null`.
 */
export async function callerLineOf(ctx: ToolContext): Promise<{ e164: string | null; inbound: boolean }> {
  const call = await ctx.q.one<{ direction: "inbound" | "outbound"; from_e164: string | null; to_e164: string | null }>(
    "select direction, from_e164, to_e164 from calls where id = $1",
    [ctx.callId],
  );
  const inbound = call?.direction !== "outbound";
  const raw = call === null ? null : inbound ? call.from_e164 : call.to_e164;
  return { e164: raw === null ? null : toE164(raw), inbound };
}

export async function callerOf(ctx: ToolContext): Promise<string | null> {
  return (await callerLineOf(ctx)).e164;
}
