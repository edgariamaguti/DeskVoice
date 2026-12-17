import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import {
  createDb,
  describeAccountForGrant,
  grantInstallationAdmin,
  loadConfig,
  systemClock,
  type AccountForGrant,
  type Clock,
  type Db,
  type GrantInstallationAdminResult,
  type TeamRole,
} from "@deskvoice/core";
import { z } from "zod";
import { cliArgs } from "./args";

const emailSchema = z.email("e-mail inválido");
const inputSchema = z.object({ email: emailSchema, organization: z.string().trim().min(1, "o nome da organização está vazio").max(200, "o nome da organização é longo demais") });

/**
 * Os códigos de saída, que `install/grant-installation-admin.sh` lê. 2 e 3 são os de antes da
 * confirmação da organização. 7: a organização em que a conta foi criada não existe mais, ou a conta
 * saiu dela, e nenhum nome confirma a origem.
 */
export const EXIT = { granted: 0, failed: 1, emailNotFound: 2, alreadyGranted: 3, organizationMismatch: 4, confirmationMissing: 5, noOrganization: 6, originUnknown: 7 } as const;

/**
 * Dá a uma conta a marca de quem administra a instalação (seção 3.2 do desenho do R8). É a saída
 * de emergência para quando ninguém mais administra.
 *
 * Só roda por linha de comando, na própria VPS: quem tem acesso ao servidor já é dono da
 * instalação, o mesmo raciocínio de `reset-password`. A marca só sai quando `organization` é o nome
 * da organização de onde a conta veio.
 */
export async function grantAdmin(db: Db, input: { email: string; organization: string }, clock: Clock = systemClock): Promise<GrantInstallationAdminResult> {
  const parsed = inputSchema.safeParse(input);
  if (!parsed.success) throw new Error(parsed.error.issues.map((issue) => issue.message).join("; "));
  return grantInstallationAdmin(db, parsed.data.email, parsed.data.organization, clock.now());
}

const ROLE: Record<TeamRole, string> = { owner: "dono", admin: "administrador", operator: "operador" };

/** `2026-03-01 15:00 UTC`: o comando roda no servidor, sem o fuso de quem lê. */
const when = (iso: string): string => `${iso.slice(0, 10)} ${iso.slice(11, 16)} UTC`;

/** O cartão da conta, em texto: quando foi criada, de onde veio e de quais organizações participa. */
export function accountCard(account: AccountForGrant): string {
  const lines = [`Conta ${account.email}`, `  Criada em ${when(account.createdAt)}`];
  if (account.origin) lines.push(`  Veio da organização ${account.origin.name}`);
  else if (account.originLost) lines.push("  A organização em que esta conta foi criada não existe mais, ou a conta saiu dela");
  else lines.push("  Não participa de nenhuma organização");
  if (account.organizations.length > 0) {
    lines.push("  Organizações de que participa:");
    for (const org of account.organizations) lines.push(`    - ${org.name}: ${ROLE[org.role]}, desde ${when(org.since)}${org.disabled ? " (desativado)" : ""}`);
  }
  return `${lines.join("\n")}\n`;
}

const originUnknownText = (email: string): string =>
  `grant-installation-admin: a origem da conta ${email} não pode ser confirmada, e a marca não pode ser dada a ela. Nada foi alterado.\n`;

export interface CommandOutput {
  stdout(text: string): void;
  stderr(text: string): void;
}

/**
 * O comando inteiro, sem o processo: devolve o código de saída. Só com `email`, mostra o cartão e
 * sai com 5 (falta confirmar a organização), sem gravar nada; com 7 se a origem é desconhecida,
 * porque nenhum nome a confirmaria. Com `organization`, dá a marca se ela
 * confere (0), ou mostra o cartão e sai com 4 se não confere.
 */
export async function runGrantAdmin(db: Db, input: { email: string; organization?: string }, out: CommandOutput, clock: Clock = systemClock): Promise<number> {
  const email = emailSchema.safeParse(input.email);
  if (!email.success) throw new Error(email.error.issues.map((issue) => issue.message).join("; "));
  const account = await describeAccountForGrant(db, email.data);
  if (!account) {
    out.stderr(`grant-installation-admin: não existe conta com o e-mail ${input.email}. Nada foi alterado.\n`);
    return EXIT.emailNotFound;
  }
  if (input.organization === undefined) {
    out.stdout(accountCard(account));
    if (account.alreadyAdmin) {
      out.stdout(`A conta ${input.email} já administrava a instalação. Nada foi alterado.\n`);
      return EXIT.alreadyGranted;
    }
    if (account.organizations.length === 0) {
      out.stderr(`grant-installation-admin: a conta ${input.email} não participa de nenhuma organização. Nada foi alterado.\n`);
      return EXIT.noOrganization;
    }
    if (!account.origin) {
      out.stderr(originUnknownText(input.email));
      return EXIT.originUnknown;
    }
    out.stdout("Para dar a marca, confirme com --org e o nome da organização em que essa pessoa trabalha (a que você espera). Nada foi alterado.\n");
    return EXIT.confirmationMissing;
  }
  const result = await grantAdmin(db, { email: email.data, organization: input.organization }, clock);
  if (result.granted) {
    out.stdout(`A conta ${input.email} passou a administrar a instalação.\n`);
    return EXIT.granted;
  }
  switch (result.reason) {
    case "already_granted":
      out.stdout(`A conta ${input.email} já administrava a instalação. Nada foi alterado.\n`);
      return EXIT.alreadyGranted;
    case "email_not_found":
      out.stderr(`grant-installation-admin: não existe conta com o e-mail ${input.email}. Nada foi alterado.\n`);
      return EXIT.emailNotFound;
    case "no_organization":
      out.stderr(`grant-installation-admin: a conta ${input.email} não participa de nenhuma organização. Nada foi alterado.\n`);
      return EXIT.noOrganization;
    case "origin_unknown":
      out.stdout(accountCard(account));
      out.stderr(originUnknownText(input.email));
      return EXIT.originUnknown;
    case "organization_mismatch":
      out.stdout(accountCard(account));
      out.stderr(`grant-installation-admin: a conta veio de ${result.origin.name}; nada foi alterado.\n`);
      return EXIT.organizationMismatch;
  }
}

async function main(): Promise<void> {
  const { values } = parseArgs({ args: cliArgs(), options: { email: { type: "string" }, org: { type: "string" } } });
  if (!values.email) throw new Error("uso: grant-installation-admin --email <e-mail> [--org <nome da organização de onde a conta veio>]");

  const config = loadConfig(process.env);
  const db = createDb(config.databaseUrl, config.systemDatabaseUrl);
  try {
    process.exitCode = await runGrantAdmin(db, { email: values.email, organization: values.org }, {
      stdout: (text) => process.stdout.write(text),
      stderr: (text) => process.stderr.write(text),
    });
  } finally {
    await db.close();
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((error: unknown) => {
    process.stderr.write(`grant-installation-admin: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exit(1);
  });
}
