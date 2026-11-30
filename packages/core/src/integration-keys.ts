import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { recordOrgEvent } from "./events";
import { decryptSecret, encryptSecret } from "./secrets";
import type { Db, OrgQuery } from "./types";
import { withSystem } from "./with-org";

/**
 * A chave de integração (registro 0023, fatia 2). Uma por organização e por tipo. O segredo é o que
 * o DeskcommCRM usa para assinar o envio da automação `call_webhook`, então ele é guardado cifrado:
 * conferir HMAC pede o segredo, e não um resumo dele. Ele aparece uma vez, na criação ou na troca,
 * e nunca mais volta pela API.
 */

/** Os tipos de integração que existem. O único hoje: o pedido de ligação que chega do CRM. */
export const INTEGRATION_KINDS = ["deskcomm_call_requests"] as const;
export type IntegrationKind = (typeof INTEGRATION_KINDS)[number];

/** Quanto o carimbo do envio pode se afastar do relógio do servidor, para os dois lados. */
export const SIGNATURE_TOLERANCE_SECONDS = 300;

/** O que a tela mostra da chave. Do segredo, nada. */
export interface IntegrationKeyView {
  id: string;
  kind: IntegrationKind;
  enabled: boolean;
  createdAt: string;
  rotatedAt: string | null;
}

/** A chave nova, com o segredo, que aparece uma vez só. */
export interface IssuedIntegrationKey extends IntegrationKeyView {
  secret: string;
}

/** A chave achada pelo `id` da rota pública, antes de saber a organização. */
export interface IntegrationKeyForRequest {
  id: string;
  organizationId: string;
  kind: IntegrationKind;
  enabled: boolean;
  secret: string;
}

interface KeyRow {
  id: string;
  kind: IntegrationKind;
  enabled: boolean;
  created_at: Date;
  rotated_at: Date | null;
}

const KEY_COLUMNS = "id, kind, enabled, created_at, rotated_at";

function view(row: KeyRow): IntegrationKeyView {
  return {
    id: row.id,
    kind: row.kind,
    enabled: row.enabled,
    createdAt: row.created_at.toISOString(),
    rotatedAt: row.rotated_at ? row.rotated_at.toISOString() : null,
  };
}

function assertKind(kind: string): asserts kind is IntegrationKind {
  if (!(INTEGRATION_KINDS as readonly string[]).includes(kind)) throw new Error(`Unknown integration kind: ${JSON.stringify(kind)}`);
}

/** Um segredo novo: 32 bytes aleatórios, com prefixo que diz de onde ele é quando aparece colado. */
export function generateIntegrationSecret(): string {
  return `dvik_${randomBytes(32).toString("base64url")}`;
}

/** A chave da organização, sem o segredo. `null` quando nunca foi criada. */
export async function readIntegrationKey(q: OrgQuery, kind: IntegrationKind): Promise<IntegrationKeyView | null> {
  assertKind(kind);
  const row = await q.one<KeyRow>(`select ${KEY_COLUMNS} from integration_keys where kind = $1`, [kind]);
  return row ? view(row) : null;
}

/**
 * Cria a chave, ou troca a que existe. Trocar invalida a anterior na hora (a linha é a mesma, e o
 * segredo antigo deixa de existir) e liga a integração de novo. Grava `integration_key_created` ou
 * `integration_key_rotated` na auditoria da organização, na mesma transação.
 */
export async function issueIntegrationKey(
  q: OrgQuery,
  input: { kind: IntegrationKind; secretKey: Buffer; now: Date; actorUserId: string | null; secret?: string },
): Promise<IssuedIntegrationKey> {
  assertKind(input.kind);
  const secret = input.secret ?? generateIntegrationSecret();
  const secretEnc = encryptSecret(secret, input.secretKey);
  // A trava da linha: duas trocas juntas não devolvem dois segredos em que só um vale.
  const current = await q.one<{ id: string }>("select id from integration_keys where kind = $1 for update", [input.kind]);
  const row = current
    ? await q.one<KeyRow>(
        `update integration_keys set secret_enc = $2, enabled = true, rotated_at = $3 where id = $1 returning ${KEY_COLUMNS}`,
        [current.id, secretEnc, input.now],
      )
    : await q.one<KeyRow>(
        `insert into integration_keys (organization_id, kind, secret_enc, enabled, created_at) values ($1, $2, $3, true, $4) returning ${KEY_COLUMNS}`,
        [q.organizationId, input.kind, secretEnc, input.now],
      );
  if (!row) throw new Error("issueIntegrationKey: the key row was not written");
  await recordOrgEvent(q, current ? "integration_key_rotated" : "integration_key_created", { kind: input.kind, keyId: row.id }, input.now, input.actorUserId);
  return { ...view(row), secret };
}

