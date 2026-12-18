/** O rascunho do formulário que cadastra um número na tela de Linha. */
export interface NewNumberDraft {
  number: string;
  trunkId: string;
  agentId: string;
  /** O nome de origem (issue 801), como "Perfil do Google". Em branco: o número fica sem nome. */
  sourceLabel: string;
}

export const EMPTY_NEW_NUMBER: NewNumberDraft = { number: "", trunkId: "", agentId: "", sourceLabel: "" };

/**
 * O corpo do `POST /phone-numbers`. A linha vem à parte porque a tela usa a primeira da lista quando
 * ninguém escolheu. O nome de origem vai como foi digitado: a API tira os espaços das pontas e grava
 * o branco como sem nome, a mesma regra da correção do número.
 */
export function newNumberBody(draft: NewNumberDraft, trunkId: string): { number: string; trunkId: string; agentId: string | null; sourceLabel: string } {
  return { number: draft.number, trunkId, agentId: draft.agentId || null, sourceLabel: draft.sourceLabel };
}
