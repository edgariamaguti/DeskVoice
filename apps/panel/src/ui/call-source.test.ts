import { describe, expect, it } from "vitest";
import { ALL_SOURCES, NO_SOURCE, matchesSource, sourcesOf } from "./call-source";

describe("filtro por origem da ligação (issue 801)", () => {
  const calls = [{ sourceLabel: "Site" }, { sourceLabel: null }, { sourceLabel: "Perfil do Google" }, { sourceLabel: "Site" }];

  it("lista cada nome uma vez, em ordem, sem as ligações sem nome", () => {
    expect(sourcesOf(calls)).toEqual(["Perfil do Google", "Site"]);
    expect(sourcesOf([{ sourceLabel: null }])).toEqual([]);
  });

  it("todas passam sem filtro", () => {
    expect(calls.filter((call) => matchesSource(call, ALL_SOURCES))).toHaveLength(4);
  });

  it("um nome deixa só as ligações dele", () => {
    expect(calls.filter((call) => matchesSource(call, "Site"))).toEqual([{ sourceLabel: "Site" }, { sourceLabel: "Site" }]);
  });

  it("sem origem deixa só as ligações de número sem nome", () => {
    expect(calls.filter((call) => matchesSource(call, NO_SOURCE))).toEqual([{ sourceLabel: null }]);
  });
});
