// Este arquivo também vai para a tela (`@deskvoice/core/inbound-seen`): nada de banco nem de
// `node:*` aqui. Os endereços que chegam já estão na forma canônica de `parseTrunkHost`.

/**
 * De onde vieram as ligações recebidas por uma linha (`trunks.inbound_seen`): endereço canônico →
 * a última vez que uma ligação chegou dele e quantas chegaram. Só as que entraram na Stasis contam.
 */
export type InboundSeen = Record<string, { at: string; calls: number }>;

/** Quem passa este tempo sem aparecer sai da lista, e a tela só fala deste período. */
export const INBOUND_SEEN_DAYS = 30;
/** No máximo estes endereços por linha; ficam os mais recentes. */
export const INBOUND_SEEN_MAX = 32;

const DAY_MS = 24 * 60 * 60 * 1000;

/** O que o banco guarda, lido sem confiar: entrada que não tem a forma certa fica de fora. */
export function inboundSeenOf(value: unknown): InboundSeen {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return {};
  const seen: InboundSeen = {};
  for (const [address, entry] of Object.entries(value as Record<string, unknown>)) {
    if (entry === null || typeof entry !== "object") continue;
    const { at, calls } = entry as { at?: unknown; calls?: unknown };
    if (typeof at !== "string" || Number.isNaN(Date.parse(at)) || typeof calls !== "number" || !Number.isInteger(calls) || calls < 1) continue;
    seen[address] = { at, calls };
  }
  return seen;
}

/** As entradas dos últimos 30 dias, da mais recente para a mais antiga. */
export function recentInboundSeen(seen: InboundSeen, now: Date): Array<{ address: string; at: string; calls: number }> {
  const since = now.getTime() - INBOUND_SEEN_DAYS * DAY_MS;
  return Object.entries(seen)
    .filter(([, entry]) => Date.parse(entry.at) >= since)
    .map(([address, entry]) => ({ address, ...entry }))
    .sort((a, b) => Date.parse(b.at) - Date.parse(a.at) || (a.address < b.address ? -1 : 1));
}

/**
 * Soma `calls` ligações vindas de `address` (B5; uma, se não diz): o endereço novo entra com elas, o
 * que já estava soma e leva a hora de agora. Sai quem passou 30 dias sem aparecer, e com mais de 32
 * ficam os mais recentes. Serve às duas listas da linha com a mesma forma: as ligações que entraram
 * (`inbound_seen`) e as que o filtro da linha recusou (`inbound_refused`, somadas em lote).
 */
export function mergeInboundSeen(seen: InboundSeen, address: string, now: Date, calls = 1): InboundSeen {
  const at = now.toISOString();
  const next: InboundSeen = { ...seen, [address]: { at, calls: (seen[address]?.calls ?? 0) + calls } };
  return Object.fromEntries(recentInboundSeen(next, now).slice(0, INBOUND_SEEN_MAX).map(({ address: key, ...entry }) => [key, entry]));
}

const V4_MAPPED = 0xffffn << 32n;
const ALL_ONES = (1n << 128n) - 1n;

function v4(text: string): bigint | null {
  const parts = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(text)?.slice(1).map(Number);
  if (!parts || parts.some((part) => part > 255)) return null;
  return parts.reduce((value, part) => (value << 8n) | BigInt(part), 0n);
}

/** IPv6 só em hexadecimal (a forma canônica nunca traz o IPv4 no fim nem a zona). */
function v6(text: string): bigint | null {
  const halves = text.toLowerCase().split("::");
  if (halves.length > 2) return null;
  const groupsOf = (half: string | undefined): string[] | null => {
    if (half === undefined || half === "") return [];
    const groups = half.split(":");
    return groups.every((group) => /^[0-9a-f]{1,4}$/.test(group)) ? groups : null;
  };
  const before = groupsOf(halves[0]);
  const after = groupsOf(halves[1]);
  if (before === null || after === null) return null;
  const missing = 8 - before.length - after.length;
  if (halves.length === 1 ? missing !== 0 : missing < 1) return null;
  const groups = [...before, ...new Array<string>(halves.length === 1 ? 0 : missing).fill("0"), ...after];
  return groups.reduce((value, group) => (value << 16n) | BigInt(parseInt(group, 16)), 0n);
}

/** Endereço ou bloco como faixa de 128 bits (IPv4 em `::ffff:0:0/96`), ou `null` se não é nenhum dos dois. */
function rangeOf(text: string): { start: bigint; end: bigint } | null {
  const [base = "", length, extra] = text.trim().split("/");
  if (extra !== undefined) return null;
  const four = v4(base);
  const address = four !== null ? V4_MAPPED | four : v6(base);
  if (address === null) return null;
  if (length === undefined) return { start: address, end: address };
  if (!/^\d{1,3}$/.test(length)) return null;
  const prefix = Number(length) + (four !== null ? 96 : 0);
  if (prefix > 128) return null;
  const hostBits = BigInt(128 - prefix);
  const start = (address >> hostBits) << hostBits;
  return { start, end: start | (ALL_ONES >> BigInt(prefix)) };
}

/**
 * O endereço está na lista do filtro (`trunks.inbound_allowed`): é um dos endereços dela ou cabe num
 * dos blocos. O que não dá para ler como endereço nunca está na lista.
 */
export function inAllowedList(address: string, allowed: readonly string[]): boolean {
  const ip = rangeOf(address);
  if (ip === null || ip.start !== ip.end) return false;
  return allowed.some((entry) => {
    const range = rangeOf(entry);
    return range !== null && range.start <= ip.start && ip.start <= range.end;
  });
}
