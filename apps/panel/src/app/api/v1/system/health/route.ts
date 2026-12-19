import { queueHealth, withOrg, withSystem, type OrgQuery } from "@deskvoice/core";
import { ConnectorTokenUnreadableError, hasOrgAgenda, loadOrgAgenda } from "@deskvoice/tools/org-agenda";
import { ApiError, SESSION_COOKIE, findSession, handlePublic, readCookie, type Session } from "../../../../../server/context";
import { readEngineKeys } from "../../../../../server/engine-key";
import { agentLine, anonymousEngineLine, crmAgendaLine, databaseLine, engineLine, healthReport, panelLine, routinesLine, telephonyLine, trunkLine, voiceLine, whatsappCallsLine, whatsappLine, type EngineKeys, type HealthCheck, type HealthId, type RefusedTrunk } from "../../../../../server/health";
import { organizationTrunks, voiceHealthSchema, voiceRequest, type VoiceHealth } from "../../../../../server/voice";
import { observe, type WhatsAppView } from "../../../../../server/whatsapp";
import { observeCalls, type WhatsAppCallsView } from "../../../../../server/whatsapp-calls";

/**
 * A ligação pelo WhatsApp atendida que chega a acender ou apagar o aviso de "sem som de quem ligou":
 * a medição do processo de voz exige 10 s conectada (`CALLER_AUDIO_MIN_CONNECTED_MS`), e os outros
 * 10 s são a folga entre essa régua e `ended_at - answered_at` (o tempo até a mídia conectar e até
 * a ligação ser gravada como encerrada). Na dúvida, a ligação não conta, e o aviso fica.
 */
const MEASURED_CALL_SECONDS = 20;

/**
 * Pública: o instalador e o `healthcheck.sh` chamam sem sessão. Sem sessão, só as peças da
 * instalação, com estado e um motivo, nunca endereço, nome de linha ou conteúdo de configuração. É
 * também o motivo de usar `withSystem`: sem sessão não há organização para abrir `withOrg`. Com
 * sessão (a tela), entram as linhas que são da organização: o agente de atualização, o WhatsApp e a ligação pelo WhatsApp;
 * a linha "Linha telefônica" passa a avisar da ligação que o filtro da linha por registro recusou;
 * e o motor de voz passa a ser lido só da organização da sessão, com provedor, modelo e data.
 *
 * Devolve `checks` (na ordem de depuração), `worst`, e cada linha também pela chave do id: é por
 * ela que o `healthcheck.sh`, inclusive o de uma versão anterior durante a atualização, lê
 * `panel`, `trunk` e `engine`.
 */
