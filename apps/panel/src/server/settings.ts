import {
  type OrgQuery,
  CRM_CALL_NOTE_SETTING,
  CRM_CALL_REQUEST_SETTING,
  CRM_CONSENT_FIELD_MAX,
  DEFAULT_INBOUND_LIMIT,
  DEFAULT_VOICEMAIL_MAX_SECONDS,
  INBOUND_LIMIT_SETTING,
  DEFAULT_VOICEMAIL_LANGUAGE,
  VOICEMAIL_ENABLED_SETTING,
  VOICEMAIL_LANGUAGE_SETTING,
  VOICEMAIL_MAX_SECONDS_SETTING,
  encryptSecret,
  inboundLimitSchema,
  voicemailLanguageSchema,
  voicemailMaxSecondsSchema,
} from "@deskvoice/core";
import { z, type ZodType } from "zod";
import { DESKCOMM_CHANNEL_LABEL_MAX } from "@deskvoice/tools/deskcomm-channel";
import { WEBHOOK_EVENTS } from "@deskvoice/tools/webhook-events";
import { WEBHOOK_DEFAULT_TIMEOUT_SECONDS, WEBHOOK_MAX_TIMEOUT_SECONDS, WEBHOOK_MIN_TIMEOUT_SECONDS } from "@deskvoice/tools/webhook-timeout";
import type { VoiceEngine } from "@deskvoice/voice-engine";
import { ANALYSIS_SETTING, AUTO_TRANSCRIPTION_SETTING, OUTCOME_SETTING, TRANSCRIPTION_SETTING, classifyBaseUrlOf, classifyModelOf, engineClassifyTargetSetting, storedClassifyTargetOf } from "@deskvoice/voice-engine/types";
import { checkAnalysisBrain } from "./brains";
import { webhookNamesOf } from "./shapes";
import { ApiError } from "./context";
import { engineKeySetting, listEngines } from "./pieces";

/**
 * Uma configuração conhecida. `store` devolve o que vai para o banco (segredos já cifrados) e
 * `view` o que a API devolve: de um segredo, só `{ configured: true }`, nunca o valor.
 */
interface SettingDefinition<T> {
  schema: ZodType<T>;
  secret: boolean;
  store(value: T, key: Buffer, previous: unknown): unknown;
  view(stored: unknown): unknown;
}

export interface Setting {
  secret: boolean;
  /** O que vale sem nada gravado, quando a tela precisa mostrar o valor em vigor. */
  fallback?: unknown;
  /** Valida a entrada (lança `ZodError`) e devolve o que gravar. */
  store(input: unknown, key: Buffer, previous: unknown): unknown;
  view(stored: unknown): unknown;
  /** Recusa (lançando `ApiError`) trocar ou apagar o valor gravado por esta rota. */
  guard?(previous: unknown): void;
  /** A chave de um motor: ao gravar, ela é testada, e o teste da chave anterior deixa de valer. */
  engine?: VoiceEngine;
  /** Confere a entrada contra o que já está no banco (lança `ApiError`), antes de `store`. */
  check?(input: unknown, q: OrgQuery): Promise<void>;
  /** Na mesma transação, depois de gravar (`stored`) ou apagar (`null`) a configuração. */
  saved?(q: OrgQuery, previous: unknown, stored: unknown): Promise<void>;
}

const setting = <T>(definition: SettingDefinition<T>): Setting => ({
  secret: definition.secret,
  store: (input, key, previous) => definition.store(definition.schema.parse(input), key, previous),
  view: definition.view,
});

const CONFIGURED = { configured: true };
const plain = <T>(schema: ZodType<T>): Setting => setting({ schema, secret: false, store: (value) => value, view: (stored) => stored });
const secretText = setting<string>({
  schema: z.string().trim().min(1).max(500),
  secret: true,
  store: (value, key) => encryptSecret(value, key),
  view: () => CONFIGURED,
});