/**
 * Desliga a integração: todo pedido passa a ser recusado. O segredo fica guardado e só volta a valer
 * com uma troca, que gera outro. Devolve `false` quando não havia chave, ou ela já estava desligada,
 * e então nada se grava.
 */
export async function disableIntegrationKey(q: OrgQuery, input: { kind: IntegrationKind; now: Date; actorUserId: string | null }): Promise<boolean> {
  assertKind(input.kind);
  const row = await q.one<{ id: string }>("update integration_keys set enabled = false where kind = $1 and enabled returning id", [input.kind]);
  if (!row) return false;
  await recordOrgEvent(q, "integration_key_disabled", { kind: input.kind, keyId: row.id }, input.now, input.actorUserId);
  return true;
}

/**
 * Acha a chave pelo `id` que veio no endereço da rota pública. Atravessa organizações porque a
 * rota ainda não sabe de qual organização é o pedido, e é a chave que diz. Só lê, e só pela
 * chave primária. Um `id` que não é uuid nunca chega ao banco.
 */
export async function findIntegrationKeyForRequest(db: Db, id: string, secretKey: Buffer): Promise<IntegrationKeyForRequest | null> {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) return null;
  const row = await withSystem(db, (q) =>
    q.one<{ id: string; organization_id: string; kind: IntegrationKind; enabled: boolean; secret_enc: string }>(
      "select id, organization_id, kind, enabled, secret_enc from integration_keys where id = $1",
      [id],
    ),
  );
  if (!row) return null;
  return { id: row.id, organizationId: row.organization_id, kind: row.kind, enabled: row.enabled, secret: decryptSecret(row.secret_enc, secretKey) };
}

/** Por que a assinatura não passou. Cada motivo tem o seu código na resposta e na linha do tempo. */
export type SignatureRefusal = "missing_signature" | "malformed_signature" | "missing_delivery" | "stale_timestamp" | "bad_signature";

const SIGNATURE_HEADER = /^t=(\d{1,12}),v1=([0-9a-f]{64})$/;

/**
 * Confere a assinatura de um envio do `call_webhook` do DeskcommCRM: `X-Webhook-Signature` no formato
 * `t=<segundos>,v1=<hex>`, com o HMAC-SHA256 de `"<t>.<delivery>.<corpo>"`, e `X-Webhook-Delivery`
 * com o id da entrega. Falha fechado: sem assinatura, fora do formato, sem entrega, com carimbo a
 * mais de `SIGNATURE_TOLERANCE_SECONDS` do relógio ou com HMAC diferente, recusa. O corpo é o texto
 * cru, exatamente como chegou: o JSON relido muda espaço e ordem e não confere.
 */
export function verifyDeliverySignature(input: {
  secret: string;
  signature: string | null;
  delivery: string | null;
  body: string;
  now: Date;
}): { ok: true } | { ok: false; reason: SignatureRefusal } {
  if (!input.signature) return { ok: false, reason: "missing_signature" };
  const match = SIGNATURE_HEADER.exec(input.signature.trim());
  if (!match?.[1] || !match[2]) return { ok: false, reason: "malformed_signature" };
  const delivery = input.delivery?.trim() ?? "";
  if (delivery === "" || delivery.length > 200) return { ok: false, reason: "missing_delivery" };
  const stamp = Number(match[1]);
  const nowSeconds = Math.floor(input.now.getTime() / 1000);
  if (Math.abs(nowSeconds - stamp) > SIGNATURE_TOLERANCE_SECONDS) return { ok: false, reason: "stale_timestamp" };
  const expected = createHmac("sha256", input.secret).update(`${match[1]}.${delivery}.${input.body}`).digest();
  const given = Buffer.from(match[2], "hex");
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return { ok: false, reason: "bad_signature" };
  return { ok: true };
}