export const GET = handlePublic({}, async ({ request, deps }) => {
  const now = deps.clock.now();
  const lines: Partial<Record<HealthId, HealthCheck>> = { panel: panelLine() };

  const token = readCookie(request, SESSION_COOKIE);
  let session: Session | null = null;
  let engineKeys: EngineKeys | null = null;
  try {
    // A sessão vem antes do motor: com ela, as chaves e os testes são só da organização dela; sem
    // ela, a soma da instalação, que a linha pública mostra sem detalhe.
    session = await findSession(deps, token);
    const organizationId = session?.organizationId;
    engineKeys = organizationId ? await withOrg(deps.db, organizationId, readEngineKeys) : await withSystem(deps.db, readEngineKeys);
  } catch (error) {
    // A falha do banco é a própria linha do banco: o resto da conferência segue sem ele.
    process.stderr.write(`[panel] health: the database did not answer: ${error instanceof Error ? error.message : String(error)}\n`);
  }
  const database = engineKeys !== null;
  lines.database = databaseLine(database);
  // A sessão achada com o banco caindo logo depois: as linhas da organização dizem por que faltam.
  if (!database) session = null;

  let voice: VoiceHealth | null = null;
  try {
    voice = await voiceRequest(deps, "GET", "/health", voiceHealthSchema);
  } catch (error) {
    if (!(error instanceof ApiError)) throw error;
  }
  lines.voice = voiceLine(voice);
  lines.telephony = telephonyLine(voice);
  lines.routines = routinesLine(database ? await queueHealth(deps.db, now) : null, now);

  // Sem sessão, a linha de telefonia soma a instalação inteira, como o `healthcheck.sh` espera.
  let trunks = voice;
  let refused: RefusedTrunk[] | undefined;
  if (session) {
    const org = <T>(run: (q: OrgQuery) => Promise<T>): Promise<T> => withOrg(deps.db, session.organizationId, run);
    // Com sessão, só as linhas da organização dela: as de outra organização não entram na conta.
    if (voice) trunks = await org((q) => organizationTrunks(q, voice));
    // As ligações que o filtro da linha por registro recusou: só as da organização da sessão.
    refused = await org((q) => q.many<RefusedTrunk>(`select name, inbound_allowed as "inboundAllowed", inbound_refused as "inboundRefused" from trunks where auth_mode = 'register'`));
    const agent = await org((q) => q.one<{ lastSeenAt: Date }>(`select last_seen_at as "lastSeenAt" from update_agent_status`));
    lines.agent = agentLine({ lastSeenAt: agent?.lastSeenAt ?? null }, now);
    let whatsapp: WhatsAppView | "down";
    try {
      whatsapp = await observe(deps, org, session.organizationId, { withQr: false });
    } catch (error) {
      // O WAHA não respondeu: é o que esta linha existe para dizer.
      if (!(error instanceof ApiError)) throw error;
      whatsapp = "down";
    }
    lines.whatsapp = whatsappLine(whatsapp);
    let calls: WhatsAppCallsView | "down";
    try {
      calls = await observeCalls(deps, org, session.organizationId, { withQr: false });
    } catch (error) {
      // O processo de voz ou o WaCalls não responderam.
      if (!(error instanceof ApiError)) throw error;
      calls = "down";
    }
    // A prova de que o WhatsApp entrega a ligação a este aparelho: uma chamada dele desde a conexão.
    const since = calls !== "down" && calls.status === "connected" ? calls.connectedAt : null;
    const lastCall = since
      ? await org((q) => q.one<{ at: Date | null }>(`select max(started_at) as at from calls where channel = 'whatsapp' and started_at >= $1`, [since]))
      : null;
    // A ligação atendida mais recente desde a conexão em que a medição do som de quem ligou valeu, e
    // se ela chegou sem esse som. A medição (`apps/voice`, `CALLER_AUDIO_MIN_CONNECTED_MS`) só vale
    // na ligação encerrada que ficou conectada 10 s ou mais: a curta, a ainda em andamento e a
    // recusada (inclusive a da fala de indisponível, que não grava `answered_at`) não acendem nem
    // apagam o aviso. A ligação com o evento sempre conta. Sem ele, a régua é `ended_at - answered_at`,
    // com folga: `answered_at` é gravado antes de a mídia conectar, e `ended_at` depois de ela soltar,
    // então essa diferença é maior que o tempo conectado que a medição usa.
    // A ligação em que a mídia nunca conectou (`media_not_connected`, DESA-666, #761) não teve
    // medição nenhuma: não acende nem apaga o aviso, de qualquer duração.
    const lastAnswered = since
      ? await org((q) =>
          q.one<{ at: Date; callerAudioMissing: boolean }>(
            `select c.started_at as at, m.missing as "callerAudioMissing"
               from calls c
               cross join lateral (
                 select exists (select 1 from call_events e where e.call_id = c.id and e.kind = 'caller_audio_missing') as missing
               ) m
              where c.channel = 'whatsapp' and c.started_at >= $1 and c.answered_at is not null
                and (m.missing or (c.ended_at is not null and c.ended_at - c.answered_at >= make_interval(secs => $2)
                  and not exists (select 1 from call_events e where e.call_id = c.id and e.kind = 'media_not_connected')))
              order by c.started_at desc
              limit 1`,
            [since, MEASURED_CALL_SECONDS],
          ),
        )
      : null;
    lines.whatsapp_calls = whatsappCallsLine(calls, lastCall?.at ?? null, lastAnswered ?? null);
    // A agenda do CRM só tem linha para quem gravou o endereço dele. Abrir o token é a mesma leitura
    // que a ligação faz: nada vai à rede, e o token não sai daqui.
    if (await org(hasOrgAgenda)) {
      try {
        await org((q) => loadOrgAgenda(q, deps.secretKey, { clock: deps.clock }));
        lines.crm_agenda = crmAgendaLine("ready");
      } catch (error) {
        // Só o token que não abre pede para colar o token de novo. O resto fica registrado aqui, porque
        // a linha não tem como dizer o motivo sem expor a configuração.
        if (error instanceof ConnectorTokenUnreadableError) {
          lines.crm_agenda = crmAgendaLine("unreadable");
        } else {
          process.stderr.write(`[panel] health: could not check the CRM schedule: ${error instanceof Error ? error.message : String(error)}\n`);
          lines.crm_agenda = crmAgendaLine("unchecked");
        }
      }
    }
  } else if (!database && token) {
    // Sem banco não se confere a sessão: para a tela, as linhas da organização dizem por que faltam.
    lines.agent = agentLine(null, now);
    lines.whatsapp = whatsappLine(null);
    lines.whatsapp_calls = whatsappCallsLine(null);
  }

  lines.trunk = trunkLine(trunks, refused && { trunks: refused, now });
  const engine = engineLine(engineKeys);
  lines.engine = session ? engine : anonymousEngineLine(engine);
  const report = healthReport(lines);
  return { ...report, ...Object.fromEntries(report.checks.map((line) => [line.id, line])) };
});