/** O destino da classificação como a tela o vê: da chave, só se existe. */
export function classifyTargetView(stored: unknown): { baseUrl: string | null; model: string | null; apiKey: { configured: boolean } } {
  const target = storedClassifyTargetOf(stored);
  return { baseUrl: classifyBaseUrlOf(target.baseUrl) ?? null, model: classifyModelOf(target.model) ?? null, apiKey: { configured: target.apiKey !== undefined } };
}

const httpUrl = z.url({ protocol: /^https?$/ });
const storedConnector = z.object({ type: z.string(), url: z.string(), token: z.string() });
const storedHooks = z.array(z.object({ name: z.string(), url: z.string(), token: z.string().optional(), timeoutSeconds: z.number().optional(), events: z.array(z.string()).optional() }));

// O destino da classificação: `https` e host público (o processo de rotinas alcança a rede interna),
// gravado sem a barra final, porque o caminho do provedor é colado depois. O modelo é o nome que o
// provedor publica. A mesma regra vale na leitura da rotina: endpoint gravado por fora do painel
// que não passe aqui não recebe pedido nenhum, e modelo que não passe fica no padrão do motor.
const classifyBaseUrlSchema = z
  .string()
  .max(500)
  .transform((value) => value.trim())
  .refine((value) => classifyBaseUrlOf(value) !== undefined, "must be a public https URL with no credentials")
  .transform((value) => value.replace(/\/+$/, ""));
const classifyModelSchema = z
  .string()
  .max(200)
  .transform((value) => value.trim())
  .refine((value) => classifyModelOf(value) !== undefined, "model names take letters, digits and . _ : / -");

// Endpoint, modelo e a chave do endpoint juntos, com a regra do conector abaixo: a chave foi dada
// a um endereço, então chave em branco só mantém a gravada se o endpoint for o mesmo; endpoint novo
// pede a chave de novo. A chave do motor nunca serve aqui. Sem endpoint não há chave: só o modelo,
// e a classificação segue no endereço oficial do motor, com a chave do motor — mas só com modelo que
// o motor saiba precificar (`classifyPricing`): quem cobra é ele, e custo sem preço não é medido.
// Com endpoint, o modelo é o que o dono quiser: quem cobra é o provedor do endpoint.
// A configuração é por motor, por isso a função: o preço de cada modelo é do motor.
const classifyTargetOf = (engine: VoiceEngine): Setting =>
  setting<{ baseUrl?: string; model?: string; apiKey?: string }>({
    schema: z.object({ baseUrl: classifyBaseUrlSchema.optional(), model: classifyModelSchema.optional(), apiKey: z.string().trim().min(1).max(500).optional() }),
    secret: true,
    store(value, key, previous) {
      if (value.baseUrl === undefined) {
        if (value.apiKey !== undefined) throw new ApiError(400, "endpoint_required", "The classification key belongs to an endpoint: enter the endpoint too.");
        // Sem endpoint, o pedido vai ao provedor do próprio motor, que cobra por ele: modelo que o
        // motor não sabe precificar seria cobrado com o custo "não medido". Com endpoint, o preço é
        // do provedor do endpoint e o modelo passa.
        if (value.model !== undefined && engine.classifyPricing?.(value.model) === undefined)
          throw new ApiError(
            400,
            "classify_model_unmeasured",
            "Without an endpoint the classification goes to the engine's own provider, which charges for it, and the project does not know this model's price: enter the endpoint, or leave the model empty to use the engine's priced model.",
          );
        return value.model === undefined ? {} : { model: value.model };
      }
      const kept = storedClassifyTargetOf(previous);
      const apiKey = value.apiKey ? encryptSecret(value.apiKey, key) : kept.baseUrl === value.baseUrl ? kept.apiKey : undefined;
      if (apiKey === undefined) throw new ApiError(400, "endpoint_key_required", "When the classification endpoint changes, enter its key again.");
      return { baseUrl: value.baseUrl, ...(value.model !== undefined && { model: value.model }), apiKey };
    },
    view: classifyTargetView,
  });

