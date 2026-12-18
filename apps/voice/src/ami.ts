// A AMI interna do Asterisk (DESA-544, fatia 2a): só para ler os eventos de segurança que a ARI não
// publica. O usuário `deskvoice` do `manager.conf` gerado só lê (`read = security`, `write =` vazio)
// e a porta 5038 nunca sai da rede interna do Compose. O protocolo é texto: `Chave: valor` por linha,
// e uma linha em branco fecha o bloco. Nada aqui pode derrubar o processo de voz nem atrasar uma
// ligação: a AMI corre num socket à parte, e quem a lê só grava em lote (`inbound-refused.ts`).
import { connect as netConnect, type Socket } from "node:net";
import { messageOf, silentLogger, type Logger } from "./log";
import { realSchedule, type Schedule } from "./transport";

/** Um bloco da AMI (evento ou resposta): chave → valor, na ordem em que chegou. */
export type AmiBlock = ReadonlyMap<string, string>;

/**
 * Teto de um bloco, em bytes: o maior evento que esta fatia lê tem uns 400. Um bloco maior, ou uma
 * linha que nunca termina, não é da AMI que conhecemos: a conexão é refeita, e nada se acumula.
 */
export const AMI_BLOCK_MAX_BYTES = 8 * 1024;

/**
 * Lê blocos da AMI a partir dos pedaços que o socket entrega (lidos como latin1: um caractere, um
 * byte). Um bloco pode chegar partido em vários pedaços, e vários blocos num pedaço só. A linha sem
 * `:` (a saudação `Asterisk Call Manager/…` da conexão) é ignorada.
 */
export class AmiParser {
  private pending = "";

  /** Os blocos que este pedaço fechou, ou `"overflow"` se o bloco aberto passou do teto. */
  push(chunk: string): AmiBlock[] | "overflow" {
    this.pending += chunk;
    const blocks: AmiBlock[] = [];
    for (;;) {
      const end = /\r?\n\r?\n/.exec(this.pending);
      if (end === null) break;
      if (end.index > AMI_BLOCK_MAX_BYTES) return this.overflow();
      const text = this.pending.slice(0, end.index);
      this.pending = this.pending.slice(end.index + end[0].length);
      const block = blockOf(text);
      if (block.size > 0) blocks.push(block);
    }
    if (this.pending.length > AMI_BLOCK_MAX_BYTES) return this.overflow();
    return blocks;
  }

  private overflow(): "overflow" {
    this.pending = "";
    return "overflow";
  }
}

function blockOf(text: string): Map<string, string> {
  const block = new Map<string, string>();
  for (const line of text.split(/\r?\n/)) {
    const colon = line.indexOf(":");
    if (colon <= 0) continue;
    block.set(line.slice(0, colon).trim(), line.slice(colon + 1).trim());
  }
  return block;
}

export interface AmiClient {
  /** Cada evento lido depois do login. O erro de quem trata vira `warn`, e a leitura segue. */
  onEvent(handler: (event: AmiBlock) => void): void;
  start(): void;
  close(): void;
}

export interface AmiClientOptions {
  host: string;
  port: number;
  username: string;
  secret: string;
  /** A classe de eventos pedida no login (`Events:`). */
  events: string;
  schedule?: Schedule;
  log?: Logger;
  /** Abre o socket. Sem ele, TCP de verdade. */
  connect?: (port: number, host: string) => Socket;
}

/**
 * As opções do cliente AMI do processo de voz: o mesmo Asterisk da ARI, na porta 5038 (que não é
 * publicada), com a mesma senha da ARI, e só os eventos de segurança.
 */
export function voiceAmiOptions(config: { ariUrl: string; ariUsername: string; ariPassword: string }, log: Logger): AmiClientOptions {
  return { host: new URL(config.ariUrl).hostname, port: 5038, username: config.ariUsername, secret: config.ariPassword, events: "security", log };
}

