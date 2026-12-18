import { describe, expect, it } from "vitest";
import { EMPTY_NEW_NUMBER, newNumberBody } from "./new-number";

describe("cadastro de número novo", () => {
  it("leva o nome de origem junto com o número, a linha e quem atende", () => {
    expect(newNumberBody({ number: "(31) 3222-1100", trunkId: "", agentId: "agente-1", sourceLabel: "Perfil do Google" }, "linha-1")).toEqual({
      number: "(31) 3222-1100",
      trunkId: "linha-1",
      agentId: "agente-1",
      sourceLabel: "Perfil do Google",
    });
  });

  it("sem nome e sem agente: manda o branco, que a API grava como sem origem, e ninguém atendendo", () => {
    expect(newNumberBody({ ...EMPTY_NEW_NUMBER, number: "+5531322211000" }, "linha-1")).toEqual({ number: "+5531322211000", trunkId: "linha-1", agentId: null, sourceLabel: "" });
  });

  it("o formulário vazio começa sem nome de origem", () => {
    expect(EMPTY_NEW_NUMBER.sourceLabel).toBe("");
  });
});