// Token em branco numa alteração mantém o que já estava gravado: a tela nunca recebe o valor
// para devolver, então "não mexi" precisa ser representável. Mas só para o MESMO destino: o token
// foi dado a um endereço, e mantê-lo ao trocar a URL o entregaria a quem responde no endereço novo.
// O tipo `waha` (número conectado por QR Code) não se grava nem se apaga por aqui: ele entra ao
// conectar e sai ao desconectar, em Configurações > WhatsApp. Trocar o conector por baixo deixaria
// um número pareado e sem uso, e a tela dizendo "conectado" enquanto o envio sai por outro lugar.
//
// O `deskcomm` pode ter o endereço do CRM (`crmUrl`), que liga o contrato do CRM (#330, fatia 2), e
// o canal por onde a mensagem sai (`channelSessionId`, com o nome que a tela mostra em
// `channelLabel`). O canal só existe com o endereço do CRM. O destino do token é o tipo, a `url` e
// o `crmUrl` juntos: trocar o canal mantém o token, porque o CRM é o mesmo. Com `crmUrl`, a `url`
// gravada é o mesmo endereço, que a leitura do envio não usa. Sem `crmUrl`, nada muda.
const isWaha = (stored: unknown): boolean => z.object({ type: z.literal("waha") }).safeParse(stored).success;
const crmUrlSchema = httpUrl.transform((value) => value.replace(/\/+$/, ""));
const connectorInput = z
  .object({
    type: z.enum(["deskcomm", "webhook"]),
    url: httpUrl,
    token: z.string().trim().min(1).max(500).optional(),
    crmUrl: crmUrlSchema.optional(),
    channelSessionId: z.uuid().optional(),
    channelLabel: z.string().trim().min(1).max(DESKCOMM_CHANNEL_LABEL_MAX).optional(),
  })
  .refine((value) => value.type === "deskcomm" || value.crmUrl === undefined, { message: "only the deskcomm connector takes a CRM address", path: ["crmUrl"] })
  .refine((value) => value.channelSessionId === undefined || value.crmUrl !== undefined, { message: "a CRM channel needs the CRM address", path: ["channelSessionId"] })
  .refine((value) => value.channelLabel === undefined || value.channelSessionId !== undefined, { message: "a channel name needs the channel", path: ["channelLabel"] });
type ConnectorInput = z.infer<typeof connectorInput>;
const storedConnectorView = z.object({ type: z.string(), url: z.string(), crmUrl: z.string().optional(), channelSessionId: z.string().optional(), channelLabel: z.string().optional() });
const connector: Setting = {
  guard(previous) {
    if (isWaha(previous)) throw new ApiError(409, "whatsapp_connected", "A WhatsApp number is connected by QR code: disconnect it before saving another connector.");
  },
  ...setting<ConnectorInput>({
  schema: connectorInput,
  secret: true,
  store(value, key, previous) {
    const kept = storedConnector.safeParse(previous);
    const keptCrm = storedConnectorView.safeParse(previous).data?.crmUrl;
    const url = value.crmUrl ?? value.url;
    const sameDestination = kept.success && kept.data.type === value.type && kept.data.url === url && keptCrm === value.crmUrl;
    const token = value.token ? encryptSecret(value.token, key) : sameDestination ? kept.data.token : undefined;
    if (token === undefined) throw new ApiError(400, "token_required", "When the connector address or type changes, enter the token again.");
    return {
      type: value.type,
      url,
      token,
      ...(value.crmUrl !== undefined && { crmUrl: value.crmUrl }),
      ...(value.channelSessionId !== undefined && { channelSessionId: value.channelSessionId }),
      ...(value.channelLabel !== undefined && { channelLabel: value.channelLabel }),
    };
  },
  view(stored) {
    if (isWaha(stored)) return { type: "waha" };
    const parsed = storedConnectorView.safeParse(stored);
    if (!parsed.success) return null;
    const { type, url, crmUrl, channelSessionId, channelLabel } = parsed.data;
    return { type, url, token: CONFIGURED, ...(crmUrl !== undefined && { crmUrl }), ...(channelSessionId !== undefined && { channelSessionId }), ...(channelLabel !== undefined && { channelLabel }) };
  },
  }),
};

