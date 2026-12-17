import { describeAccountForGrant } from "@deskvoice/core";
import { z } from "zod";
import { ApiError } from "../../../../../../server/context";
import { handleInstallation } from "../../handle";

const query = z.string().trim().toLowerCase().max(320).pipe(z.email());

/**
 * O cartão da conta que vai para a lista: quando foi criada, de qual organização veio e de quais
 * participa. Não grava nada. Quem põe a conta na lista confirma digitando o nome da origem, e a
 * conferência fica no `POST` da lista.
 */
export const GET = handleInstallation({ support: false }, async ({ url, deps }) => {
  const email = query.safeParse(url.searchParams.get("email") ?? "");
  if (!email.success) throw new ApiError(400, "validation_error", "email: invalid e-mail");
  const account = await describeAccountForGrant(deps.db, email.data);
  if (!account) throw new ApiError(404, "email_not_found", "No account on this installation uses this e-mail.");
  return { email: account.email, createdAt: account.createdAt, alreadyAdmin: account.alreadyAdmin, origin: account.origin ? { name: account.origin.name } : null, originLost: account.originLost, organizations: account.organizations };
});
