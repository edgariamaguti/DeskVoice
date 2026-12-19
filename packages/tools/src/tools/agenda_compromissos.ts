import { z } from "zod";
import { AGENDA_TRUST_CALLER_ID_KEY, callerLineOf } from "../agenda-caller";
import { agendaFailure, agendaNotWired, agendaWaitLine, speakSlot } from "../agenda-speech";
import { defineTool } from "../define-tool";
import type { ToolDeps } from "../deps";
import { readSetting } from "../settings";

/** Compromissos que vão na fala. O resto fica em `data.appointments`. */
const SPOKEN_APPOINTMENTS = 3;

export function createAgendaCompromissos(deps: ToolDeps = {}) {
  return defineTool({
    name: "agenda_compromissos",
    available: deps.agenda !== undefined,
    needsAgenda: true,
    description:
      "Lista os compromissos que a pessoa na linha já tem marcados na agenda, do agora em diante, pelo número da ligação. Use quando ela quiser remarcar, confirmar ou saber quando é o horário dela e você não tiver o identificador do agendamento: o identificador que volta aqui é o que agenda_remarcar pede. NÃO use para procurar horário livre (use agenda_horarios_livres), nem para marcar ou trocar nada: esta ferramenta só lê. NÃO leia em voz alta o identificador.",
    inputSchema: z.object({}),
    async run(_input, ctx) {
      const client = ctx.agenda ?? deps.agenda;
      if (!client) return { ok: false, message: agendaNotWired("os compromissos não foram consultados") };

      const line = await callerLineOf(ctx);
      const callerE164 = line.e164;
      if (callerE164 === null) {
        return {
          ok: false,
          message:
            "O número de quem está na linha não está disponível (número oculto ou ligação sem número), e os compromissos não foram consultados. " +
            "Pergunte o dia e a hora que a pessoa tem marcados e anote o pedido para a equipe (create_task).",
        };
      }

      // O número exibido na ligação recebida pode ser forjado: sem a opção da agenda, nada é lido por ele.
      // Na ligação feita, fomos nós que discamos o número.
      if (line.inbound && (await readSetting(ctx.q, AGENDA_TRUST_CALLER_ID_KEY)) !== true) {
        return {
          ok: false,
          message:
            "Esta central não confia no número exibido nas ligações recebidas, e os compromissos não foram consultados. " +
            "Pergunte o dia e a hora que a pessoa tem marcados e anote o pedido para a equipe (create_task). Não diga a ela que a central não confia no número.",
        };
      }

      ctx.say(agendaWaitLine("checking", ctx.language));
      try {
        const { appointments, hasMore } = await client.upcoming({ callerE164, callId: ctx.callId });
        const data = { appointments, hasMore };

        if (appointments.length === 0) {
          return {
            ok: true,
            message:
              "Não há compromisso marcado na agenda com o número desta ligação. A pessoa pode ter marcado por outro telefone: " +
              "NÃO diga que ela não tem horário. Pergunte o dia e a hora que ela tem e anote o pedido para a equipe (create_task), " +
              "ou ofereça um horário novo com agenda_horarios_livres.",
            data,
          };
        }

        const spoken = appointments
          .slice(0, SPOKEN_APPOINTMENTS)
          .map((appointment) => speakSlot(appointment.startsAt, appointment.timezone, ctx.language) + (appointment.awaitingConfirmation ? " (a equipe ainda confirma)" : ""))
          .join("; ");
        const more = hasMore || appointments.length > SPOKEN_APPOINTMENTS ? " Há mais compromissos além destes: pergunte de qual dia ela fala." : "";
        return {
          ok: true,
          message:
            `A pessoa tem ${appointments.length} compromisso(s) marcado(s): ${spoken}.${more} ` +
            "Confirme com ela de qual se trata, sem ler o identificador. Para trocar o horário, consulte agenda_horarios_livres e, " +
            "depois do sim dela, chame agenda_remarcar com o identificador desse compromisso.",
          data,
        };
      } catch (error) {
        return agendaFailure(error, "os compromissos não foram consultados", "a consulta");
      }
    },
  });
}

export default createAgendaCompromissos();
