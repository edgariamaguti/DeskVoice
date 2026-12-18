import { grantInstallationAdminBy, listInstallationAdmins } from "@deskvoice/core";
import { z } from "zod";
import { ApiError } from "../../../../../server/context";
import { handleInstallation } from "../handle";

/** Quem administra a instalação, e se a lista já é explícita. */
export const GET = handleInstallation({}, async ({ deps }) => listInstallationAdmins(deps.db));

const body = z.object({ email: z.string().trim().toLowerCase().max(320).pipe(z.email()), organization: z.string().trim().min(1).max(200) });

/**
 * Põe uma conta na lista, pelo e-mail. `organization` é o nome da organização de onde a conta veio,
 * digitado por quem põe: a conferência é aqui, e nunca na tela.
 */
export const POST = handleInstallation({ support: false, body }, async ({ body, accountId, deps }) => {
  const result = await grantInstallationAdminBy(deps.db, accountId, body.email, body.organization, deps.clock.now());
  if (result.ok) return result;
  switch (result.reason) {
    case "email_not_found":
      throw new ApiError(404, "email_not_found", "No account on this installation uses this e-mail.");
    case "already_granted":
      throw new ApiError(409, "already_granted", "This account already administers the installation.");
    case "no_organization":
      throw new ApiError(409, "no_organization", "This account belongs to no organization.");
    case "origin_unknown":
      throw new ApiError(409, "origin_unknown", "The organization this account was created in no longer exists, or the account left it. Nothing was changed.");
    case "organization_mismatch":
      throw new ApiError(409, "organization_mismatch", "The organization does not match the one this account came from. Nothing was changed.", { origin: result.origin.name });
  }
});