const RECONNECT_MIN_MS = 1000;
/** A espera entre tentativas cresce até este teto. */
export const AMI_RECONNECT_MAX_MS = 30_000;
/** Conectar e entrar levam isto, no máximo; depois, a conexão é refeita. */
const LOGIN_TIMEOUT_MS = 10_000;

/** O texto de um campo da AMI: quebra de linha mudaria a forma do pedido. */
const field = (value: string): string => value.replace(/[\r\n]/g, "");

/**
 * Conecta, entra com `Events:` e entrega os eventos. Cai e volta sozinha, com espera crescente (1 s,
 * 2 s… até 30 s). Cada queda (conexão recusada, login recusado, socket fechado, lixo acima do teto)
 * vira UM `warn` no log, e não um por tentativa: o próximo só depois de entrar de novo.
 */
export function createAmiClient(options: AmiClientOptions): AmiClient {
  const schedule = options.schedule ?? realSchedule;
  const log = options.log ?? silentLogger;
  const open = options.connect ?? ((port: number, host: string) => netConnect({ port, host }));
  const handlers: Array<(event: AmiBlock) => void> = [];
  let socket: Socket | undefined;
  let closed = false;
  let retryMs = RECONNECT_MIN_MS;
  let cancelRetry: (() => void) | undefined;
  // Já avisou desta queda: só volta a avisar depois de um login aceito.
  let warned = false;

  function dropped(reason: string): void {
    if (warned || closed) return;
    warned = true;
    log("warn", "asterisk manager interface unavailable; will retry", { host: options.host, port: options.port, error: reason });
  }

  function connect(): void {
    cancelRetry = undefined;
    if (closed) return;
    let current: Socket;
    try {
      current = open(options.port, options.host);
    } catch (error) {
      dropped(messageOf(error));
      retry();
      return;
    }
    socket = current;
    const parser = new AmiParser();
    let loggedIn = false;
    let reason: string | undefined;
    let done = false;
    const fail = (why: string): void => {
      reason ??= why;
      current.destroy();
    };
    current.setEncoding("latin1");
    current.setTimeout(LOGIN_TIMEOUT_MS);
    current.on("timeout", () => fail("no answer to the login in time"));
    current.on("connect", () => {
      current.setKeepAlive(true, 60_000);
      current.write(`Action: Login\r\nUsername: ${field(options.username)}\r\nSecret: ${field(options.secret)}\r\nEvents: ${field(options.events)}\r\n\r\n`);
    });
    current.on("data", (chunk: string) => {
      const blocks = parser.push(chunk);
      if (blocks === "overflow") {
        fail(`a block longer than ${AMI_BLOCK_MAX_BYTES} bytes, or a line without end`);
        return;
      }
      for (const block of blocks) {
        if (!loggedIn) {
          const response = block.get("Response");
          if (response === undefined) continue;
          if (response !== "Success") {
            fail(`login refused: ${block.get("Message") ?? response}`);
            return;
          }
          loggedIn = true;
          warned = false;
          retryMs = RECONNECT_MIN_MS;
          current.setTimeout(0);
          log("info", "asterisk manager interface connected");
          continue;
        }
        if (!block.has("Event")) continue;
        for (const handler of handlers) {
          try {
            handler(block);
          } catch (error) {
            log("warn", "could not handle an asterisk manager event", { event: block.get("Event"), error: messageOf(error) });
          }
        }
      }
    });
    current.on("error", (error) => {
      reason ??= error.message;
    });
    current.on("close", () => {
      if (done) return;
      done = true;
      if (socket === current) socket = undefined;
      if (closed) return;
      dropped(reason ?? "connection closed");
      retry();
    });
  }

  function retry(): void {
    if (closed) return;
    cancelRetry = schedule(connect, retryMs);
    retryMs = Math.min(retryMs * 2, AMI_RECONNECT_MAX_MS);
  }

  return {
    onEvent: (handler) => void handlers.push(handler),
    start: connect,
    close() {
      closed = true;
      cancelRetry?.();
      socket?.destroy();
    },
  };
}
