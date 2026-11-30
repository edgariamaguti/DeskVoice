import { handle } from "../../../../../server/context";
import { deskcommIntegration, disableDeskcommKey, issueDeskcommKey } from "../../../../../server/integration-keys";

/** A chave do pedido de ligação do DeskcommCRM. Do segredo, nada; o endereço que a automação chama. */
export const GET = handle({ configure: true }, ({ q, deps }) => deskcommIntegration(q, deps));

/** Cria ou troca a chave. O segredo aparece nesta resposta e em nenhuma outra. */
export const POST = handle({ configure: true, support: false }, ({ q, deps, session }) => issueDeskcommKey(q, deps, session));

/** Desliga a integração: todo pedido passa a ser recusado. */
export const DELETE = handle({ configure: true, support: false }, ({ q, deps, session }) => disableDeskcommKey(q, deps, session));
