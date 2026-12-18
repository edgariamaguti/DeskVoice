import { execFileSync } from "node:child_process";
import { connect } from "node:net";
import { randomInt } from "node:crypto";
import { networkInterfaces } from "node:os";
import { expect, test, type APIResponse, type Page } from "@playwright/test";
import { SipProbe, type InviteAnswer, type ProbeAnswer } from "../../../../scripts/sonda-sip/sonda";
import line from "../../src/i18n/pt-BR/line";
import { signIn, unique } from "./session";

/**
 * O endereço desta máquina que a central vê como origem: o primeiro IPv4 de uma interface de rede
 * que não é a de laço nem uma ponte do Docker. Pela porta publicada, o pacote entra no Asterisk com
 * este endereço de origem (medida M3). `DESKVOICE_E2E_SIP_HOST` troca, para rodar de outra máquina.
 */
function sipHost(): string {
  const given = process.env.DESKVOICE_E2E_SIP_HOST;
  if (given) return given;
  for (const [name, addresses] of Object.entries(networkInterfaces())) {
    if (/^(lo|docker|br-|veth)/.test(name)) continue;
    const v4 = addresses?.find((address) => address.family === "IPv4" && !address.internal);
    if (v4) return v4.address;
  }
  throw new Error("no non-loopback IPv4 address on this machine; set DESKVOICE_E2E_SIP_HOST");
}

/**
 * O endereço desta máquina na rede do Docker da central (o gateway da rede do contêiner do
 * Asterisk): um segundo endereço de origem, diferente do de `sipHost`, que a central alcança.
 * `DESKVOICE_E2E_BRIDGE_HOST` troca.
 */
function bridgeAddress(): string {
  const given = process.env.DESKVOICE_E2E_BRIDGE_HOST;
  if (given) return given;
  const id = execFileSync("docker", ["ps", "-q", "--filter", "label=com.docker.compose.service=asterisk"], { encoding: "utf8" }).trim().split("\n")[0];
  if (!id) throw new Error("no asterisk container found; set DESKVOICE_E2E_BRIDGE_HOST");
  const gateway = execFileSync("docker", ["inspect", "--format", "{{range .NetworkSettings.Networks}}{{.Gateway}} {{end}}", id], { encoding: "utf8" }).trim().split(/\s+/)[0];
  if (!gateway) throw new Error("the asterisk container has no network gateway; set DESKVOICE_E2E_BRIDGE_HOST");
  return gateway;
}

/** Anota a medida no relatório e no log do CI: o PR relata o código de resposta visto. */
function measured(label: string, answer: ProbeAnswer): void {
  const text = answer.answered ? `${answer.status} ${answer.reason} (a central viu a origem ${answer.received ?? "?"}:${answer.rport ?? "?"})` : "sem resposta";
  test.info().annotations.push({ type: label, description: text });
  process.stdout.write(`[sonda] ${label}: ${text}\n`);
}

/**
 * O que o Asterisk registrou sobre os pedidos da sonda (o motivo da recusa: "No matching endpoint
 * found" ou "Not match Endpoint ACL"), achado pelo Call-ID. Só quando esta máquina alcança o Docker
 * da instalação (no runner, sim); fora disso, a medida fica só com o código de resposta.
 */
