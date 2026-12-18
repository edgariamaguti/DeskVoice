import { z } from "zod";
import { safeFetch, SafeFetchTimeoutError, type SafeFetchOptions } from "../net/safe-fetch";
import type { WhatsAppConnector } from "./whatsapp";

/**
 * Conta ao DeskcommCRM que a ligação feita pelo agente terminou sem atendimento (issue 769).
 *
 * Um pedido, com o token `dsk_` (`mcp:write`) do conector: `POST /api/v1/voice/ligacao-feita-nao-atendida`
 * com `{ phone_e164, call_id, ended_at }`. O CRM acha o contato pelo número e publica o gatilho de
 * automação "Quando uma ligação feita não for atendida", com o que a organização manda o "tentamos
 * te ligar" por mensagem, abre tarefa ou move o negócio. O CRM não cria contato: número que ele não
 * conhece responde 404 e nada é publicado. Contato bloqueado ou pessoal responde 200 com
 * `publicado: false`.
 *
 * Ao contrário da nota (`deskcomm-note.ts`), este aviso tem chave: o CRM publica uma vez por
 * `call_id`, e a segunda chamada responde `ja_publicado: true`. Por isso toda falha que pode passar
 * repete, inclusive o 5xx, o prazo esgotado e a conexão cortada: repetir nunca dispara a automação
 * duas vezes.
 */

/**
 * Por que o aviso não chegou:
 * - `no_crm`: o conector não é o `deskcomm` com o endereço do CRM. Nada é enviado;
 * - `no_contact`: o CRM não tem contato com o número (404). Nada foi publicado;
 * - `rate_limited`: o teto de escrita do token no CRM (429). Repete;
 * - `http`: o CRM respondeu com erro (o `status` vai junto). O 5xx repete;
 * - `timeout`: o CRM não respondeu no prazo. Repete;
 * - `unreachable`: o endereço não respondeu, ou a guarda de rede o recusou. Repete.
 */
export type UnansweredCallFailure = "no_crm" | "no_contact" | "rate_limited" | "http" | "timeout" | "unreachable";

export type UnansweredCallResult =
  /**
   * O CRM recebeu. `published`: o gatilho saiu agora; `already_published`: tinha saído antes, com o
   * mesmo `call_id`; `not_published`: o contato é bloqueado ou pessoal, e o CRM não publica para ele.
   */
  | { ok: true; status: number; outcome: "published" | "already_published" | "not_published"; reason?: "contact_blocked" | "contact_personal" }
  /** `retry`: o erro pode passar sozinho. Repetir é sempre seguro, pela chave do `call_id`. */
  | { ok: false; reason: UnansweredCallFailure; status?: number; retry: boolean };

const answered = z.looseObject({
  data: z.looseObject({
    publicado: z.boolean(),
    ja_publicado: z.boolean().optional(),
    motivo: z.enum(["contato_bloqueado", "contato_pessoal"]).optional(),
  }),
});

function outcomeOf(status: number, body: string): UnansweredCallResult {
  let parsed: z.infer<typeof answered> | null = null;
  try {
    const read = answered.safeParse(JSON.parse(body));
    parsed = read.success ? read.data : null;
  } catch {
    parsed = null;
  }
  // 2xx fora da forma: o CRM mudou o contrato, e repetir dá o mesmo.
  if (parsed === null) return { ok: false, reason: "http", status: 502, retry: false };
  const { data } = parsed;
  if (!data.publicado) {
    const reason = data.motivo === "contato_bloqueado" ? "contact_blocked" : data.motivo === "contato_pessoal" ? "contact_personal" : undefined;
    return { ok: true, status, outcome: "not_published", ...(reason !== undefined && { reason }) };
  }
  return { ok: true, status, outcome: data.ja_publicado === true ? "already_published" : "published" };
}

/** Avisa o CRM do conector que a ligação `callId` para `phoneE164` não foi atendida. Não lança. */
export async function postUnansweredCallToDeskcomm(
  connector: WhatsAppConnector | null,
  call: { phoneE164: string; callId: string; endedAt: Date },
  net: SafeFetchOptions = {},
): Promise<UnansweredCallResult> {
  if (connector === null || connector.type !== "deskcomm" || connector.crmUrl === undefined) return { ok: false, reason: "no_crm", retry: false };
  try {
    const response = await safeFetch(
      new URL("/api/v1/voice/ligacao-feita-nao-atendida", connector.crmUrl).toString(),
      {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${connector.token}` },
        body: JSON.stringify({ phone_e164: call.phoneE164, call_id: call.callId, ended_at: call.endedAt.toISOString() }),
      },
      { ...net, redirect: "error" },
    );
    if (response.ok) return outcomeOf(response.status, response.body);
    if (response.status === 404) return { ok: false, reason: "no_contact", status: response.status, retry: false };
    if (response.status === 429) return { ok: false, reason: "rate_limited", status: response.status, retry: true };
    // O 5xx pode passar, e repetir não publica duas vezes. O resto do 4xx é recusa: repetir dá o mesmo.
    return { ok: false, reason: "http", status: response.status, retry: response.status >= 500 };
  } catch (cause) {
    // Prazo, conexão cortada ou guarda de rede: o CRM pode ter publicado, e repetir não publica de novo.
    return { ok: false, reason: cause instanceof SafeFetchTimeoutError ? "timeout" : "unreachable", retry: true };
  }
}
