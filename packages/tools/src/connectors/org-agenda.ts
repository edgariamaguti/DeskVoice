import { WHATSAPP_CONNECTOR_KEY, type Clock, type OrgQuery } from "@deskvoice/core";
import type { McpNet } from "../mcp/client";
import { readSetting } from "../settings";
import type { AgendaClient } from "./agenda";
import { createDeskcommAgendaClient } from "./deskcomm-agenda";
import { loadWhatsAppConnector } from "./whatsapp";

// A rota de Saúde separa o token que não abre de outras falhas ao carregar a agenda.
export { ConnectorTokenUnreadableError } from "./whatsapp";

/**
 * A agenda de uma organização, resolvida pela configuração dela (fatia 1b da #330, regra 1 da resposta
 * de desenho de 24/11/2026; decisão [`0022`](../../../../docs/decisions/0022-conector-com-o-deskcomm-pelo-mcp.md)).
 *
 * Quem liga a agenda é o conector `deskcomm` com o endereço do CRM (`crmUrl`), o mesmo que a tela do
 * conector grava desde o #601: o endereço e o token já estão lá, e o token não ganha cópia. Sem
 * `crmUrl`, ou com outro conector, a organização não tem agenda, e nada muda para ela.
 *
 * O cliente é da organização, e não do processo: a sessão o resolve pelo `OrgQuery` da ligação, e o
 * de uma organização nunca atende a ligação de outra.
 */

/**
 * A organização de `q` tem a agenda do CRM ligada? Lê o que está gravado, sem abrir o token: serve à
 * tela, que só precisa saber se as ferramentas de agenda podem ser marcadas.
 */
export async function hasOrgAgenda(q: OrgQuery): Promise<boolean> {
  const value = await readSetting(q, WHATSAPP_CONNECTOR_KEY);
  if (typeof value !== "object" || value === null) return false;
  const stored = value as { type?: unknown; crmUrl?: unknown };
  return stored.type === "deskcomm" && typeof stored.crmUrl === "string" && stored.crmUrl !== "";
}

export interface OrgAgendaDeps {
  clock: Clock;
  /** A rede do cliente; em teste, falsa. Padrão: a de verdade, pelo `safeFetch`. */
  net?: McpNet;
}

/**
 * O cliente da agenda da organização de `q`, ou `null` se ela não ligou a agenda. Configuração
 * malformada ou token que não abre é erro: quem chama decide (a sessão registra e segue sem agenda).
 */
export async function loadOrgAgenda(q: OrgQuery, secretKey: Buffer, deps: OrgAgendaDeps): Promise<AgendaClient | null> {
  const connector = await loadWhatsAppConnector(q, secretKey);
  if (connector === null || connector.type !== "deskcomm" || !connector.crmUrl) return null;
  return createDeskcommAgendaClient(
    { baseUrl: connector.crmUrl, token: connector.token, ...(connector.channelSessionId !== undefined && { channelSessionId: connector.channelSessionId }) },
    { clock: deps.clock, ...(deps.net !== undefined && { net: deps.net }) },
  );
}
