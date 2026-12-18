// A agenda é da organização da ligação (fatia 1b da #330, regra 1 da resposta de desenho de
// 24/11/2026): as ferramentas de agenda instaladas sem cliente no processo (`available: false`) só
// chegam ao motor quando a organização ligou a agenda do CRM.
import { type Tool } from "@deskvoice/tools";
import { describe, expect, it } from "vitest";
import { createAgendaHorariosLivres } from "../../../packages/tools/src/tools/agenda_horarios_livres";
import { createAgendaMarcar } from "../../../packages/tools/src/tools/agenda_marcar";
import { createAgendaRemarcar } from "../../../packages/tools/src/tools/agenda_remarcar";
import endCall from "../../../packages/tools/src/tools/end_call";
import type { Logger } from "./log";
import { enabledToolsFor } from "./session-config";

const AGENDA = ["agenda_horarios_livres", "agenda_marcar", "agenda_remarcar"];
// Como na instalação: as de agenda sem cliente no processo.
const installed = new Map<string, Tool>(
  [createAgendaHorariosLivres(), createAgendaMarcar(), createAgendaRemarcar(), endCall].map((tool) => [tool.name, tool as Tool]),
);
const silent: Logger = () => undefined;
const names = (agenda: boolean | undefined, marked = [...AGENDA, "end_call"]) =>
  [...enabledToolsFor({ installed, names: marked, targets: [], canTransfer: true, returned: false, ...(agenda !== undefined && { agenda }), log: silent }).keys()];

describe("enabledToolsFor com a agenda da organização", () => {
  it("instaladas sem cliente, as de agenda declaram available: false e needsAgenda: true", () => {
    for (const name of AGENDA) expect(installed.get(name)).toMatchObject({ available: false, needsAgenda: true });
  });

  it("sem a agenda da organização, as de agenda marcadas não chegam ao motor, como antes", () => {
    expect(names(undefined)).toEqual(["end_call"]);
    expect(names(false)).toEqual(["end_call"]);
  });

  it("com a agenda da organização, as marcadas chegam ao motor", () => {
    expect(names(true)).toEqual([...AGENDA, "end_call"]);
  });

  it("com a agenda da organização, a de agenda não marcada no agente continua fora", () => {
    expect(names(true, ["agenda_horarios_livres", "end_call"])).toEqual(["agenda_horarios_livres", "end_call"]);
  });

  it("a agenda da organização não libera outra ferramenta com available: false", () => {
    const off: Tool = { ...(endCall as Tool), name: "desligada", available: false };
    const tools = enabledToolsFor({ installed: new Map([["desligada", off]]), names: ["desligada"], targets: [], canTransfer: true, returned: false, agenda: true, log: silent });
    expect([...tools.keys()]).toEqual([]);
  });
});
