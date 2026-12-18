import { serverDeps } from "../../../../../../server/context";
import { receiveCrmCallRequest } from "../../../../../../server/crm-call-request";

/**
 * A entrada do pedido de ligação do DeskcommCRM (issue #330). Não usa `handle`: quem chama é a
 * automação do CRM, sem sessão, e a credencial é a assinatura do corpo cru, que precisa ser lido como
 * texto antes de qualquer parse. A regra mora em `server/crm-call-request.ts`.
 */
export const dynamic = "force-dynamic";

const NO_STORE = { "cache-control": "no-store" } as const;

export async function POST(request: Request, context: { params: Promise<{ organizationId: string }> }): Promise<Response> {
  const { organizationId } = await context.params;
  try {
    const result = await receiveCrmCallRequest(serverDeps(), organizationId, request.headers, await request.text());
    return Response.json(result.body, { status: result.status, headers: NO_STORE });
  } catch (error) {
    process.stderr.write(`[panel] unexpected error in the CRM call request: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n`);
    return Response.json({ code: "internal_error", message: "The request could not be handled." }, { status: 500, headers: NO_STORE });
  }
}
