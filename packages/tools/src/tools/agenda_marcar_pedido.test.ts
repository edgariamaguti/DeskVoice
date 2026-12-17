import { describe, expect, it } from "vitest";
import { contextoDaAgenda, crmSimulado, QUEM_LIGOU } from "../../test/agenda";
import { createAgendaMarcarPedido } from "./agenda_marcar_pedido";

const PEDIDO = { service_type: "Consulta", day: "2026-11-18", time: "14:00", confirmed: true };

describe("agenda_marcar_pedido", () => {
  it("horário livre: confere e marca numa ida só, para o número da ligação", async () => {
    const crm = crmSimulado();

    const result = await createAgendaMarcarPedido({ agenda: crm }).run(PEDIDO, contextoDaAgenda());

    expect(result).toMatchObject({ ok: true, data: { startsAt: "2026-11-18T14:00:00-03:00" } });
    expect(crm.pedidos.pedidosDiretos).toEqual([{ serviceType: "Consulta", day: "2026-11-18", time: "14:00", callerE164: QUEM_LIGOU, callId: "call-1" }]);
    expect(crm.compromissos.size).toBe(1);
  });

  it("horário ocupado: nada é gravado, e os livres do mesmo dia vão na fala para oferecer", async () => {
    const crm = crmSimulado();

    const result = await createAgendaMarcarPedido({ agenda: crm }).run({ ...PEDIDO, time: "11:00" }, contextoDaAgenda());

    expect(result).toMatchObject({ ok: false, noEffect: true, data: { booked: false, alternatives: [{ startsAt: "2026-11-18T09:00:00-03:00" }, { startsAt: "2026-11-18T14:00:00-03:00" }] } });
    expect(result.message).toContain("nada foi marcado");
    expect(result.message).toContain("agenda_marcar");
    expect(crm.compromissos.size).toBe(0);
  });

  it("dia sem nenhum livre: não inventa horário", async () => {
    const crm = crmSimulado();

    const result = await createAgendaMarcarPedido({ agenda: crm }).run({ ...PEDIDO, day: "2026-11-20" }, contextoDaAgenda());

    expect(result).toMatchObject({ ok: false, data: { alternatives: [] } });
    expect(result.message).toContain("agenda_horarios_livres");
  });

  it("sem a confirmação em voz alta, não chama a agenda", async () => {
    const crm = crmSimulado();

    const result = await createAgendaMarcarPedido({ agenda: crm }).run({ ...PEDIDO, confirmed: false }, contextoDaAgenda());

    expect(result).toMatchObject({ ok: false, noEffect: true });
    expect(crm.pedidos.pedidosDiretos).toEqual([]);
  });

  it("número oculto: não marca", async () => {
    const crm = crmSimulado();

    const result = await createAgendaMarcarPedido({ agenda: crm }).run(PEDIDO, contextoDaAgenda("pt-BR", { direction: "inbound", from_e164: null, to_e164: "+5531300000000" }));

    expect(result.ok).toBe(false);
    expect(crm.pedidos.pedidosDiretos).toEqual([]);
  });

  it("a equipe ainda confirma: a fala não diz reservado", async () => {
    const crm = crmSimulado({ awaitingConfirmation: true });

    const result = await createAgendaMarcarPedido({ agenda: crm }).run(PEDIDO, contextoDaAgenda());

    expect(result.message).toContain("a equipe ainda confirma");
  });

  it("escreve fora: numa sessão sem efeitos reais o runTool a segura (#774)", () => {
    expect(createAgendaMarcarPedido().effect).toBe("outside");
  });

  it("dia e hora fora do formato: o modelo é recusado antes de qualquer coisa", () => {
    const schema = createAgendaMarcarPedido().inputSchema;
    expect(schema.safeParse({ ...PEDIDO, day: "18/11/2026" }).success).toBe(false);
    expect(schema.safeParse({ ...PEDIDO, time: "2pm" }).success).toBe(false);
  });
});
