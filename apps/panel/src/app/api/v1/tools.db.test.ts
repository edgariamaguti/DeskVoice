import { encryptSecret, withOrg } from "@deskvoice/core";
import { afterAll, describe, expect, it } from "vitest";
import { SECRET_KEY, call, createOrganization, createUser, startPanel } from "../../../../test/kit";
import { GET as tools } from "./tools/route";

const panel = startPanel();
afterAll(() => panel.close());

const AGENDA = ["agenda_horarios_livres", "agenda_marcar", "agenda_remarcar"];

const names = async (cookie: string): Promise<string[]> => {
  const result = await call(tools, { cookie });
  expect(result.status).toBe(200);
  return (result.data as Array<{ name: string }>).map((tool) => tool.name);
};

// A fiação da rota (issue 775): `hasOrgAgenda` e `listTools(flag)` têm testes próprios, mas sem este
// trocar a rota por `listTools(true)` ou `listTools()` não reprovaria nada.
describe("the tools list", () => {
  it("offers the schedule tools only to the organization of the session that saved the CRM address", async () => {
    const without = await createOrganization(panel.app, "tools without crm");
    const withoutTools = await names((await createUser(panel.app, without, "owner")).cookie);
    expect(withoutTools.length).toBeGreaterThan(0);
    for (const name of AGENDA) expect(withoutTools).not.toContain(name);

    const withCrm = await createOrganization(panel.app, "tools with crm");
    await withOrg(panel.app, withCrm, (q) =>
      q.exec("insert into settings (organization_id, key, value, secret) values ($1, 'whatsapp.connector', $2, true)", [
        withCrm,
        JSON.stringify({ type: "deskcomm", url: "https://crm.example.com/api/v1/whatsapp/send", token: encryptSecret("dsk_token", SECRET_KEY), crmUrl: "https://crm.example.com" }),
      ]),
    );
    const withTools = await names((await createUser(panel.app, withCrm, "owner")).cookie);
    for (const name of AGENDA) expect(withTools).toContain(name);
    // A lista da outra organização não mudou porque esta ligou o CRM.
    expect(await names((await createUser(panel.app, without, "owner")).cookie)).toEqual(withoutTools);
  });
});