function asteriskSaid(answers: ProbeAnswer[]): void {
  try {
    const id = execFileSync("docker", ["ps", "-q", "--filter", "label=com.docker.compose.service=asterisk"], { encoding: "utf8" }).trim().split("\n")[0];
    if (!id) return;
    const log = execFileSync("docker", ["logs", "--since", "10m", id], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
    for (const answer of answers) {
      for (const entry of log.split("\n").filter((text) => answer.callId !== undefined && text.includes(answer.callId))) {
        const said = entry.replace(/\u001b\[[0-9;]*m/g, "");
        test.info().annotations.push({ type: "Asterisk", description: said });
        process.stdout.write(`[sonda] Asterisk: ${said}\n`);
      }
    }
  } catch (error) {
    process.stdout.write(`[sonda] log do Asterisk não lido: ${error instanceof Error ? error.message : String(error)}\n`);
  }
}

/**
 * As extensões do `[from-trunk]` que casam com `exten`, na ordem da central (`dialplan show`). `null`
 * quando esta máquina não alcança o Docker da instalação: no CI, alcança, e a medida é obrigatória.
 */
function fromTrunkMatches(exten: string): string[] | null {
  try {
    const id = execFileSync("docker", ["ps", "-q", "--filter", "label=com.docker.compose.service=asterisk"], { encoding: "utf8" }).trim().split("\n")[0];
    if (!id) return null;
    const said = execFileSync("docker", ["exec", id, "asterisk", "-rx", `dialplan show ${exten}@from-trunk`], { encoding: "utf8" });
    process.stdout.write(`[sonda] dialplan show ${exten}@from-trunk:\n${said}\n`);
    return [...said.matchAll(/^\s*'([^']+)' =>/gm)].map((match) => match[1] ?? "");
  } catch (error) {
    process.stdout.write(`[sonda] dialplan não lido: ${error instanceof Error ? error.message : String(error)}\n`);
    return null;
  }
}

/** Um celular de Belo Horizonte que nenhum outro teste usa: quem liga, ou o número de uma linha. */
const mobile = (): string => `+55319${Array.from({ length: 8 }, () => randomInt(10)).join("")}`;

type CallRow = { id: string; agentId: string | null; direction: string; from: string | null; to: string | null; status: string; endReason: string | null };
type NoticeRow = { callId: string | null; body: string };

/** Repete a sonda (uma por segundo, até 20) até o código esperado; devolve a última resposta vista. */
async function until(probe: SipProbe, host: string, user: string, accept: (answer: ProbeAnswer) => boolean, attempts = 20): Promise<ProbeAnswer> {
  let answer = await probe.options(host, { user });
  for (let attempt = 1; attempt < attempts && !accept(answer); attempt++) {
    await new Promise((resolve) => setTimeout(resolve, 1000));
    answer = await probe.options(host, { user });
  }
  return answer;
}

/** O campo pelo começo do rótulo: o nome acessível também leva a dica, e "Provedor" aparece em outros rótulos. */
// Gravar linha confere a faixa, e a conferência tem limite por minuto por organização (10). Os
// testes deste arquivo gravam várias linhas na mesma organização; a gravação recusada só pelo
// limite (429 too_many_attempts) espera a janela passar e tenta de novo. O limite não é o assunto
// destes testes: ele tem o próprio em linha-faixa-sobreposta.spec.ts.
async function writeTrunk(write: () => Promise<APIResponse>): Promise<APIResponse> {
  let response = await write();
  for (let attempt = 0; attempt < 14 && response.status() === 429; attempt++) {
    expect(((await response.json()) as { error: { code: string } }).error.code).toBe("too_many_attempts");
    await new Promise((resolve) => setTimeout(resolve, 5000));
    response = await write();
  }
  return response;
}

const label = (text: string): RegExp => new RegExp(`^${text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`);
const section = (page: Page, name: string) => page.locator("section").filter({ has: page.getByRole("heading", { level: 2, name, exact: true }) });

// R14, fatia 2: a central só aceita a ligação de uma linha que vem dos endereços dela. Contra o
// Asterisk de verdade da instalação do runner, pela porta 5060/udp publicada. O runner não é a
// internet: a origem é o próprio runner, entrando pela porta publicada.
test("porta da telefonia: sem linha, recusa; a linha libera só o endereço dela; o resto é recusado", async ({ page }) => {
  test.setTimeout(240_000);
  const host = sipHost();
  const name = `Sonda ${unique()}`;
  const probe = await SipProbe.open(host);
  let trunkId: string | null = null;
  let registerId: string | null = null;
  let switchId: string | null = null;
  await signIn(page);
  try {
    // Sem linha no endereço da sonda: a central recusa (M1, origem que não casa com linha).
    const stranger = `sonda-${unique()}`;
    const noLine = await probe.options(host, { user: stranger });
    measured("M1 sem linha", noLine);
    expect(noLine.answered, "the telephony server did not answer the probe at all").toBe(true);
    expect(noLine.status).not.toBe(200);
    // M3: a central vê como origem o endereço de quem mandou, e não o da ponte do Docker.
    test.info().annotations.push({ type: "M3", description: `sonda saiu de ${probe.local.address}:${probe.local.port}; a central viu ${noLine.received}:${noLine.rport}` });
    expect(noLine.received).toBe(probe.local.address);

    // Uma linha por IP no endereço da sonda, cadastrada pela tela. O contato aponta para a porta da
    // sonda, que responde à qualificação da central (M2).
    await page.goto("/line");
    const form = section(page, line.newLine);
    await form.getByLabel(label(line.name)).fill(name);
    await form.getByLabel(label(line.host)).fill(`${host}:${probe.local.port}`);
    await form.getByLabel(label(line.authMode)).selectOption({ label: line.authIp });
    await form.getByRole("button", { name: line.saveLine }).click();
    const panel = section(page, name);
    await expect(panel.getByText(`${line.allowed}:`)).toBeVisible();
    await expect(panel).toContainText(host);
    await expect(panel).toContainText(line.allowedOthers);
    const listed = (await (await page.request.get("/api/v1/trunks")).json()) as { data: Array<{ id: string; name: string }> };
    trunkId = listed.data.find((entry) => entry.name === name)?.id ?? null;
    expect(trunkId).not.toBeNull();

    // A origem liberada passa: a central responde 200, reconhecendo pelo endereço e pelo nome da linha.
    const allowed = await until(probe, host, stranger, (answer) => answer.status === 200);
    measured("M1 linha no endereço da sonda", allowed);
    expect(allowed.status).toBe(200);
    const asLine = await until(probe, host, `trunk-${trunkId}`, (answer) => answer.status === 200);
    measured("M1 linha no endereço da sonda, apresentando-se como a linha", asLine);
    expect(asLine.status).toBe(200);

    // M2: a qualificação que a central manda ao endereço liberado tem resposta, e a linha fica
    // "Funcionando". A resposta à central não é barrada pelo filtro.
    await expect(async () => {
      await panel.getByRole("button", { name: line.test }).click();
      await expect(panel.getByText(line.status.ok, { exact: true })).toBeVisible({ timeout: 5_000 });
    }).toPass({ timeout: 120_000, intervals: [5_000] });
    const qualify = probe.seen.filter((request) => request.method === "OPTIONS");
    test.info().annotations.push({ type: "M2", description: `linha Funcionando; ${qualify.length} OPTIONS da central recebidos, de ${[...new Set(qualify.map((request) => request.from.address))].join(", ")}` });
    process.stdout.write(`[sonda] M2: linha Funcionando; OPTIONS da central vindos de ${qualify.map((request) => `${request.from.address}:${request.from.port}`).join(", ")}\n`);

    // A linha passa para outro endereço: a mesma origem agora é recusada, também quando se
    // apresenta com o nome da linha (M1: o nome no From não reconhece a linha).
    const elsewhere = "198.51.100.77";
    await panel.getByLabel(label(line.host)).fill(elsewhere);
    await panel.getByRole("button", { name: line.saveLine }).click();
    await expect(panel.getByText(`${line.allowed}:`).locator("..")).toContainText(elsewhere);
    const refusedAsLine = await until(probe, host, `trunk-${trunkId}`, (answer) => answer.answered && answer.status !== 200);
    measured("M1 linha em outro endereço, apresentando-se como a linha", refusedAsLine);
    expect(refusedAsLine.answered).toBe(true);
    expect(refusedAsLine.status).not.toBe(200);
    const refused = await probe.options(host, { user: stranger });
    measured("M1 linha em outro endereço", refused);
    expect(refused.status).not.toBe(200);
    const seen = [noLine, allowed, asLine, refusedAsLine, refused];

    // Uma linha por registro com um nome que nunca resolve (contrato 8): sem extras, a central recusa
    // tudo dela, e a tela diz isso. Ninguém entra por ela se apresentando com o nome da linha no From:
    // a central reconhece a linha por registro pelo `line`, e não pelo nome.
    const created = await page.request.post("/api/v1/trunks", {
      data: { name: `${name} registro`, host: "sip.invalid", username: "sonda", password: `sonda-${unique()}${unique()}`, authMode: "register" },
    });
    expect(created.status()).toBe(200);
    registerId = ((await created.json()) as { data: { id: string } }).data.id;
    const registerRow = async () =>
      ((await (await page.request.get("/api/v1/trunks")).json()) as { data: Array<{ id: string; status: string; matchExtra: string[]; inboundAllowed: string[] }> }).data.find((entry) => entry.id === registerId);
    // Esperar a aplicação (o aviso do nome) garante que a recusa abaixo não é da linha ainda não escrita.
    await expect.poll(async () => (await registerRow())?.status, { timeout: 60_000 }).toMatch(/^(warn|fail)$/);
    await page.reload();
    const registerPanel = section(page, `${name} registro`);
    await expect(registerPanel).toContainText(line.allowedNone);
    // O aviso do nome (`nameRefusesAll`) só sai com a linha "warn", e a conferência de saúde pode
    // trocá-lo por "o provedor não responde": a tradução dele é medida no teste de unidade da tela.
    const refusesAll = await probe.options(host, { user: `trunk-${registerId}` });
    measured("contrato 8: linha por registro com nome que não resolve, sem extras, apresentando-se só pelo nome da linha", refusesAll);
    expect(refusesAll.answered).toBe(true);
    expect(refusesAll.status).toBe(401);
    // Com um extra noutro endereço, a linha aceita só o extra, e a tela mostra a lista e o aviso.
    const patched = await page.request.patch(`/api/v1/trunks/${registerId}`, { data: { matchExtra: ["198.51.100.78"] } });
    expect(patched.status()).toBe(200);
    await expect.poll(registerRow, { timeout: 60_000 }).toMatchObject({ status: expect.stringMatching(/^(warn|fail)$/), matchExtra: ["198.51.100.78"], inboundAllowed: ["198.51.100.78"] });
    await page.reload();
    await expect(registerPanel.getByText(`${line.allowed}:`).locator("..")).toContainText("198.51.100.78");
    const byNameOnly = await probe.options(host, { user: `trunk-${registerId}` });
    measured("contrato 8: linha por registro com nome que não resolve e um extra, apresentando-se só pelo nome da linha", byNameOnly);
    expect(byNameOnly.answered).toBe(true);
    expect(byNameOnly.status).toBe(401);

    // O filtro vale para toda linha por registro (contrato 11), sem botão. O registro vai para uma
    // segunda sonda, no endereço da ponte do Docker da instalação: é dela o `permit`, e não da
    // primeira sonda. A segunda sonda guarda o `line` que a central põe no Contact do registro, e a
    // primeira o usa como a operadora o usaria. Com o `line` certo, a primeira sonda é recusada pelo
    // filtro; pedir à API para desligá-lo é recusado, e a recusa continua. Incluída em Endereços
    // extras pela tela, ela passa pelo `line` (o controle: a central reconhece a linha, e a recusa de
    // antes é do filtro), mas não pelo nome. Tirada de lá, é recusada de novo.
    const registrar = await SipProbe.open(bridgeAddress());
    try {
      const switchName = `${name} filtro`;
      const withName = await page.request.post("/api/v1/trunks", {
        data: { name: switchName, host: `${registrar.local.address}:${registrar.local.port}`, username: "sonda", password: `sonda-${unique()}${unique()}`, authMode: "register" },
      });
      expect(withName.status()).toBe(200);
      const born = ((await withName.json()) as { data: { id: string; inboundFilter: boolean } }).data;
      switchId = born.id;
      expect(born.inboundFilter).toBe(true);
      // O `line` mais novo: a central pode refazer o registro numa recarga, com outro `line`.
      const lineToken = (): string | undefined => registrar.seen.filter((request) => request.method === "REGISTER" && request.line !== undefined).at(-1)?.line;
      await expect.poll(lineToken, { timeout: 60_000 }).toBeDefined();
      test.info().annotations.push({ type: "registro", description: `REGISTER da central chegou à segunda sonda (${registrar.local.address}) com line` });
      await page.reload();
      const switchPanel = section(page, switchName);
      await expect(switchPanel).toContainText(line.allowedOthers);
      // Nenhum botão liga ou desliga o filtro.
      await expect(switchPanel.getByRole("button", { name: /filtro/i })).toHaveCount(0);
      const byLine = async (accept: (answer: ProbeAnswer) => boolean): Promise<ProbeAnswer> => {
        let answer = await probe.options(host, { user: stranger, line: lineToken() });
        for (let attempt = 1; attempt < 20 && !accept(answer); attempt++) {
          await new Promise((resolve) => setTimeout(resolve, 1000));
          answer = await probe.options(host, { user: stranger, line: lineToken() });
        }
        return answer;
      };
      const bornOn = await byLine((answer) => answer.answered && answer.status !== 200);
      measured("contrato 11: linha por registro, origem fora da lista, com o line do registro", bornOn);
      expect(bornOn.status).toBe(401);

      const switchOff = await page.request.patch(`/api/v1/trunks/${switchId}/inbound-filter`, { data: { enabled: false } });
      expect(switchOff.status()).toBe(409);
      expect(((await switchOff.json()) as { error: { code: string } }).error.code).toBe("filter_always_on");
      const stillRefused = await byLine((answer) => answer.answered && answer.status !== 200);
      measured("contrato 11: depois do pedido para desligar o filtro (409), origem fora da lista, com o line do registro", stillRefused);
      expect(stillRefused.status).toBe(401);

      // O endereço novo da operadora entra em Endereços extras, pela tela.
      await switchPanel.getByLabel(label(line.matchExtra)).fill(host);
      await switchPanel.getByRole("button", { name: line.saveLine }).click();
      await expect(switchPanel.getByText(`${line.allowed}:`).locator("..")).toContainText(host);
      const withExtra = await byLine((answer) => answer.status === 200);
      measured("contrato 11: mesma linha com a origem em Endereços extras, com o line do registro", withExtra);
      expect(withExtra.status).toBe(200);
      const extraByName = await probe.options(host, { user: `trunk-${switchId}` });
      measured("mesma linha com a origem em Endereços extras, apresentando-se só pelo nome da linha", extraByName);
      expect(extraByName.status).toBe(401);

      await switchPanel.getByLabel(label(line.matchExtra)).fill("");
      await switchPanel.getByRole("button", { name: line.saveLine }).click();
      await expect(switchPanel.getByText(`${line.allowed}:`).locator("..")).not.toContainText(host);
      const extraRemoved = await byLine((answer) => answer.answered && answer.status !== 200);
      measured("contrato 11: mesma linha com a origem tirada de Endereços extras, com o line do registro", extraRemoved);
      expect(extraRemoved.status).toBe(401);
      asteriskSaid([...seen, refusesAll, byNameOnly, bornOn, stillRefused, withExtra, extraByName, extraRemoved]);
    } finally {
      await registrar.close();
    }
  } finally {
    await probe.close();
    if (trunkId) await page.request.delete(`/api/v1/trunks/${trunkId}`);
    if (registerId) await page.request.delete(`/api/v1/trunks/${registerId}`);
    if (switchId) await page.request.delete(`/api/v1/trunks/${switchId}`);
  }
});

// DESA-544, fatia 1: a ligação de uma linha já reconhecida cujo destino não é número ("abc", o
// usuário da conta) entra no `[from-trunk]` e segue a regra do `s`: a linha de um número atende pelo
// agente dele; a de vários recusa, com o aviso. Antes, a central respondia 404 antes da Stasis, sem
// chamada nem aviso. Contra o Asterisk de verdade da instalação do runner.
test("porta da telefonia: o destino que não é número chega à linha reconhecida, e o desligamento não volta à Stasis", async ({ page }) => {
  test.setTimeout(300_000);
  const host = sipHost();
  const name = `Destino ${unique()}`;
  const probe = await SipProbe.open(host);
  const registrar = await SipProbe.open(bridgeAddress());
  const trunks: string[] = [];
  const numbers: string[] = [];
  const pending: InviteAnswer[] = [];
  // O número, guardado para sair antes da linha: a linha com número não se apaga (409).
  const addNumber = async (trunkId: string, number: string, agentId: string): Promise<void> => {
    const added = await page.request.post("/api/v1/phone-numbers", { data: { trunkId, number, agentId } });
    expect(added.status()).toBe(200);
    numbers.push(((await added.json()) as { data: { id: string } }).data.id);
  };
  await signIn(page);
  const callsFrom = async (from: string): Promise<CallRow[]> =>
    ((await (await page.request.get("/api/v1/calls")).json()) as { data: CallRow[] }).data.filter((call) => call.from === from);
  const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 4000));
  // Liga até a central levar a ligação à Stasis (a linha nova leva uns segundos para valer na
  // central): cada tentativa com quem liga diferente, para a contagem de chamadas ser só dela.
  const dial = async (from: SipProbe, to: string, line: () => string | undefined, accept: (answer: InviteAnswer, calls: CallRow[]) => boolean): Promise<{ answer: InviteAnswer; caller: string; calls: CallRow[] }> => {
    let last: { answer: InviteAnswer; caller: string; calls: CallRow[] } | null = null;
    for (let attempt = 0; attempt < 15; attempt++) {
      const caller = mobile();
      // O `line` mais novo a cada tentativa: a central refaz o registro numa recarga, com outro `line`.
      const answer = await from.invite(host, { to, from: caller, line: line() });
      pending.push(answer);
      let calls = await callsFrom(caller);
      for (let wait = 0; wait < 6 && calls.length === 0 && answer.answered; wait++) {
        await new Promise((resolve) => setTimeout(resolve, 500));
        calls = await callsFrom(caller);
      }
      last = { answer, caller, calls };
      if (accept(answer, calls)) return last;
      await answer.hangup();
      await new Promise((resolve) => setTimeout(resolve, 2000));
    }
    if (!last) throw new Error("no attempt was made");
    return last;
  };
  try {
    // O dialplan de verdade: "abc" cai só na extensão nova; o número continua só em _+X. e _X.; o
    // desligamento (h) não casa com nada, e por isso não volta à Stasis.
    const abc = fromTrunkMatches("abc");
    if (abc === null) {
      expect(process.env.CI, "in CI, the telephony server's dialplan must be readable through Docker").toBeFalsy();
      test.info().annotations.push({ type: "dialplan", description: "não lido: esta máquina não alcança o Docker da instalação" });
    } else {
      expect.soft(abc).toEqual(["_[a-zA-Z*#]."]);
      expect.soft(fromTrunkMatches("*123")).toEqual(["_[a-zA-Z*#]."]);
      expect.soft(fromTrunkMatches("+553133334444")).toEqual(["_+X."]);
      expect.soft(fromTrunkMatches("553133334444")).toEqual(["_X."]);
      expect.soft(fromTrunkMatches("s")).toEqual(["s"]);
      for (const special of ["h", "i", "t", "T", "e", "a", "o"]) expect.soft(fromTrunkMatches(special), special).toEqual([]);
    }

    const agent = await page.request.post("/api/v1/agents", { data: { name: `${name} agente`, engine: "simulated" } });
    expect(agent.status()).toBe(200);
    const agentId = ((await agent.json()) as { data: { id: string } }).data.id;

    // T4: de um endereço que não é de linha nenhuma, "abc" continua recusado, sem chamada.
    const strangerCaller = mobile();
    const stranger = await probe.invite(host, { to: "abc", from: strangerCaller });
    pending.push(stranger);
    measured("T4 endereço desconhecido, destino abc", stranger);
    expect(stranger.answered, "the telephony server did not answer the INVITE at all").toBe(true);
    expect(stranger.status).toBeGreaterThanOrEqual(300);
    await settle();
    expect(await callsFrom(strangerCaller)).toEqual([]);

    // A linha por registro de um número só, reconhecida pelo `line` do registro, como a operadora o
    // devolve. O registro vai para a segunda sonda, e a ligação sai da primeira com o `line` dela e o
    // endereço da primeira em Endereços extras: o caminho que o teste acima mede com o OPTIONS. Aqui
    // o que se mede é o dialplan, e não o filtro.
    const single = await writeTrunk(() => page.request.post("/api/v1/trunks", {
      data: { name: `${name} um número`, host: `${registrar.local.address}:${registrar.local.port}`, username: "sonda", password: `sonda-${unique()}${unique()}`, authMode: "register" },
    }));
    expect(single.status()).toBe(200);
    const singleId = ((await single.json()) as { data: { id: string } }).data.id;
    trunks.push(singleId);
    const singleNumber = mobile();
    await addNumber(singleId, singleNumber, agentId);
    const lineToken = (): string | undefined => registrar.seen.filter((request) => request.method === "REGISTER" && request.line !== undefined).at(-1)?.line;
    await expect.poll(lineToken, { timeout: 60_000 }).toBeDefined();
    const extra = await writeTrunk(() => page.request.patch(`/api/v1/trunks/${singleId}`, { data: { matchExtra: [host] } }));
    expect(extra.status()).toBe(200);
    expect(((await extra.json()) as { data: { inboundFilter: boolean } }).data.inboundFilter).toBe(true);

    // T1: "abc" pela linha de um número é atendido pelo agente do número (antes: 404).
    const answered = await dial(probe, "abc", lineToken, (answer) => answer.status === 200);
    measured("T1 linha de um número, destino abc", answered.answer);
    expect(answered.answer.status, "the call to 'abc' on a one-number line was not answered").toBe(200);
    expect(answered.calls).toMatchObject([{ direction: "inbound", agentId, to: singleNumber }]);
    // T3: a chamada atendida desliga, e nenhuma outra nasce dela.
    await answered.answer.hangup();
    await settle();
    expect.soft(await callsFrom(answered.caller)).toHaveLength(1);

    // T5: o número da linha, com "+", continua igual: atendido pelo mesmo agente, no mesmo número.
    const numeric = await dial(probe, singleNumber, lineToken, (answer) => answer.status === 200);
    measured("T5 linha de um número, destino numérico", numeric.answer);
    expect(numeric.answer.status).toBe(200);
    expect(numeric.calls).toMatchObject([{ direction: "inbound", agentId, to: singleNumber }]);
    await numeric.answer.hangup();
    await settle();
    expect.soft(await callsFrom(numeric.caller)).toHaveLength(1);

    // T2: a linha por IP de dois números, os dois com agente. "abc" não diz qual: recusa
    // `no_agent`, e o aviso no painel mostra o destino que veio.
    const double = await writeTrunk(() => page.request.post("/api/v1/trunks", { data: { name: `${name} dois números`, host: `${host}:${probe.local.port}`, authMode: "ip" } }));
    expect(double.status()).toBe(200);
    const doubleId = ((await double.json()) as { data: { id: string } }).data.id;
    trunks.push(doubleId);
    for (const number of [mobile(), mobile()]) await addNumber(doubleId, number, agentId);
    const refused = await dial(probe, "abc", () => undefined, (_answer, calls) => calls.length > 0);
    measured("T2 linha de dois números, destino abc", refused.answer);
    expect(refused.calls, "the call to 'abc' on a two-number line never reached the voice process").toMatchObject([{ status: "refused", endReason: "no_agent", to: null }]);
    expect(refused.answer.status).toBeGreaterThanOrEqual(300);
    const callId = refused.calls[0]?.id;
    const notices = ((await (await page.request.get("/api/v1/notifications")).json()) as { data: NoticeRow[] }).data.filter((notice) => notice.callId === callId);
    expect(notices).toHaveLength(1);
    expect(notices[0]?.body).toContain("“abc”");
    expect(notices[0]?.body).not.toMatch(/null|undefined/);
    // T3 também na recusa: o canal desligado dentro do `[from-trunk]` não entra de novo na Stasis.
    await settle();
    expect.soft(await callsFrom(refused.caller)).toHaveLength(1);
  } finally {
    for (const answer of pending) await answer.hangup().catch(() => undefined);
    await probe.close();
    await registrar.close();
    // Linha esquecida aqui fica "com falha" na saúde do sistema, e o teste da saúde vem depois.
    const left: string[] = [];
    for (const id of numbers) if ((await page.request.delete(`/api/v1/phone-numbers/${id}`)).status() !== 200) left.push(`number ${id}`);
    for (const id of trunks) if ((await page.request.delete(`/api/v1/trunks/${id}`)).status() !== 200) left.push(`line ${id}`);
    expect(left, "what this test created must be removed").toEqual([]);
  }
});

