import { z } from "zod";
import { callerOf } from "../agenda-caller";
import { agendaFailure, agendaNoCallerNumber, agendaNotWired, agendaWaitLine, speakSlot } from "../agenda-speech";
import { defineTool } from "../define-tool";
import type { ToolDeps } from "../deps";

/** Alternativas que vão na fala quando o horário pedido está ocupado. */
const SPOKEN_ALTERNATIVES = 3;

export function createAgendaMarcarPedido(deps: ToolDeps = {}) {
  return defineTool({
    name: "agenda_marcar_pedido",
    effect: "outside",
    available: deps.agenda !== undefined,
    needsAgenda: true,
    description:
      "Confere e marca, numa chamada só, o dia e a hora que a própria pessoa disse (\"quinta às duas da tarde\"). Leia em voz alta o dia e a hora que entendeu e, só depois do sim dela, chame com confirmed=true. Se o horário estiver livre, fica marcado; se não estiver, nada é gravado e voltam os horários livres do mesmo dia para oferecer. Passe o dia civil (YYYY-MM-DD) e a hora local (HH:mm) como a pessoa disse, sem converter fuso. NÃO use quando ela ainda não disse a hora (use agenda_horarios_livres), nem para trocar um horário que ela já tem (use agenda_compromissos e agenda_remarcar): aqui nasce um compromisso novo e o antigo continua.",
    inputSchema: z.object({
      service_type: z.string().min(1).max(200).describe("O tipo de atendimento, como o operador cadastrou na agenda."),
      day: z
        .string()
        .regex(/^\d{4}-\d{2}-\d{2}$/)
        .describe("O dia que a pessoa pediu, em YYYY-MM-DD, no calendário de quem atende."),
      time: z
        .string()
        .regex(/^\d{1,2}:\d{2}$/)
        .describe("A hora local que a pessoa pediu, em HH:mm (24 horas). Ex.: 14:00. Nunca some nem subtraia horas por causa de fuso."),
      confirmed: z
        .boolean()
        .describe("Só `true` depois de ler o dia e a hora em voz alta e a pessoa confirmar. Sem isso, nada é gravado."),
    }),
    async run(input, ctx) {
      if (input.confirmed !== true) {
        return {
          ok: false,
          noEffect: true,
          message:
            "Nada foi marcado: falta a confirmação da pessoa. Leia em voz alta o dia e a hora que entendeu, pergunte se pode marcar e, " +
            "só depois do sim dela, chame de novo com confirmed=true.",
        };
      }

      const client = ctx.agenda ?? deps.agenda;
      if (!client) return { ok: false, noEffect: true, message: agendaNotWired("o horário não foi marcado") };

      const callerE164 = await callerOf(ctx);
      if (callerE164 === null) return { ok: false, noEffect: true, message: agendaNoCallerNumber() };

      ctx.say(agendaWaitLine("booking", ctx.language));
      try {
        const result = await client.bookAt({ serviceType: input.service_type, day: input.day, time: input.time, callerE164, callId: ctx.callId });
        if (!result.booked) {
          const data = { booked: false, timezone: result.timezone, alternatives: result.alternatives };
          if (result.alternatives.length === 0) {
            return {
              ok: false,
              noEffect: true,
              message:
                `${input.time} não está livre em ${input.day}, e nada foi marcado. A agenda não tem outro horário livre nesse dia: ` +
                "pergunte outro dia e consulte com agenda_horarios_livres, ou anote o pedido para a equipe (create_task).",
              data,
            };
          }
          const spoken = result.alternatives
            .slice(0, SPOKEN_ALTERNATIVES)
            .map((slot) => speakSlot(slot.startsAt, result.timezone, ctx.language))
            .join("; ");
          return {
            ok: false,
            noEffect: true,
            message:
              `${input.time} não está livre em ${input.day}, e nada foi marcado. Ofereça os horários livres desse mesmo dia, um por vez: ${spoken}. ` +
              "Depois que ela escolher e confirmar em voz alta, chame agenda_marcar com o horário exato de data.alternatives e confirmed=true.",
            data,
          };
        }

        const { appointment } = result;
        return {
          ok: true,
          message: appointment.awaitingConfirmation
            ? "O horário ficou separado, mas a equipe ainda confirma. Diga à pessoa que separou o dia e a hora que ela pediu " +
              "e que a equipe confirma. NÃO diga que está confirmado, reservado nem garantido. " +
              "Guarde o identificador do agendamento para uma remarcação."
            : "Horário marcado. Confirme com a pessoa o dia e a hora e diga que o horário está reservado. " +
              "Guarde o identificador do agendamento para uma remarcação.",
          data: { appointmentId: appointment.id, startsAt: appointment.startsAt, awaitingConfirmation: appointment.awaitingConfirmation },
        };
      } catch (error) {
        return agendaFailure(error, "o horário não foi marcado", "o horário");
      }
    },
  });
}

export default createAgendaMarcarPedido();
