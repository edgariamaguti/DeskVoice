import { hasOrgAgenda } from "@deskvoice/tools/org-agenda";
import { handle } from "../../../../server/context";
import { listTools } from "../../../../server/pieces";

// As de agenda entram na lista quando a organização da sessão ligou a agenda do CRM (fatia 1b da issue 330).
export const GET = handle({}, async ({ q }) => listTools(await hasOrgAgenda(q)));