// `timeoutSeconds`: quanto esperar a resposta, de 1 ao teto. Ausente vale o padrão, como nas listas
// gravadas antes dele; a leitura devolve sempre o prazo que vale. `events`: o que o webhook recebe
// fora da ligação (`call.report`, o relatório de cada ligação). Ausente é nenhum, o de fábrica; a
// leitura devolve sempre a lista, vazia quando nada foi pedido.
const webhooks = setting<Array<{ name: string; url: string; token?: string; timeoutSeconds?: number; events?: string[] }>>({
  schema: z
    .array(
      z.object({
        name: z.string().trim().min(1).max(60),
        url: httpUrl,
        token: z.string().trim().min(1).max(500).optional(),
        timeoutSeconds: z.number().int().min(WEBHOOK_MIN_TIMEOUT_SECONDS).max(WEBHOOK_MAX_TIMEOUT_SECONDS).optional(),
        events: z
          .array(z.enum(WEBHOOK_EVENTS))
          .max(WEBHOOK_EVENTS.length)
          .refine((events) => new Set(events).size === events.length, "webhook events must be unique")
          .optional(),
      }),
    )
    .max(50)
    .refine((hooks) => new Set(hooks.map((hook) => hook.name)).size === hooks.length, "webhook names must be unique"),
  secret: true,
  store(value, key, previous) {
    const kept = storedHooks.safeParse(previous);
    // Por item, com nome E endereço iguais. Endereço novo (ou item renomeado) sem token fica sem
    // token: é opcional aqui, e o antigo nunca é copiado para outro destino.
    const before = kept.success ? kept.data : [];
    return value.map((hook) => {
      const token = hook.token ? encryptSecret(hook.token, key) : before.find((old) => old.name === hook.name && old.url === hook.url)?.token;
      return { name: hook.name, url: hook.url, ...(token !== undefined && { token }), ...(hook.timeoutSeconds !== undefined && { timeoutSeconds: hook.timeoutSeconds }), ...(hook.events !== undefined && hook.events.length > 0 && { events: hook.events }) };
    });
  },
  view(stored) {
    const parsed = storedHooks.safeParse(stored);
    return (parsed.success ? parsed.data : []).map((hook) => ({
      name: hook.name,
      url: hook.url,
      token: { configured: hook.token !== undefined },
      timeoutSeconds: hook.timeoutSeconds ?? WEBHOOK_DEFAULT_TIMEOUT_SECONDS,
      events: hook.events ?? [],
    }));
  },
});

// A integração que sai da central sai da lista de todo agente da organização, na mesma gravação.
// Recriar o mesmo nome não devolve o acesso a ninguém, e renomear é sair e entrar: o agente fica sem
// a integração até alguém marcá-la de novo na aba Ferramentas dele. A limpeza confere contra o que
// ficou gravado, e não contra a diferença para a leitura anterior: duas gravações da central em
// paralelo, com um agente marcando um nome entre elas, não deixam no agente um nome que a central
// não tem.
async function dropRemovedWebhooks(q: OrgQuery, _previous: unknown, stored: unknown): Promise<void> {
  await q.exec(
    `update agents set allowed_webhooks = array(select name from unnest(allowed_webhooks) with ordinality as entry (name, position) where name = any ($2::text[]) order by position)
      where organization_id = $1 and not (allowed_webhooks <@ $2::text[])`,
    [q.organizationId, webhookNamesOf(stored)],
  );
}

// Quem lê a ligação (desfecho e análise): um cérebro e um modelo da lista guardada dele. Ausente é o
// motor do agente, como antes. Modelo sem preço conhecido só com `acceptUnmeasured: true`, que a tela
// manda depois do aviso: o custo da leitura não vai ser medido, e ela só roda em agente com teto.
// `acceptUnmeasured` não é gravado: ele vale para este pedido, e a rotina relê o preço na leitura.
const analysisBrainInput = z.object({ brain: z.string().trim().min(1).max(100), model: z.string().trim().min(1).max(300), acceptUnmeasured: z.boolean().optional() });
const analysisBrain: Setting = {
  ...setting<z.infer<typeof analysisBrainInput>>({
    schema: analysisBrainInput,
    secret: false,
    store: (value) => ({ brain: value.brain, model: value.model }),
    view: (stored) => z.object({ brain: z.string(), model: z.string() }).safeParse(stored).data ?? null,
  }),
  async check(input, q) {
    const parsed = analysisBrainInput.safeParse(input);
    // A forma errada é dita pelo `store`, com o caminho do campo.
    if (parsed.success) await checkAnalysisBrain(q, parsed.data);
  },
};

