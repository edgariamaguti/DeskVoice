import { inboundSeenOf, mergeInboundSeen, storableJsonText, withOrg, withSystem, type Clock, type Db } from "@deskvoice/core";
import type { AmiBlock } from "./ami";
import { trunkEndpointName } from "./ari";
import { remoteAddressOf } from "./inbound-seen";
import { messageOf, silentLogger, type Logger } from "./log";
import { realSchedule, type Schedule } from "./transport";

/**
 * O evento de segurança que o Asterisk publica na AMI quando o filtro de entrada de um endpoint
 * (`deny` + `permit`) recusa um pedido. A linha por registro reconhecida pelo `line` do registro e
 * vinda de um endereço fora da lista cai aqui, antes do plano de discagem.
 */
export const FAILED_ACL_EVENT = "FailedACL";
export const ENDPOINT_ACL_NAME = "not_match_endpoint_acl";

const TRUNK_ENDPOINT = /^trunk-([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/;
// `IPV4/UDP/203.0.113.9/5060`, `IPV6/UDP/2001:db8::1/5060`: o endereço é o que fica entre o
// transporte e a porta.
const REMOTE_ADDRESS = /^IPV[46]\/[A-Z]+\/(.+)\/\d{1,5}$/;

export interface RefusedCall {
  trunkId: string;
  /** Na forma canônica de `parseTrunkHost`, como em `inbound_seen`. */
  address: string;
  /** O Call-ID: as retransmissões do mesmo INVITE (e o ACK) trazem o mesmo. */
  sessionId: string;
}

/**
 * A recusa que interessa, lida de um evento da AMI, ou `null`: só o `FailedACL` do filtro do
 * endpoint, de um endpoint que tem o nome de uma linha (`trunk-<id>`), com o endereço de origem
 * legível e o Call-ID. Se a linha existe, quem confere é a gravação.
 */
export function refusedCallOf(event: AmiBlock): RefusedCall | null {
  if (event.get("Event") !== FAILED_ACL_EVENT || event.get("ACLName") !== ENDPOINT_ACL_NAME) return null;
  const trunkId = TRUNK_ENDPOINT.exec(event.get("AccountID") ?? "")?.[1];
  if (trunkId === undefined || trunkEndpointName(trunkId) !== event.get("AccountID")) return null;
  const ip = REMOTE_ADDRESS.exec(event.get("RemoteAddress") ?? "")?.[1]?.replace(/^\[(.*)\]$/, "$1");
  const address = ip === undefined ? null : remoteAddressOf(ip);
  const sessionId = event.get("SessionID") ?? "";
  if (address === null || sessionId === "") return null;
  return { trunkId, address, sessionId };
}

/** Quantos Call-IDs ficam lembrados para não contar a retransmissão; sai o mais antigo. */
export const REFUSED_SESSIONS_MAX = 2048;
/** A soma de cada linha vai ao banco no máximo uma vez neste intervalo. */
export const REFUSED_FLUSH_MS = 60_000;
/** Tetos do que espera a gravação: o que passa deles é descartado (a lista guarda 32 por linha). */
const PENDING_TRUNKS_MAX = 256;
const PENDING_ADDRESSES_MAX = 64;

export interface RefusedCallsRecorder {
  /** Lê um evento da AMI. Nunca lança e nunca espera o banco. */
  record(event: AmiBlock): void;
  /** Grava agora o que estiver somado. */
  flush(): Promise<void>;
  /** Para os relógios e grava o que estiver somado. */
  close(): Promise<void>;
}

/**
 * Soma em memória as ligações recusadas pelo filtro de cada linha (uma por Call-ID) e grava em
 * `trunks.inbound_refused` no máximo uma vez por minuto por linha, dentro da organização da linha,
 * com ela travada como em `recordInboundSeen`. Erro de banco vira um `warn` e a soma daquela vez é
 * descartada: nada cresce sem fim.
 */
export function createRefusedCallsRecorder(deps: { db: Db; clock: Clock; log?: Logger; schedule?: Schedule }): RefusedCallsRecorder {
  const log = deps.log ?? silentLogger;
  const schedule = deps.schedule ?? realSchedule;
  const sessions = new Set<string>();
  const pending = new Map<string, Map<string, number>>();
  const timers = new Map<string, () => void>();
  const writing = new Set<Promise<void>>();
  let closed = false;

  async function write(trunkId: string, counts: Map<string, number>): Promise<void> {
    try {
      const line = await withSystem(deps.db, (q) => q.one<{ organization_id: string }>("select organization_id from trunks where id = $1", [trunkId]));
      if (!line) return;
      await withOrg(deps.db, line.organization_id, async (q) => {
        const row = await q.one<{ inbound_refused: unknown }>("select inbound_refused from trunks where id = $1 for no key update", [trunkId]);
        if (!row) return;
        const now = deps.clock.now();
        let next = inboundSeenOf(row.inbound_refused);
        for (const [address, calls] of counts) next = mergeInboundSeen(next, address, now, calls);
        await q.exec("update trunks set inbound_refused = $2::jsonb where id = $1", [trunkId, storableJsonText(next)]);
      });
    } catch (error) {
      log("warn", "could not record the calls refused by a line's inbound filter", { trunkId, error: messageOf(error) });
    }
  }

  function flushTrunk(trunkId: string): Promise<void> {
    timers.get(trunkId)?.();
    timers.delete(trunkId);
    const counts = pending.get(trunkId);
    pending.delete(trunkId);
    if (counts === undefined || counts.size === 0) return Promise.resolve();
    const task = write(trunkId, counts);
    writing.add(task);
    void task.finally(() => writing.delete(task));
    return task;
  }

  async function flush(): Promise<void> {
    await Promise.all([...pending.keys()].map(flushTrunk));
    await Promise.all([...writing]);
  }

  return {
    record(event) {
      try {
        if (closed) return;
        const call = refusedCallOf(event);
        if (call === null || sessions.has(call.sessionId)) return;
        let counts = pending.get(call.trunkId);
        if (counts === undefined) {
          if (pending.size >= PENDING_TRUNKS_MAX) return;
          counts = new Map();
          pending.set(call.trunkId, counts);
          timers.set(
            call.trunkId,
            schedule(() => void flushTrunk(call.trunkId), REFUSED_FLUSH_MS),
          );
        }
        if (!counts.has(call.address) && counts.size >= PENDING_ADDRESSES_MAX) return;
        sessions.add(call.sessionId);
        if (sessions.size > REFUSED_SESSIONS_MAX) sessions.delete(sessions.values().next().value as string);
        counts.set(call.address, (counts.get(call.address) ?? 0) + 1);
      } catch (error) {
        log("warn", "could not read a refused call from the asterisk manager interface", { error: messageOf(error) });
      }
    },
    flush,
    async close() {
      closed = true;
      await flush();
    },
  };
}
