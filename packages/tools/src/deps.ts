import { loadConfig } from "@deskvoice/core";
import type { AgendaClient } from "./connectors/agenda";
import type { WhatsAppDeps } from "./connectors/whatsapp";

/** O que uma ferramenta que fala com a rede recebe de fora; em teste, tudo falso. */
export interface ToolDeps extends WhatsAppDeps {
  /** Chave que decifra os segredos de `settings`. Padrão: a da configuração do processo. */
  secretKey?: () => Buffer;
  /**
   * Cliente da agenda para o teste. Na ligação, o cliente é o da organização (`ToolContext.agenda`,
   * resolvido pela sessão com `loadOrgAgenda`), e este fica vazio. Sem nenhum dos dois, as ferramentas
   * de agenda recusam em voz alta e nada é gravado.
   */
  agenda?: AgendaClient;
}

export const configSecretKey = (): Buffer => loadConfig(process.env).secretKey;