// O resumo da ligação como nota no CRM (#330, fatia 3). Só liga com o conector `deskcomm` apontando
// para o CRM: sem ele, a opção diria "ligado" e nada sairia. Desligar vale sempre.
const crmCallNote: Setting = {
  ...plain(z.boolean()),
  fallback: false,
  async check(input, q) {
    if (input !== true) return;
    const stored = await q.one<{ value: unknown }>("select value from settings where key = 'whatsapp.connector'");
    const connector = storedConnectorView.safeParse(stored?.value);
    if (!connector.success || connector.data.type !== "deskcomm" || connector.data.crmUrl === undefined) {
      throw new ApiError(409, "crm_connector_required", "Connect the DeskcommCRM connector with the CRM address before sending call summaries to it.");
    }
  },
};

// O pedido de ligação pelo CRM (#330): o agente que liga, o campo do negócio que traz a autorização,
// o campo que traz a versão do texto que a pessoa aceitou e o segredo da assinatura da ação "chamar webhook" do CRM. O segredo é pedido na primeira gravação
// e depois só quando se quer trocar; nunca volta na leitura. Apagar (valor nulo) desliga a entrada.
const crmCallRequestInput = z.object({
  agentId: z.uuid(),
  consentField: z.string().trim().min(1).max(CRM_CONSENT_FIELD_MAX),
  consentVersionField: z.string().trim().min(1).max(CRM_CONSENT_FIELD_MAX),
  secret: z.string().trim().min(16).max(200).optional(),
});
export const storedCrmCallRequest = z.object({ agentId: z.uuid(), consentField: z.string().min(1), consentVersionField: z.string().min(1), secretEnc: z.string().min(1) });
const crmCallRequest: Setting = {
  ...setting<z.infer<typeof crmCallRequestInput>>({
    schema: crmCallRequestInput,
    secret: true,
    store(value, key, previous) {
      const secretEnc = value.secret ? encryptSecret(value.secret, key) : storedCrmCallRequest.safeParse(previous).data?.secretEnc;
      if (secretEnc === undefined) throw new ApiError(400, "secret_required", "Enter the secret that the CRM rule signs with.");
      return { agentId: value.agentId, consentField: value.consentField, consentVersionField: value.consentVersionField, secretEnc };
    },
    view(stored) {
      const parsed = storedCrmCallRequest.safeParse(stored);
      return parsed.success
        ? { agentId: parsed.data.agentId, consentField: parsed.data.consentField, consentVersionField: parsed.data.consentVersionField, secret: CONFIGURED }
        : null;
    },
  }),
  async check(input, q) {
    const parsed = crmCallRequestInput.safeParse(input);
    if (!parsed.success) return;
    const agent = await q.one<{ id: string }>("select id from agents where id = $1", [parsed.data.agentId]);
    if (!agent) throw new ApiError(400, "agent_not_found", "This agent does not exist in this organization.");
  },
};

