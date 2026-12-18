import { inAllowedList, inboundSeenOf, recentInboundSeen } from "@deskvoice/core/inbound-seen";
import type { Trunk } from "./types";

/**
 * O motivo gravado da última falha da linha, para a tela mostrar sem pedir um teste. Inclui a
 * linha que o processo de voz deixou de fora da configuração: ela fica "Com falha", e o motivo
 * diz o que corrigir.
 */
export function trunkFailure(trunk: Pick<Trunk, "status" | "lastError"> | null): string | null {
  if (trunk === null || (trunk.status !== "fail" && trunk.status !== "warn")) return null;
  return trunk.lastError || null;
}

/**
 * Os começos do aviso da linha por registro cujo nome nunca resolveu (`EMPTY_ALLOWED` e
 * `ONLY_EXTRAS` em `apps/voice/src/trunks.ts`; os dois lugares mudam juntos). A tela os reconhece
 * para dizer o mesmo no idioma de quem usa.
 */
const REFUSES_UNTIL_NAME = "The exchange refuses this line's calls until the name";
const ONLY_EXTRAS_UNTIL_NAME = "Until the name";

/** O que a caixa "Aceita ligações de" mostra: as chaves do dicionário da linha, escolhidas aqui. */
export interface AllowedView {
  /** A lista de endereços, ou a frase no lugar dela quando a lista está vazia. */
  value: "list" | "allowedNone";
  /** Se a tela diz que a central recusa os outros endereços. */
  others: boolean;
  /** O aviso da linha por registro cujo nome nunca resolveu (contrato 8), traduzido. */
  warning: null | "nameRefusesAll" | "nameOnlyExtras";
}

/**
 * Uma frase só, e verdadeira sobre o que a central faz agora (R14). O filtro vale para toda linha
 * (contrato 11): a lista é tudo o que a central aceita da linha, e lista vazia quer dizer que ela
 * recusa tudo (a linha ainda não aplicada, a deixada de fora e a por registro cujo nome nunca
 * resolveu e que não tem Endereços extras). A linha cujo nome nunca resolveu e que tem extras
 * mostra só os extras, que é o que a central aceita dela (contrato 8); o aviso diz por quê.
 *
 * O aviso vem de `inboundWarning` (a coluna `trunks.inbound_warning`, que só o processo de voz grava
 * ao calcular o conjunto), e não da saúde da linha: vale com qualquer `status`, também a linha
 * `fail` (o provedor não responde) e a recém-recarregada.
 *
 * | lista         | `inboundWarning`                   | valor       | outros | aviso          |
 * |---------------|------------------------------------|-------------|--------|----------------|
 * | com endereços | nenhum ou outro                    | list        | sim    | nenhum         |
 * | com endereços | só os extras até o nome resolver   | list        | sim    | nameOnlyExtras |
 * | vazia         | nenhum ou outro                    | allowedNone | não    | nenhum         |
 * | vazia         | recusa tudo até o nome resolver    | allowedNone | não    | nameRefusesAll |
 */
export function allowedView(trunk: Pick<Trunk, "inboundWarning" | "inboundAllowed">): AllowedView {
  const listed = (trunk.inboundAllowed ?? []).length > 0;
  const inboundWarning = trunk.inboundWarning ?? "";
  const warning = !listed && inboundWarning.startsWith(REFUSES_UNTIL_NAME) ? "nameRefusesAll" : listed && inboundWarning.startsWith(ONLY_EXTRAS_UNTIL_NAME) ? "nameOnlyExtras" : null;
  return listed ? { value: "list", others: true, warning } : { value: "allowedNone", others: false, warning };
}

/** Os blocos "Ligações recebidas" e "Ligações recusadas pelo filtro" (últimos 30 dias, por endereço) da linha por registro. */
export interface SeenView {
  /** Da ligação mais recente para a mais antiga, cada endereço marcado na lista do filtro ou fora dela. */
  rows: Array<{ address: string; calls: number; at: string; inList: boolean }>;
}

/**
 * Uma das duas listas de endereços da linha por registro (`inboundSeen` ou `inboundRefused`, com a
 * mesma forma), dos últimos 30 dias, cada endereço conferido contra a lista que o filtro aceita
 * (`inboundAllowed`). A linha por IP não mostra nenhuma das duas.
 */
function addressesView(trunk: Pick<Trunk, "authMode" | "inboundAllowed">, addresses: unknown, now: Date): SeenView | null {
  if (trunk.authMode !== "register") return null;
  const allowed = trunk.inboundAllowed ?? [];
  return { rows: recentInboundSeen(inboundSeenOf(addresses), now).map((entry) => ({ ...entry, inList: inAllowedList(entry.address, allowed) })) };
}

/**
 * De onde vieram as ligações da linha por registro nos últimos 30 dias, cada endereço conferido
 * contra a lista que o filtro aceita (`inboundAllowed`). Nenhum endereço entra na lista sozinho:
 * quem confirma com a operadora e inclui em Endereços extras é o operador.
 */
export function seenView(trunk: Pick<Trunk, "authMode" | "inboundAllowed" | "inboundSeen">, now: Date): SeenView | null {
  return addressesView(trunk, trunk.inboundSeen, now);
}

/**
 * De onde vieram as ligações que o filtro da linha por registro recusou nos últimos 30 dias. O
 * endereço que o operador incluiu em Endereços extras depois da recusa aparece "já está na lista".
 * Também aqui nenhum endereço entra na lista sozinho.
 */
export function refusedView(trunk: Pick<Trunk, "authMode" | "inboundAllowed" | "inboundRefused">, now: Date): SeenView | null {
  return addressesView(trunk, trunk.inboundRefused, now);
}
