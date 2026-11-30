import { handlePublic } from "../../../../../../../server/context";
import { receiveCallRequest } from "../../../../../../../server/integration-keys";

/**
 * Pública: quem chama é a automação `call_webhook` do DeskcommCRM, sem sessão. Quem autoriza é a
 * assinatura do envio, conferida contra a chave do `id` (registro 0023).
 */
export const POST = handlePublic({}, ({ request, deps, params }) => receiveCallRequest(request, deps, params.id ?? ""));
