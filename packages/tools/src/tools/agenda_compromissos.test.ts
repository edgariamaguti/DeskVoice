import { describe, expect, it } from "vitest";
import { contextoDaAgenda, crmSimulado, QUEM_LIGOU } from "../../test/agenda";
import { createAgendaCompromissos } from "./agenda_compromissos";

describe("agenda_compromissos", () => {
  it("lê os compromissos de quem está na linha, pelo número da ligação, e devolve o identificador para remarcar", async () => {
    const crm = crmSimulado();
    const marcado = await crm.book({ serviceType: "Consulta", startsAt: "2026-11-18T09:00:00-03:00", callerE164: QUEM_LIGOU, callId: "call-0" });
    await crm.book({ serviceType: "Consulta", startsAt: "2026-11-18T14:00:00-03:00", callerE164: "+5531900000000", callId: "call-0" });

    const result = await createAgendaCompromissos({ agenda: crm }).run({}, contextoDaAgenda());

    expect(result.ok).toBe(true);
    expect(crm.pedidos.consultas).toEqual([{ callerE164: QUEM_LIGOU, callId: "call-1" }]);
    expect(result.data).toMatchObject({ appointments: [{ id: marcado.id, startsAt: "2026-11-18T09:00:00-03:00" }], hasMore: false });
    expect(result.message).toContain("agenda_remarcar");
    expect(result.message).toContain("quarta-feira");
    // O compromisso de outro número não aparece nem na fala.
    expect(result.message).not.toContain("14:00");
  });

  it("ligação feita: quem está na linha é o número chamado", async () => {
    const crm = crmSimulado();
    await crm.book({ serviceType: "Consulta", startsAt: "2026-11-18T09:00:00-03:00", callerE164: QUEM_LIGOU, callId: "call-0" });

    const ctx = contextoDaAgenda("pt-BR", { direction: "outbound", from_e164: "+5531300000000", to_e164: QUEM_LIGOU });
    const result = await createAgendaCompromissos({ agenda: crm }).run({}, ctx);

    expect(crm.pedidos.consultas).toEqual([{ callerE164: QUEM_LIGOU, callId: "call-1" }]);
    expect(result.data).toMatchObject({ appointments: [{ startsAt: "2026-11-18T09:00:00-03:00" }] });
  });

  it("ligação recebida sem a opção de confiar no número exibido: não consulta a agenda e anota para a equipe", async () => {
    const crm = crmSimulado();
    await crm.book({ serviceType: "Consulta", startsAt: "2026-11-18T09:00:00-03:00", callerE164: QUEM_LIGOU, callId: "call-0" });

    const ctx = contextoDaAgenda("pt-BR", undefined, false);
    const result = await createAgendaCompromissos({ agenda: crm }).run({}, ctx);

    expect(result.ok).toBe(false);
    expect(crm.pedidos.consultas).toEqual([]);
    expect(result.data).toBeUndefined();
    expect(result.message).toContain("create_task");
    expect(ctx.said).toEqual([]);
  });

  it("ligação feita sem a opção de confiar no número exibido: consulta, porque o número foi discado pela central", async () => {
    const crm = crmSimulado();
    await crm.book({ serviceType: "Consulta", startsAt: "2026-11-18T09:00:00-03:00", callerE164: QUEM_LIGOU, callId: "call-0" });

    const ctx = contextoDaAgenda("pt-BR", { direction: "outbound", from_e164: "+5531300000000", to_e164: QUEM_LIGOU }, false);
    const result = await createAgendaCompromissos({ agenda: crm }).run({}, ctx);

    expect(crm.pedidos.consultas).toEqual([{ callerE164: QUEM_LIGOU, callId: "call-1" }]);
    expect(result.data).toMatchObject({ appointments: [{ startsAt: "2026-11-18T09:00:00-03:00" }] });
  });

  it("sem compromisso no número: não afirma que a pessoa não tem horário", async () => {
    const crm = crmSimulado();

    const result = await createAgendaCompromissos({ agenda: crm }).run({}, contextoDaAgenda());

    expect(result).toMatchObject({ ok: true, data: { appointments: [] } });
    expect(result.message).toContain("NÃO diga que ela não tem horário");
  });

  it("horário que a equipe ainda confirma é dito assim", async () => {
    const crm = crmSimulado({ awaitingConfirmation: true });
    await crm.book({ serviceType: "Consulta", startsAt: "2026-11-18T09:00:00-03:00", callerE164: QUEM_LIGOU, callId: "call-0" });

    const result = await createAgendaCompromissos({ agenda: crm }).run({}, contextoDaAgenda());

    expect(result.message).toContain("a equipe ainda confirma");
  });

  it("número oculto: não consulta a agenda", async () => {
    const crm = crmSimulado();

    const ctx = contextoDaAgenda("pt-BR", { direction: "inbound", from_e164: null, to_e164: "+5531300000000" });
    const result = await createAgendaCompromissos({ agenda: crm }).run({}, ctx);

    expect(result.ok).toBe(false);
    expect(crm.pedidos.consultas).toEqual([]);
    expect(ctx.said).toEqual([]);
  });

  it("agenda fora do ar: a ligação segue, sem exceção", async () => {
    const crm = crmSimulado();
    crm.foraDoAr();

    const result = await createAgendaCompromissos({ agenda: crm }).run({}, contextoDaAgenda());

    expect(result.ok).toBe(false);
    expect(result.message).toContain("não respondeu");
  });

  it("agente em inglês: a espera sai em inglês", async () => {
    const crm = crmSimulado();
    const ctx = contextoDaAgenda("en-US");

    await createAgendaCompromissos({ agenda: crm }).run({}, ctx);

    expect(ctx.said).toEqual(["One moment, I'm checking the schedule."]);
  });
});
