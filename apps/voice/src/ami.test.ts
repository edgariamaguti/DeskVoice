import { createServer, type AddressInfo, type Server, type Socket } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { AMI_BLOCK_MAX_BYTES, AMI_RECONNECT_MAX_MS, AmiParser, createAmiClient, voiceAmiOptions, type AmiBlock, type AmiClient } from "./ami";
import type { Logger } from "./log";
import { waitFor } from "./testing/helpers";

const entries = (blocks: ReturnType<AmiParser["push"]>): unknown => (blocks === "overflow" ? blocks : blocks.map((block) => Object.fromEntries(block)));

const FAILED_ACL = "Event: FailedACL\r\nPrivilege: security,all\r\nAccountID: trunk-x\r\nSessionID: abc@sonda\r\nRemoteAddress: IPV4/UDP/203.0.113.9/5060\r\nACLName: not_match_endpoint_acl\r\n\r\n";
const FAILED_ACL_ENTRIES = { Event: "FailedACL", Privilege: "security,all", AccountID: "trunk-x", SessionID: "abc@sonda", RemoteAddress: "IPV4/UDP/203.0.113.9/5060", ACLName: "not_match_endpoint_acl" };

describe("AmiParser (T1)", () => {
  it("um bloco inteiro num pedaço, com a saudação da conexão antes", () => {
    const parser = new AmiParser();
    expect(entries(parser.push("Asterisk Call Manager/9.0.0\r\nResponse: Success\r\nMessage: Authentication accepted\r\n\r\n"))).toEqual([
      { Response: "Success", Message: "Authentication accepted" },
    ]);
    expect(entries(parser.push(FAILED_ACL))).toEqual([FAILED_ACL_ENTRIES]);
  });

  it("um bloco partido em dois pedaços (inclusive no meio do fim de linha) sai inteiro, uma vez", () => {
    for (const cut of [5, FAILED_ACL.indexOf("\r\n\r\n") + 1, FAILED_ACL.length - 1]) {
      const parser = new AmiParser();
      expect(entries(parser.push(FAILED_ACL.slice(0, cut))), String(cut)).toEqual([]);
      expect(entries(parser.push(FAILED_ACL.slice(cut))), String(cut)).toEqual([FAILED_ACL_ENTRIES]);
    }
  });

  it("dois blocos num pedaço saem os dois, na ordem; o valor com ':' fica inteiro", () => {
    const parser = new AmiParser();
    const second = "Event: FailedACL\r\nRemoteAddress: IPV6/UDP/2001:db8::1/5060\r\n\r\n";
    expect(entries(parser.push(FAILED_ACL + second))).toEqual([FAILED_ACL_ENTRIES, { Event: "FailedACL", RemoteAddress: "IPV6/UDP/2001:db8::1/5060" }]);
  });

  it("um bloco acima do teto, ou uma linha sem fim, é descartado; o próximo bloco volta a ser lido", () => {
    const parser = new AmiParser();
    expect(parser.push(`Event: FailedACL\r\nX: ${"a".repeat(AMI_BLOCK_MAX_BYTES)}\r\n\r\n`)).toBe("overflow");
    expect(entries(parser.push(FAILED_ACL))).toEqual([FAILED_ACL_ENTRIES]);
    // Sem linha em branco: o teto vale para o que espera o fim do bloco, e não cresce.
    expect(parser.push("a".repeat(AMI_BLOCK_MAX_BYTES / 2))).toEqual([]);
    expect(parser.push("a".repeat(AMI_BLOCK_MAX_BYTES / 2 + 1))).toBe("overflow");
    expect(entries(parser.push(FAILED_ACL))).toEqual([FAILED_ACL_ENTRIES]);
  });

  it("um bloco no limite do teto passa", () => {
    const parser = new AmiParser();
    const head = "Event: FailedACL\r\nX: ";
    expect(entries(parser.push(`${head}${"a".repeat(AMI_BLOCK_MAX_BYTES - head.length)}\r\n\r\n`))).toHaveLength(1);
  });
});