/** O id do contêiner do Asterisk da instalação, ou `null` quando esta máquina não alcança o Docker dela. */
function asteriskContainer(): string | null {
  try {
    return execFileSync("docker", ["ps", "-q", "--filter", "label=com.docker.compose.service=asterisk"], { encoding: "utf8" }).trim().split("\n")[0] || null;
  } catch {
    return null;
  }
}

/**
 * Tenta entrar na AMI de `host:port` com `secret`: devolve a resposta ao login (`Response: …`), ou o
 * erro da conexão (`ECONNREFUSED`, `timeout`).
 */
function amiLogin(host: string, port: number, secret: string): Promise<string> {
  return new Promise((resolve) => {
    const socket = connect({ host, port });
    let text = "";
    const done = (value: string): void => {
      socket.destroy();
      resolve(value);
    };
    socket.setTimeout(5000, () => done("timeout"));
    socket.on("error", (error: NodeJS.ErrnoException) => done(error.code ?? error.message));
    socket.on("connect", () => socket.write(`Action: Login\r\nUsername: deskvoice\r\nSecret: ${secret}\r\n\r\n`));
    socket.on("data", (chunk) => {
      text += chunk.toString("latin1");
      const response = /Response: (\w+)/.exec(text);
      if (response) done(`Response: ${response[1]}`);
    });
  });
}

