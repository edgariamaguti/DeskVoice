// A agenda é da organização (fatia 1b da #330, regra 1 da resposta de desenho de 24/11/2026): o
// cliente sai do conector `deskcomm` com o endereço do CRM da própria organização, e o de uma nunca
// fala com o CRM de outra.
import { encryptSecret, withOrg, type OrgQuery } from "@deskvoice/core";
import { afterAll, describe, expect, it } from "vitest";
import { createOrganization, openTestDbs } from "../../core/test/helpers";
import { fakeFetch, fakeLookup, putSetting, secretKey } from "../test/helpers";
import { AgendaError } from "./connectors/agenda";
import { ConnectorTokenUnreadableError, hasOrgAgenda, loadOrgAgenda } from "./connectors/org-agenda";

const { app, owner } = openTestDbs();
afterAll(async () => {
  await app.close();
  await owner.close();
});

const clock = { now: () => new Date("2030-05-10T12:00:00Z") };
const deskcomm = (crmUrl: string | undefined, token: string) => ({
  type: "deskcomm",
  url: "https://crm.example.com/api/v1/whatsapp/send",
  token: encryptSecret(token, secretKey),
  ...(crmUrl !== undefined && { crmUrl }),
});

async function org(label: string, connector?: Record<string, unknown>): Promise<string> {
  const id = await createOrganization(app, label);
  if (connector) await putSetting(app, id, "whatsapp.connector", connector);
  return id;
}

const read = <T>(organizationId: string, fn: (q: OrgQuery) => Promise<T>): Promise<T> => withOrg(app, organizationId, fn);

describe("a agenda da organização", () => {
  it("sem conector, com o webhook ou com o deskcomm sem endereço do CRM: sem agenda", async () => {
    for (const [label, connector] of [
      ["agenda-sem-conector", undefined],
      ["agenda-webhook", { type: "webhook", url: "https://hook.example.com", token: encryptSecret("t", secretKey) }],
      ["agenda-deskcomm-sem-crm", deskcomm(undefined, "dsk_a")],
    ] as const) {
      const id = await org(label, connector);
      expect(await read(id, (q) => hasOrgAgenda(q))).toBe(false);
      expect(await read(id, (q) => loadOrgAgenda(q, secretKey, { clock }))).toBeNull();
    }
  });

  it("o cliente de cada organização fala com o CRM dela, com o token dela", async () => {
    const a = await org("agenda-org-a", deskcomm("https://crm-a.example.com", "dsk_token_a"));
    const b = await org("agenda-org-b", deskcomm("https://crm-b.example.com", "dsk_token_b"));
    expect(await read(a, (q) => hasOrgAgenda(q))).toBe(true);

    for (const [id, host, token] of [
      [a, "crm-a.example.com", "dsk_token_a"],
      [b, "crm-b.example.com", "dsk_token_b"],
    ] as const) {
      // O CRM responde 500: o cliente rejeita, e o teste lê para onde o pedido foi.
      const net = fakeFetch(() => new Response("erro", { status: 500 }));
      const client = await read(id, (q) => loadOrgAgenda(q, secretKey, { clock, net: { fetch: net.fetch, lookup: fakeLookup() } }));
      expect(client).not.toBeNull();
      const consulta = client?.freeSlots({ serviceType: "Visita", from: "2030-05-11T12:00:00Z", to: "2030-05-12T12:00:00Z", callId: "c" });
      await expect(consulta).rejects.toBeInstanceOf(AgendaError);
      expect(net.requests.length).toBeGreaterThan(0);
      for (const request of net.requests) {
        expect(new URL(request.url).host).toBe(host);
        expect(request.headers.authorization).toBe(`Bearer ${token}`);
      }
    }
  });

  it("configuração malformada é erro, e não agenda desligada em silêncio", async () => {
    const id = await org("agenda-malformada", { type: "deskcomm", crmUrl: "https://crm.example.com" });
    const failure = read(id, (q) => loadOrgAgenda(q, secretKey, { clock }));
    await expect(failure).rejects.toThrow(/malformed/);
    // Malformada não é token que não abre: a Saúde manda colar o token só no segundo caso.
    await expect(failure).rejects.not.toBeInstanceOf(ConnectorTokenUnreadableError);
  });

  it("o token gravado com outra chave tem erro próprio, com a causa e sem o token na mensagem", async () => {
    const id = await org("agenda-outra-chave", { ...deskcomm("https://crm.example.com", "dsk_segredo"), token: encryptSecret("dsk_segredo", Buffer.alloc(32, 9)) });
    const error: unknown = await read(id, (q) => loadOrgAgenda(q, secretKey, { clock })).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ConnectorTokenUnreadableError);
    expect((error as Error).cause).toBeInstanceOf(Error);
    expect((error as Error).message).not.toContain("dsk_segredo");
  });
});