/** A definição da chave, ou `undefined` se a chave não for conhecida. Não existe configuração livre. */
export async function settingDefinition(key: string): Promise<Setting | undefined> {
  const engines = await listEngines();
  const definitions: Record<string, Setting> = {
    // O pipeline nunca é o motor de um agente (fatia 5b-1), nem o padrão dos agentes novos.
    "engine.default": plain(z.string().refine((id) => engines.some((engine) => engine.id === id && engine.assembled !== true), "unknown voice engine")),
    "whatsapp.connector": connector,
    // Ausente vale `false`: o envio para quem ligou pede confirmação humana (o número exibido é forjável).
    "whatsapp.trust_caller_id": plain(z.boolean()),
    // Ausente vale `false`: na ligação recebida, o agente não lê nem remarca compromissos pelo número exibido.
    "agenda.trust_caller_id": plain(z.boolean()),
    // Ausente vale `false`: o aviso de fim de ligação pelo WhatsApp nasce desligado.
    "whatsapp.notify_owner_on_call_end": plain(z.boolean()),
    "webhooks.allowed": { ...webhooks, saved: dropRemovedWebhooks },
    [CRM_CALL_NOTE_SETTING]: crmCallNote,
    [CRM_CALL_REQUEST_SETTING]: crmCallRequest,
    // O que vale quando ninguém responde a um pedido de aprovação. Ausente vale `denied`: é escolha
    // do operador, não do modelo de IA.
    "approvals.default_on_timeout": plain(z.enum(["denied", "approved"])),
    "recording_notice.text": plain(z.string().trim().min(1).max(500)),
    // Classificar o desfecho de cada ligação com o motor do agente. Ausente vale desligado: é uma
    // chamada paga ao provedor por ligação, e o dono decide.
    [OUTCOME_SETTING]: { ...plain(z.boolean()), fallback: false },
    // Analisar cada ligação no fim (nota pela régua, temperatura, objeções). Ausente vale desligado:
    // a análise vem na mesma chamada paga do desfecho, mais longa, e o dono decide.
    [ANALYSIS_SETTING]: { ...plain(z.boolean()), fallback: false },
    // Quem lê a ligação: um cérebro e um modelo. Ausente vale o motor do agente (o de antes).
    "calls.analysis_brain": analysisBrain,
    // Transcrever a gravação de uma chamada sem texto, a pedido. Ausente vale desligado: o áudio
    // gravado vai ao provedor do motor, e cada transcrição é paga.
    [TRANSCRIPTION_SETTING]: { ...plain(z.boolean()), fallback: false },
    // Transcrever sozinho, no fim, toda chamada que terminou sem fala. Ausente vale desligado: cada
    // uma é um pedido pago ao provedor, sem ninguém pedir. Só age com a transcrição acima ligada.
    [AUTO_TRANSCRIPTION_SETTING]: { ...plain(z.boolean()), fallback: false },
    "network.public_ip": plain(z.ipv4()),
    // Ligações recebidas pela operadora ao mesmo tempo. Ausente vale o teto de fábrica.
    [INBOUND_LIMIT_SETTING]: { ...plain(inboundLimitSchema), fallback: DEFAULT_INBOUND_LIMIT },
    // Caixa postal: desligada de fábrica, o teto do recado em segundos e o idioma do aviso gravado.
    // Ausentes valem os de fábrica.
    [VOICEMAIL_ENABLED_SETTING]: { ...plain(z.boolean()), fallback: false },
    [VOICEMAIL_MAX_SECONDS_SETTING]: { ...plain(voicemailMaxSecondsSchema), fallback: DEFAULT_VOICEMAIL_MAX_SECONDS },
    [VOICEMAIL_LANGUAGE_SETTING]: { ...plain(voicemailLanguageSchema), fallback: DEFAULT_VOICEMAIL_LANGUAGE },
  };
  // Uma chave por motor que pede chave: motor novo na pasta ganha a configuração sem editar aqui.
  for (const engine of engines) if (!engine.keyless) definitions[engineKeySetting(engine.id)] = { ...secretText, engine };
  // Onde a classificação do desfecho acontece, por motor, para quem paga um provedor compatível com
  // OpenAI em vez da OpenAI. A voz em tempo real não muda. Ausente vale o endereço, o modelo e a
  // chave do motor, que é o de hoje: quem não configura nada não vê diferença no pedido.
  for (const engine of engines) if (!engine.keyless && engine.classifyTarget) definitions[engineClassifyTargetSetting(engine.id)] = classifyTargetOf(engine);
  return Object.hasOwn(definitions, key) ? definitions[key] : undefined;
}