// DESA-544, fatia 2a: a linha por registro com o filtro ligado recusa, antes do plano de discagem, a
// ligação que chega pelo `line` dela de um endereço fora da lista. O Asterisk publica a recusa na
// AMI interna, e o processo de voz grava de onde ela veio em `inbound_refused`, uma ligação por
// Call-ID, mesmo com o INVITE retransmitido. Contra o Asterisk de verdade da instalação do runner.
test("porta da telefonia: a ligação que o filtro da linha recusa fica gravada com o endereço de onde veio, uma vez por ligação", async ({ page }) => {
  test.setTimeout(300_000);
  const host = sipHost();
  const name = `Recusa ${unique()}`;
  const probe = await SipProbe.open(host);
  const registrar = await SipProbe.open(bridgeAddress());
  let trunkId: string | null = null;
  await signIn(page);
  try {
    // A AMI não sai da máquina: pelo endereço publicado da central, a 5038 não responde.
    const published = await amiLogin(host, 5038, "qualquer");
    test.info().annotations.push({ type: "AMI pelo endereço publicado", description: published });
    expect(published, "the AMI port must never be published").toMatch(/^(ECONNREFUSED|timeout|EHOSTUNREACH)$/);
    const container = asteriskContainer();
    if (container === null) {
      expect(process.env.CI, "in CI, the telephony server must be reachable through Docker").toBeFalsy();
    } else {
      // O manager.conf desta versão está montado, recarrega pelo módulo manager, e só aceita a senha certa.
      const reload = execFileSync("docker", ["exec", container, "asterisk", "-rx", "module reload manager"], { encoding: "utf8" });
      process.stdout.write(`[sonda] module reload manager: ${reload}\n`);
      expect(reload).toContain("reloaded successfully");
      const user = execFileSync("docker", ["exec", container, "asterisk", "-rx", "manager show user deskvoice"], { encoding: "utf8" });
      process.stdout.write(`[sonda] manager show user deskvoice:\n${user}\n`);
      expect(user).toMatch(/read perm:\s*security\b/);
      expect(user).toMatch(/write perm:\s*<none>/);
      const inside = execFileSync("docker", ["inspect", "--format", "{{range .NetworkSettings.Networks}}{{.IPAddress}} {{end}}", container], { encoding: "utf8" }).trim().split(/\s+/)[0] ?? "";
      expect(await amiLogin(inside, 5038, `errada-${unique()}`)).toBe("Response: Error");
    }

    // A linha por registro nasce com o filtro ligado; a lista é o endereço da segunda sonda, onde ela
    // registra. A primeira sonda liga pelo `line` do registro, de fora da lista.
    const created = await writeTrunk(() => page.request.post("/api/v1/trunks", {
      data: { name, host: `${registrar.local.address}:${registrar.local.port}`, username: "sonda", password: `sonda-${unique()}${unique()}`, authMode: "register" },
    }));
    expect(created.status()).toBe(200);
    const born = ((await created.json()) as { data: { id: string; inboundFilter: boolean } }).data;
    trunkId = born.id;
    expect(born.inboundFilter).toBe(true);
    const lineToken = (): string | undefined => registrar.seen.filter((request) => request.method === "REGISTER" && request.line !== undefined).at(-1)?.line;
    await expect.poll(lineToken, { timeout: 60_000 }).toBeDefined();
    // O REGISTER chegou: a central já tem o endpoint da linha, com o filtro. Uma ligação pelo `line`
    // do registro, de fora da lista, com o INVITE retransmitido duas vezes (e o ACK de cada resposta):
    // tudo com o mesmo Call-ID. Nada mais é mandado à central antes, para a conta ser só desta ligação.
    const call = await probe.invite(host, { to: "abc", from: mobile(), line: lineToken(), retransmit: 2 });
    measured("filtro ligado, INVITE pelo line, retransmitido", call);
    expect(call.answered).toBe(true);
    expect(call.status).toBeGreaterThanOrEqual(400);
    asteriskSaid([call]);

    type Row = { id: string; inboundRefused?: Record<string, { at: string; calls: number }>; inboundSeen?: Record<string, unknown>; inboundAllowed?: string[] };
    const row = async (): Promise<Row | undefined> => ((await (await page.request.get("/api/v1/trunks")).json()) as { data: Row[] }).data.find((entry) => entry.id === trunkId);
    // A voz grava em lote, no máximo uma vez por minuto por linha.
    await expect.poll(async () => (await row())?.inboundRefused?.[host]?.calls, { timeout: 150_000, intervals: [5_000] }).toBe(1);
    const first = await row();
    test.info().annotations.push({ type: "inbound_refused", description: JSON.stringify(first?.inboundRefused) });
    process.stdout.write(`[sonda] inbound_refused: ${JSON.stringify(first?.inboundRefused)}\n`);
    expect(Object.keys(first?.inboundRefused ?? {})).toEqual([host]);
    // Recusada antes do plano de discagem, a ligação não entrou: nada em `inbound_seen`.
    expect(first?.inboundSeen).toEqual({});

    // Fatia 2b (T4): a tela Linha mostra de onde veio a ligação recusada, fora da lista, sem botão.
    await page.goto("/line");
    const panel = section(page, name);
    await expect(panel).toContainText(line.refusedTitle);
    const refusedRow = panel.locator("li").filter({ hasText: host });
    await expect(refusedRow).toContainText(line.seenCallsOne.split(",")[0] ?? "");
    await expect(refusedRow).toContainText(line.seenOutside);
    await expect(refusedRow.getByRole("button")).toHaveCount(0);
    await expect(panel).toContainText(line.refusedHint);
    // A Saúde da sessão: a linha com problema vence a recusa, e outra linha da instalação de teste
    // pode estar com problema; com todas em ordem, o aviso é o desta recusa.
    const trunkHealth = ((await (await page.request.get("/api/v1/system/health")).json()) as { data: { trunk: { reason: string; params: Record<string, unknown> } } }).data.trunk;
    test.info().annotations.push({ type: "saúde da linha", description: JSON.stringify(trunkHealth) });
    if (trunkHealth.reason !== "trunk_down") expect(trunkHealth).toMatchObject({ reason: "trunk_refused", params: { line: name, address: host } });

    // Mais uma ligação retransmitida, no minuto seguinte: soma exatamente uma.
    const again = await probe.invite(host, { to: "abc", from: mobile(), line: lineToken(), retransmit: 2 });
    measured("filtro ligado, segunda ligação retransmitida", again);
    expect(again.status).toBeGreaterThanOrEqual(400);
    await expect.poll(async () => (await row())?.inboundRefused?.[host]?.calls, { timeout: 150_000, intervals: [5_000] }).toBe(2);

    // O operador inclui o endereço em Endereços extras: a recusa continua na tela, agora com o selo
    // "já está na lista" (tom ok), e o aviso da recusa some da Saúde da sessão.
    expect((await writeTrunk(() => page.request.patch(`/api/v1/trunks/${trunkId}`, { data: { matchExtra: [host] } }))).status()).toBe(200);
    await expect.poll(async () => (await row())?.inboundAllowed ?? [], { timeout: 60_000, intervals: [2_000] }).toContain(host);
    await page.goto("/line");
    const includedRow = section(page, name).locator("li").filter({ hasText: host });
    const included = includedRow.getByText(line.refusedInList, { exact: true });
    await expect(included).toBeVisible();
    await expect(included).toHaveClass(/\bbg-ok-soft\b/);
    await expect(includedRow).not.toContainText(line.seenOutside);
    const afterHealth = ((await (await page.request.get("/api/v1/system/health")).json()) as { data: { trunk: { reason: string } } }).data.trunk;
    test.info().annotations.push({ type: "saúde da linha depois de incluir", description: JSON.stringify(afterHealth) });
    expect(afterHealth.reason).not.toBe("trunk_refused");
  } finally {
    await probe.close();
    await registrar.close();
    if (trunkId) expect((await page.request.delete(`/api/v1/trunks/${trunkId}`)).status()).toBe(200);
  }
});