/** Uma AMI falsa: saúda, confere o login e deixa o teste mandar eventos, derrubar ou recusar. */
async function fakeAmi(secret: string) {
  const sockets: Socket[] = [];
  const logins: string[] = [];
  let mode: "accept" | "drop" = "accept";
  const server: Server = createServer((socket) => {
    if (mode === "drop") {
      socket.destroy();
      return;
    }
    sockets.push(socket);
    socket.setEncoding("latin1");
    socket.write("Asterisk Call Manager/9.0.0\r\n");
    let text = "";
    socket.on("data", (chunk: string) => {
      text += chunk;
      if (!text.includes("\r\n\r\n")) return;
      logins.push(text);
      socket.write(text.includes(`Secret: ${secret}\r\n`) ? "Response: Success\r\nMessage: Authentication accepted\r\n\r\n" : "Response: Error\r\nMessage: Authentication failed\r\n\r\n");
      text = "";
    });
    socket.on("error", () => undefined);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    port: (server.address() as AddressInfo).port,
    logins,
    sockets,
    set mode(value: "accept" | "drop") {
      mode = value;
    },
    send: (text: string) => sockets.at(-1)?.write(text),
    dropAll: () => sockets.splice(0).forEach((socket) => socket.destroy()),
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

let client: AmiClient | undefined;
let ami: Awaited<ReturnType<typeof fakeAmi>> | undefined;
afterEach(async () => {
  client?.close();
  ami?.dropAll();
  await ami?.close();
  client = undefined;
  ami = undefined;
});

/** O cliente com a reconexão sem esperar tempo real: a espera pedida fica anotada e roda na hora. */
function start(port: number, secret: string) {
  const logged: Array<{ level: string; message: string; fields?: Record<string, unknown> }> = [];
  const log: Logger = (level, message, fields) => void logged.push({ level, message, fields });
  const delays: number[] = [];
  const events: AmiBlock[] = [];
  client = createAmiClient({
    host: "127.0.0.1",
    port,
    username: "deskvoice",
    secret,
    events: "security",
    log,
    schedule: (fn, delayMs) => {
      delays.push(delayMs);
      const timer = setTimeout(fn, 5);
      return () => clearTimeout(timer);
    },
  });
  client.onEvent((event) => void events.push(event));
  client.start();
  const warns = () => logged.filter((entry) => entry.level === "warn");
  const connects = () => logged.filter((entry) => entry.message === "asterisk manager interface connected").length;
  return { logged, delays, events, warns, connects };
}

describe("createAmiClient (T6)", () => {
  it("entra com Events: security e entrega os eventos lidos depois do login", async () => {
    ami = await fakeAmi("senha-da-ari");
    const run = start(ami.port, "senha-da-ari");
    await waitFor(() => run.connects() === 1, "login");
    expect(ami.logins[0]).toBe("Action: Login\r\nUsername: deskvoice\r\nSecret: senha-da-ari\r\nEvents: security\r\n\r\n");
    ami.send(FAILED_ACL);
    await waitFor(() => run.events.length === 1, "event");
    expect(Object.fromEntries(run.events[0] ?? [])).toEqual(FAILED_ACL_ENTRIES);
    expect(run.warns()).toEqual([]);
  });

  it("as opções do processo de voz: o Asterisk da ARI na 5038, a senha da ARI, e o login pede só Events: security", async () => {
    const config = { ariUrl: "http://asterisk:8088", ariUsername: "deskvoice", ariPassword: "senha-da-ari" };
    const options = voiceAmiOptions(config, () => undefined);
    expect({ host: options.host, port: options.port, username: options.username, secret: options.secret, events: options.events }).toEqual({ host: "asterisk", port: 5038, username: "deskvoice", secret: "senha-da-ari", events: "security" });
    ami = await fakeAmi("senha-da-ari");
    let connected = false;
    client = createAmiClient({ ...options, host: "127.0.0.1", port: ami.port, log: (_level, message) => void (connected ||= message === "asterisk manager interface connected") });
    client.start();
    await waitFor(() => connected, "login");
    expect(ami.logins[0]).toBe("Action: Login\r\nUsername: deskvoice\r\nSecret: senha-da-ari\r\nEvents: security\r\n\r\n");
  });

  it("a conexão cai e não volta por várias tentativas: um warn só, espera crescente até 30 s; volta, e a próxima queda avisa de novo", async () => {
    ami = await fakeAmi("senha-da-ari");
    const run = start(ami.port, "senha-da-ari");
    await waitFor(() => run.connects() === 1, "first login");
    ami.mode = "drop";
    ami.dropAll();
    await waitFor(() => run.delays.length >= 8, "eight retries");
    expect(run.warns()).toHaveLength(1);
    expect(run.warns()[0]?.message).toBe("asterisk manager interface unavailable; will retry");
    expect(run.delays.slice(0, 8)).toEqual([1000, 2000, 4000, 8000, 16_000, AMI_RECONNECT_MAX_MS, AMI_RECONNECT_MAX_MS, AMI_RECONNECT_MAX_MS]);

    ami.mode = "accept";
    await waitFor(() => run.connects() === 2, "second login");
    expect(run.warns()).toHaveLength(1);
    // Depois de entrar, a espera volta ao começo.
    const before = run.delays.length;
    ami.dropAll();
    await waitFor(() => run.connects() === 3, "third login");
    expect(run.delays[before]).toBe(1000);
    expect(run.warns()).toHaveLength(2);
    ami.send(FAILED_ACL);
    await waitFor(() => run.events.length === 1, "event after reconnect");
  });

  it("sem Asterisk nenhum (porta fechada): um warn só, e segue tentando", async () => {
    ami = await fakeAmi("x");
    const port = ami.port;
    await ami.close();
    ami = undefined;
    const run = start(port, "x");
    await waitFor(() => run.delays.length >= 4, "retries");
    expect(run.warns()).toHaveLength(1);
    expect(String(run.warns()[0]?.fields?.error)).toMatch(/ECONNREFUSED/);
  });

  it("login recusado (outra senha): um warn com o motivo, sem evento nenhum", async () => {
    ami = await fakeAmi("senha-da-ari");
    const run = start(ami.port, "outra-senha");
    await waitFor(() => run.delays.length >= 3, "retries");
    expect(run.connects()).toBe(0);
    expect(run.warns()).toHaveLength(1);
    expect(String(run.warns()[0]?.fields?.error)).toContain("login refused: Authentication failed");
    ami.send(FAILED_ACL);
    expect(run.events).toEqual([]);
  });

  it("lixo acima do teto: a conexão é refeita, com um warn, e os eventos seguem", async () => {
    ami = await fakeAmi("senha-da-ari");
    const run = start(ami.port, "senha-da-ari");
    await waitFor(() => run.connects() === 1, "login");
    ami.send("x".repeat(AMI_BLOCK_MAX_BYTES + 10));
    await waitFor(() => run.connects() === 2, "reconnect after garbage");
    expect(run.warns()).toHaveLength(1);
    expect(String(run.warns()[0]?.fields?.error)).toContain("a block longer than");
    ami.send(FAILED_ACL);
    await waitFor(() => run.events.length === 1, "event after garbage");
  });

  it("quem trata o evento lança: vira warn, e a leitura segue", async () => {
    ami = await fakeAmi("senha-da-ari");
    const run = start(ami.port, "senha-da-ari");
    let calls = 0;
    client?.onEvent(() => {
      calls++;
      throw new Error("boom");
    });
    await waitFor(() => run.connects() === 1, "login");
    ami.send(FAILED_ACL + FAILED_ACL);
    await waitFor(() => run.events.length === 2, "two events");
    expect(calls).toBe(2);
    expect(run.warns().map((entry) => entry.message)).toEqual(["could not handle an asterisk manager event", "could not handle an asterisk manager event"]);
    expect(run.connects()).toBe(1);
  });

  it("depois de close, não tenta mais", async () => {
    ami = await fakeAmi("senha-da-ari");
    const run = start(ami.port, "senha-da-ari");
    await waitFor(() => run.connects() === 1, "login");
    client?.close();
    ami.dropAll();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(run.delays).toEqual([]);
    expect(run.warns()).toEqual([]);
  });
});
