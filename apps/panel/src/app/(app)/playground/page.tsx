"use client";

import { BookmarkSimple, Flask, Headphones, Microphone, MicrophoneSlash, Phone, PhoneDisconnect } from "@phosphor-icons/react";
import { useEffect, useRef, useState } from "react";
import { MicError, openMicrophone, startVoiceCall, type VoiceCall } from "../../../audio/call";
import { voiceSocketUrl, type VoiceSocketTarget } from "../../../audio/ws-url";
import enCommon from "../../../i18n/en/common";
import enPlayground from "../../../i18n/en/playground";
import enTalk from "../../../i18n/en/talk";
import { fill } from "../../../i18n/locales";
import esCommon from "../../../i18n/es/common";
import esPlayground from "../../../i18n/es/playground";
import esTalk from "../../../i18n/es/talk";
import ptBRCommon from "../../../i18n/pt-BR/common";
import ptBRPlayground from "../../../i18n/pt-BR/playground";
import ptBRTalk from "../../../i18n/pt-BR/talk";
import { useDict, useLocale } from "../../../i18n/provider";
import { ApiFailure, api, useApi } from "../../../ui/api";
import { formatDateTime, formatDuration, formatMoney, secondsBetween } from "../../../ui/format";
import { Badge, Button, EmptyState, Field, Notice, Panel, Select, Skeleton, Switch, TextArea, TextInput } from "../../../ui/kit";
import { useLive, useNow } from "../../../ui/live";
import { useCanConfigure } from "../../../ui/me";
import { Timeline } from "../../../ui/timeline";
import type { Agent, Analyst, CallDetail, CallEvent, CallStatus, Engine } from "../../../ui/types";
import { Amount } from "../costs/amount-view";

type Phase = "idle" | "starting" | "live" | "ended";

interface Persona {
  name: string;
  business: string;
  challenge: string;
  revenue: string;
  urgency: string;
}

interface Scenario {
  id: string;
  slug: string;
  name: string;
  description: string;
  persona: Persona;
  script: Array<{ say: string; goal: string }>;
  criteria: string[];
}

interface Evaluation {
  checklist: Record<string, boolean | null>;
  score: number | null;
  notes: string;
  markers?: number[];
}

interface Detected {
  priceMentioned: boolean;
  meetingBooked: boolean;
  meetingRescheduled: boolean;
  transferRequested: boolean;
  nextStep: boolean;
  withheldTools: string[];
}

interface SessionDetail extends PlaygroundSession {
  detected: Detected;
  suggested: Partial<Record<string, boolean>>;
}

interface PlaygroundSession {
  id: string;
  agentId: string;
  agentName: string | null;
  scenarioId: string | null;
  scenarioName: string | null;
  callId: string;
  realEffects: boolean;
  evaluation: Evaluation | null;
  isGolden: boolean;
  createdAt: string;
  status: CallStatus;
  startedAt: string;
  endedAt: string | null;
  costCents: number;
}

const CHECKLIST = ["oneQuestionAtATime", "validatedBeforeAsking", "noPriceGiven", "handledCorrection", "confirmedDateTime", "closedWithNextStep", "naturalVoice", "acceptableLatency"] as const;
type ChecklistKey = (typeof CHECKLIST)[number];

const STATUS_TONE: Record<CallStatus, "accent" | "ok" | "neutral" | "fail" | "warn"> = {
  ringing: "accent",
  in_progress: "accent",
  transferred: "ok",
  completed: "neutral",
  failed: "fail",
  refused: "warn",
};

/** A transcrição de uma sessão já feita, no mesmo componente de linha do tempo da chamada. */
function SessionTranscript({ callId, agentName }: { callId: string; agentName: string }) {
  const events = useApi<CallEvent[]>(`/calls/${callId}/events`);
  const analysts = useApi<Analyst[]>("/analysts");
  const t = useDict(ptBRPlayground, enPlayground, esPlayground);
  if (!events.data) return <Skeleton lines={2} />;
  if (events.data.length === 0) return <p className="text-muted">{t.history.noTranscript}</p>;
  if (!analysts.data && !analysts.error) return <Skeleton lines={2} />;
  return <Timeline events={events.data} live={false} agentName={agentName} analysts={analysts.data} />;
}

/** O formulário de avaliação ao encerrar: checklist, nota, observações e a marca de golden. */
function EvaluationForm({ session, onSaved, suggested, markers = [] }: { session: PlaygroundSession; onSaved: () => void; suggested?: Partial<Record<string, boolean>>; markers?: number[] }) {
  const t = useDict(ptBRPlayground, enPlayground, esPlayground);
  const initial = session.evaluation;
  const [checklist, setChecklist] = useState<Record<ChecklistKey, boolean>>(
    () =>
      Object.fromEntries(CHECKLIST.map((item) => [item, initial ? initial.checklist?.[item] === true : suggested?.[item] === true])) as Record<ChecklistKey, boolean>,
  );
  const [score, setScore] = useState(initial?.score ? String(initial.score) : "");
  const [notes, setNotes] = useState(initial?.notes ?? "");
  const [golden, setGolden] = useState(session.isGolden);
  const [state, setState] = useState<"idle" | "saving" | "saved" | "failed">("idle");

  const save = async (): Promise<void> => {
    setState("saving");
    try {
      await api(`/playground/sessions/${session.id}`, {
        method: "PATCH",
        body: {
          evaluation: {
            checklist: Object.fromEntries(CHECKLIST.map((item) => [item, checklist[item] ? true : null])),
            score: score === "" ? null : Number(score),
            notes,
            markers,
          },
          isGolden: golden,
        },
      });
      setState("saved");
      onSaved();
    } catch {
      setState("failed");
    }
  };

  return (
    <Panel title={t.evaluation.title} description={t.evaluation.hint}>
      <div className="grid gap-5">
        {suggested ? <p className="text-[0.87rem] text-muted">{t.evaluation.detectedHint}</p> : null}
        <fieldset className="grid gap-2 sm:grid-cols-2">
          {CHECKLIST.map((item) => (
            <label key={item} className="flex items-start gap-2.5 text-[0.95rem]">
              <input type="checkbox" className="mt-1" checked={checklist[item]} onChange={(event) => setChecklist((current) => ({ ...current, [item]: event.target.checked }))} />
              <span>{t.evaluation.checklist[item]}</span>
            </label>
          ))}
        </fieldset>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label={t.evaluation.score}>
            <Select value={score} onChange={(event) => setScore(event.target.value)}>
              <option value="">{t.evaluation.noScore}</option>
              {[1, 2, 3, 4, 5].map((value) => (
                <option key={value} value={String(value)}>
                  {value}
                </option>
              ))}
            </Select>
          </Field>
          <div className="flex items-end pb-2">
            <Switch checked={golden} onChange={setGolden} label={t.evaluation.golden} />
          </div>
        </div>
        <Field label={t.evaluation.notes}>
          <TextArea rows={4} value={notes} placeholder={t.evaluation.notesPlaceholder} onChange={(event) => setNotes(event.target.value)} />
        </Field>
        <div className="flex flex-wrap items-center gap-3">
          <Button variant="primary" disabled={state === "saving"} onClick={() => void save()}>
            {state === "saving" ? t.evaluation.saving : t.evaluation.save}
          </Button>
          {state === "saved" ? <span className="text-[0.9rem] text-ok">{t.evaluation.saved}</span> : null}
          {state === "failed" ? <span className="text-[0.9rem] text-fail">{t.evaluation.failed}</span> : null}
        </div>
      </div>
    </Panel>
  );
}

/** Duas sessões do mesmo cenário lado a lado: duração, custo, nota, checklist e observações. */
function ComparisonView({ a, b, onClose }: { a: PlaygroundSession; b: PlaygroundSession; onClose: () => void }) {
  const t = useDict(ptBRPlayground, enPlayground, esPlayground);
  const locale = useLocale();
  const durationOf = (session: PlaygroundSession): string =>
    session.endedAt ? formatDuration(Math.max(0, secondsBetween(session.startedAt, session.endedAt))) : "—";
  const cell = (content: React.ReactNode): React.ReactNode => <span className="min-w-0 break-words">{content}</span>;
  const left = a;
  const right = b;
  return (
    <Panel
      title={t.history.compareTitle}
      actions={
        <Button onClick={onClose}>{t.history.close}</Button>
      }
    >
      <div className="grid gap-6">
        <div className="grid grid-cols-[minmax(0,140px)_minmax(0,1fr)_minmax(0,1fr)] gap-x-4 gap-y-2 text-[0.95rem]">
          <span />
          <span className="font-bold">{formatDateTime(left.createdAt, locale)}</span>
          <span className="font-bold">{formatDateTime(right.createdAt, locale)}</span>
          <span className="text-muted">{t.history.scenario}</span>
          {cell(left.scenarioName ?? "—")}
          {cell(right.scenarioName ?? "—")}
          <span className="text-muted">{t.history.agent}</span>
          {cell(left.agentName ?? "—")}
          {cell(right.agentName ?? "—")}
          <span className="text-muted">{t.history.duration}</span>
          {cell(durationOf(left))}
          {cell(durationOf(right))}
          <span className="text-muted">{t.history.cost}</span>
          {cell(formatMoney(left.costCents, locale))}
          {cell(formatMoney(right.costCents, locale))}
          <span className="text-muted">{t.history.score}</span>
          {cell(left.evaluation?.score ?? t.evaluation.noScore)}
          {cell(right.evaluation?.score ?? t.evaluation.noScore)}
          {CHECKLIST.map((item) => (
            <FragmentRow key={item} label={t.evaluation.checklist[item]} left={left.evaluation?.checklist?.[item] === true} right={right.evaluation?.checklist?.[item] === true} />
          ))}
          <span className="text-muted">{t.evaluation.notes}</span>
          {cell(left.evaluation?.notes || t.evaluation.none)}
          {cell(right.evaluation?.notes || t.evaluation.none)}
        </div>
      </div>
    </Panel>
  );
}

function FragmentRow({ label, left, right }: { label: string; left: boolean; right: boolean }) {
  const mark = (value: boolean): React.ReactNode => <Badge tone={value ? "ok" : "fail"}>{value ? "✓" : "✗"}</Badge>;
  return (
    <>
      <span className="text-muted">{label}</span>
      <span>{mark(left)}</span>
      <span>{mark(right)}</span>
    </>
  );
}


/** O formulário de um cenário: cria, edita ou apaga (dono/admin). Roteiro e critérios em texto,
 * uma linha por item: no roteiro, `fala | objetivo`. */
function ScenarioEditor({ scenario, onDone, onCancel }: { scenario: Scenario | null; onDone: () => void; onCancel: () => void }) {
  const t = useDict(ptBRPlayground, enPlayground, esPlayground);
  const common = useDict(ptBRCommon, enCommon, esCommon);
  const [name, setName] = useState(scenario?.name ?? "");
  const [slug, setSlug] = useState(scenario?.slug ?? "");
  const [description, setDescription] = useState(scenario?.description ?? "");
  const [persona, setPersona] = useState<Persona>(scenario?.persona ?? { name: "", business: "", challenge: "", revenue: "", urgency: "" });
  const [script, setScript] = useState((scenario?.script ?? []).map((step) => (step.goal ? `${step.say} | ${step.goal}` : step.say)).join("\n"));
  const [criteria, setCriteria] = useState((scenario?.criteria ?? []).join("\n"));
  const [state, setState] = useState<"idle" | "saving" | "failed" | "deleteFailed">("idle");
  // O botão de apagar só abre o pedido de confirmação, que nomeia o cenário; nunca apaga direto.
  const [confirming, setConfirming] = useState(false);

  const save = async (): Promise<void> => {
    setState("saving");
    const body = {
      slug: slug.trim(),
      name: name.trim(),
      description: description.trim(),
      persona,
      script: script
        .split("\n")
        .map((line) => line.trim())
        .filter((line) => line !== "")
        .map((line) => {
          const [say = "", goal = ""] = line.split("|").map((part) => part.trim());
          return { say, goal };
        })
        .filter((step) => step.say !== ""),
      criteria: criteria
        .split("\n")
        .map((line) => line.trim())
        .filter((line) => line !== ""),
    };
    try {
      if (scenario) await api(`/playground/scenarios/${scenario.id}`, { method: "PATCH", body });
      else await api("/playground/scenarios", { method: "POST", body });
      onDone();
    } catch {
      setState("failed");
    }
  };

  const remove = async (): Promise<void> => {
    if (!scenario) return;
    setState("saving");
    try {
      await api(`/playground/scenarios/${scenario.id}`, { method: "DELETE" });
      onDone();
    } catch {
      setState("deleteFailed");
    }
  };

  return (
    <Panel title={scenario ? t.editor.edit : t.editor.new}>
      <div className="grid gap-4">
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label={t.editor.name}>
            <TextInput value={name} onChange={(event) => setName(event.target.value)} />
          </Field>
          <Field label={t.editor.slug}>
            <TextInput mono value={slug} onChange={(event) => setSlug(event.target.value)} />
          </Field>
        </div>
        <Field label={t.editor.description}>
          <TextInput value={description} onChange={(event) => setDescription(event.target.value)} />
        </Field>
        <fieldset className="grid gap-3 sm:grid-cols-2">
          {(Object.keys(persona) as Array<keyof Persona>).map((key) => (
            <Field key={key} label={t.persona[key]}>
              <TextInput value={persona[key]} onChange={(event) => setPersona((current) => ({ ...current, [key]: event.target.value }))} />
            </Field>
          ))}
        </fieldset>
        <Field label={t.editor.script}>
          <TextArea rows={5} value={script} onChange={(event) => setScript(event.target.value)} />
        </Field>
        <Field label={t.editor.criteria}>
          <TextArea rows={3} value={criteria} onChange={(event) => setCriteria(event.target.value)} />
        </Field>
        <div className="flex flex-wrap items-center gap-3">
          <Button variant="primary" disabled={state === "saving" || name.trim() === "" || slug.trim() === ""} onClick={() => void save()}>
            {state === "saving" ? t.editor.saving : t.editor.save}
          </Button>
          <Button onClick={onCancel}>{t.history.close}</Button>
          {scenario && !confirming ? (
            <Button variant="danger" disabled={state === "saving"} onClick={() => setConfirming(true)}>
              {t.editor.delete}
            </Button>
          ) : null}
          {state === "failed" ? <span className="text-[0.9rem] text-fail">{t.editor.failed}</span> : null}
        </div>
        {scenario && confirming ? (
          <Notice tone="fail">
            <p>{fill(t.editor.deleteConfirm, { name: scenario.name })}</p>
            <div className="mt-1 flex flex-wrap gap-2">
              <Button variant="danger" busy={state === "saving"} onClick={() => void remove()}>
                {fill(t.editor.deleteYes, { name: scenario.name })}
              </Button>
              <Button variant="ghost" onClick={() => setConfirming(false)}>
                {common.actions.cancel}
              </Button>
            </div>
            {state === "deleteFailed" ? <p className="text-fail">{t.editor.deleteFailed}</p> : null}
          </Notice>
        ) : null}
      </div>
    </Panel>
  );
}

export default function PlaygroundPage() {
  const t = useDict(ptBRPlayground, enPlayground, esPlayground);
  const tk = useDict(ptBRTalk, enTalk, esTalk);
  const common = useDict(ptBRCommon, enCommon, esCommon);
  const locale = useLocale();
  const canConfigure = useCanConfigure();
  const now = useNow();

  const agents = useApi<Agent[]>("/agents");
  const engines = useApi<Engine[]>("/engines");
  const scenarios = useApi<Scenario[]>("/playground/scenarios");
  const sessions = useApi<PlaygroundSession[]>("/playground/sessions");

  const [phase, setPhase] = useState<Phase>("idle");
  const [agentId, setAgentId] = useState("");
  const [scenarioId, setScenarioId] = useState("");
  const [realEffects, setRealEffects] = useState(false);
  const [callId, setCallId] = useState<string | null>(null);
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [problem, setProblem] = useState("");
  const [muted, setMuted] = useState(false);
  const [meter, setMeter] = useState({ micLevel: 0, agentSpeaking: false });
  const [span, setSpan] = useState<{ from: number; to: number | null } | null>(null);
  const [secure, setSecure] = useState(true);
  const [compareIds, setCompareIds] = useState<string[]>([]);
  const [editing, setEditing] = useState<Scenario | "new" | null>(null);
  const [markers, setMarkers] = useState<number[]>([]);
  const [expanded, setExpanded] = useState<string | null>(null);
  const voice = useRef<VoiceCall | null>(null);
  const answered = useRef(false);

  const endedDetail = useApi<SessionDetail>(sessionId ? `/playground/sessions/${sessionId}` : null);
  const call = useApi<CallDetail>(callId ? `/calls/${callId}` : null);
  const events = useApi<CallEvent[]>(callId ? `/calls/${callId}/events` : null);
  const analysts = useApi<Analyst[]>("/analysts");
  useLive((signal) => {
    if (signal.callId !== callId) return;
    call.reload();
    events.reload();
  });

  useEffect(() => {
    setSecure(window.isSecureContext);
    return () => voice.current?.dispose();
  }, []);

  const enabled = (agents.data ?? []).filter((candidate) => candidate.enabled);
  const agent = enabled.find((candidate) => candidate.id === agentId) ?? enabled[0];
  const engine = engines.data?.find((candidate) => candidate.id === agent?.engine);
  const blocked = !agent || !engine || !secure || !engine.requiresKey || !engine.keyConfigured;
  const scenario = (scenarios.data ?? []).find((candidate) => candidate.id === scenarioId) ?? null;
  const perMinute = engine?.centsPerMinute != null ? new Intl.NumberFormat(locale, { style: "currency", currency: "USD", minimumFractionDigits: 3, maximumFractionDigits: 4 }).format(engine.centsPerMinute / 100) : null;

  const start = async (): Promise<void> => {
    if (!agent) return;
    setPhase("starting");
    setProblem("");
    setMuted(false);
    setSpan(null);
    setCallId(null);
    setSessionId(null);
    setMarkers([]);
    answered.current = false;
    let stream: MediaStream | undefined;
    try {
      // Microfone primeiro: sem ele não vale a pena abrir a sessão de teste.
      stream = await openMicrophone();
      const invite = await api<{ sessionId: string; callId: string; token: string; ws: VoiceSocketTarget }>("/playground/sessions", {
        body: { agentId: agent.id, scenarioId: scenarioId === "" ? null : scenarioId, realEffects: canConfigure && realEffects },
      });
      setSessionId(invite.sessionId);
      setCallId(invite.callId);
      voice.current = await startVoiceCall(stream, voiceSocketUrl(window.location, invite.ws, invite.token), {
        onReady: () => {
          answered.current = true;
          setSpan({ from: Date.now(), to: null });
          setPhase("live");
        },
        onMeter: setMeter,
        onEnded: (end) => {
          voice.current = null;
          if ("problem" in end) setProblem(end.problem === "connection_lost" && !answered.current ? "voice_unreachable" : end.problem);
          setSpan((current) => (current ? { ...current, to: Date.now() } : current));
          setPhase(answered.current ? "ended" : "idle");
          call.reload();
          events.reload();
          sessions.reload();
          endedDetail.reload();
        },
      });
    } catch (failure) {
      for (const track of stream?.getTracks() ?? []) track.stop();
      setProblem(failure instanceof MicError ? failure.problem : failure instanceof ApiFailure ? failure.code : "unavailable");
      setPhase("idle");
    }
  };

  const problemText = problem
    ? Object.hasOwn(tk.errors, problem)
      ? tk.errors[problem as keyof typeof tk.errors]
      : Object.hasOwn(t.errors, problem)
        ? t.errors[problem as keyof typeof t.errors]
        : common.errors.fallback
    : "";
  const notice = problemText ? (
    <Notice tone="fail">
      <p>{problemText}</p>
    </Notice>
  ) : null;

  const seconds = span ? ((span.to ?? now) - span.from) / 1000 : 0;
  const stateLabel = phase === "starting" ? tk.state.connecting : muted ? tk.state.muted : meter.agentSpeaking ? tk.state.agentSpeaking : tk.state.listening;
  const conversation = callId ? (
    <section className="grid gap-4">
      <h2 className="text-[1.07rem] font-bold">{tk.transcript}</h2>
      {events.data?.length === 0 && phase !== "ended" ? <p className="text-muted">{tk.transcriptWaiting}</p> : null}
      {events.data && (analysts.data || analysts.error) ? <Timeline events={events.data} live={phase === "live"} agentName={agent?.name ?? ""} analysts={analysts.data} /> : <Skeleton lines={2} />}
    </section>
  ) : null;

  const allSessions = sessions.data ?? [];
  const chosen = compareIds.flatMap((id) => allSessions.filter((candidate) => candidate.id === id));
  const endedSession = sessionId ? allSessions.find((candidate) => candidate.id === sessionId) : undefined;
  const toggleCompare = (id: string): void => {
    setCompareIds((current) => (current.includes(id) ? current.filter((value) => value !== id) : [...current.slice(-1), id]));
  };

  // O nome do dicionário para o checklist das linhas comparadas vem direto de `t`; aqui só o
  // desenho. `sessionId` acabou de ser criado e a lista pode ainda não tê-lo: o formulário usa a
  // sessão da lista quando ela chega.
  const sessionForForm = endedSession ?? (sessionId ? { id: sessionId, agentId: agent?.id ?? "", agentName: agent?.name ?? null, scenarioId: scenario?.id ?? null, scenarioName: scenario?.name ?? null, callId: callId ?? "", realEffects: canConfigure && realEffects, evaluation: null, isGolden: false, createdAt: new Date().toISOString(), status: (call.data?.status ?? "completed") as CallStatus, startedAt: new Date().toISOString(), endedAt: null, costCents: call.data?.costCents ?? 0 } : undefined);

  return (
    <div className="grid gap-8">
      <header className="grid gap-2">
        <h1 className="flex items-center gap-2.5 text-[1.75rem] leading-tight font-bold tracking-[-0.01em]">
          <Flask size={28} weight="duotone" aria-hidden />
          {t.title}
        </h1>
        <p className="max-w-[68ch] text-muted">{t.lead}</p>
      </header>

      {!agents.data || !engines.data || !scenarios.data ? <Skeleton /> : null}

      {agents.data && engines.data && enabled.length === 0 ? (
        <EmptyState icon={<Phone size={32} weight="duotone" aria-hidden />} title={tk.noAgentsTitle}>
          <p>{tk.noAgentsBody}</p>
        </EmptyState>
      ) : null}

      {phase === "idle" && agent && engines.data && scenarios.data ? (
        <div className="grid max-w-[720px] gap-5">
          {notice}
          <Panel>
            <div className="grid gap-6">
              <Field label={t.agent}>
                <Select value={agent.id} onChange={(event) => setAgentId(event.target.value)}>
                  {enabled.map((option) => (
                    <option key={option.id} value={option.id}>
                      {option.roleLabel ? `${option.name} · ${option.roleLabel}` : option.name}
                    </option>
                  ))}
                </Select>
              </Field>
              {scenarios.data.length === 0 ? <p className="text-[0.93rem] text-muted">{canConfigure ? t.noScenarios : t.noScenariosLocked}</p> : null}
              <Field label={t.scenario}>
                <Select value={scenario?.id ?? ""} onChange={(event) => setScenarioId(event.target.value)}>
                  <option value="">{t.freeChat}</option>
                  {scenarios.data.map((option) => (
                    <option key={option.id} value={option.id}>
                      {option.name}
                    </option>
                  ))}
                </Select>
              </Field>

              {canConfigure ? (
                <div className="flex flex-wrap gap-2">
                  <Button onClick={() => setEditing("new")}>{t.editor.new}</Button>
                  {scenario ? <Button onClick={() => setEditing(scenario)}>{t.editor.edit}</Button> : null}
                </div>
              ) : null}
              {editing !== null ? (
                <ScenarioEditor
                  key={editing === "new" ? "new" : editing.id}
                  scenario={editing === "new" ? null : editing}
                  onCancel={() => setEditing(null)}
                  onDone={() => {
                    setEditing(null);
                    scenarios.reload();
                    setScenarioId("");
                  }}
                />
              ) : null}
              {scenario ? (
                <div className="grid gap-4 rounded-md border border-line p-4">
                  <p className="text-[0.95rem] text-muted">{scenario.description}</p>
                  <div className="grid gap-2">
                    <h3 className="text-[0.87rem] font-bold">{t.who}</h3>
                    <dl className="grid gap-1 text-[0.93rem]">
                      {(
                        [
                          ["name", scenario.persona.name],
                          ["business", scenario.persona.business],
                          ["challenge", scenario.persona.challenge],
                          ["revenue", scenario.persona.revenue],
                          ["urgency", scenario.persona.urgency],
                        ] as Array<[keyof Persona, string]>
                      )
                        .filter(([, value]) => value.trim() !== "")
                        .map(([key, value]) => (
                          <div key={key} className="grid grid-cols-[minmax(0,110px)_minmax(0,1fr)] gap-x-3">
                            <dt className="text-muted">{t.persona[key]}</dt>
                            <dd>{value}</dd>
                          </div>
                        ))}
                    </dl>
                    {Object.values(scenario.persona).every((value) => value.trim() === "") ? <p className="text-muted">{t.noPersona}</p> : null}
                  </div>
                  {scenario.script.length > 0 ? (
                    <div className="grid gap-2">
                      <h3 className="text-[0.87rem] font-bold">{t.script}</h3>
                      <ol className="grid list-decimal gap-1 pl-5 text-[0.93rem]">
                        {scenario.script.map((step, index) => (
                          <li key={index}>
                            <span>“{step.say}”</span>
                            {step.goal ? <span className="text-muted"> — {t.goal}: {step.goal}</span> : null}
                          </li>
                        ))}
                      </ol>
                    </div>
                  ) : null}
                  {scenario.criteria.length > 0 ? (
                    <div className="grid gap-2">
                      <h3 className="text-[0.87rem] font-bold">{t.criteria}</h3>
                      <ul className="grid list-disc gap-1 pl-5 text-[0.93rem]">
                        {scenario.criteria.map((criterion, index) => (
                          <li key={index}>{criterion}</li>
                        ))}
                      </ul>
                    </div>
                  ) : null}
                </div>
              ) : (
                <p className="text-[0.93rem] text-muted">{t.freeChatNote}</p>
              )}

              <div className="grid gap-2 border-t border-line pt-5">
                <Switch checked={canConfigure && realEffects} onChange={setRealEffects} label={t.realEffects} disabled={!canConfigure} />
                <p className="text-[0.87rem] text-muted">{canConfigure ? t.realEffectsHint : t.realEffectsLocked}</p>
                {canConfigure && realEffects ? null : <p className="text-[0.87rem] text-muted">{t.transferHeld}</p>}
              </div>

              <div className="grid gap-3 border-t border-line pt-5">
                <div className="grid gap-1 text-[0.93rem]">
                  <span className="font-bold">{t.cost.title}</span>
                  {perMinute ? <span>{t.cost.perMinute.replace("{price}", perMinute)}</span> : <span className="text-muted">{t.cost.noEstimate}</span>}
                </div>
                <p className="text-[0.87rem] text-muted">{t.testNotice}</p>
                <Button variant="primary" className="h-12 px-6 text-[1.07rem] sm:justify-self-start" disabled={blocked} icon={<Phone size={20} weight="duotone" aria-hidden />} onClick={() => void start()}>
                  {tk.call}
                </Button>
                <p className="flex items-start gap-2 text-[0.87rem] text-muted">
                  <Headphones size={18} weight="duotone" className="mt-0.5 shrink-0" aria-hidden />
                  {tk.headphones}
                </p>
              </div>
            </div>
          </Panel>
        </div>
      ) : null}

      {phase === "starting" || phase === "live" ? (
        <>
          <section className="grid gap-6 rounded-md border border-accent bg-surface p-5 sm:p-7">
            <div className="flex flex-wrap items-end justify-between gap-x-8 gap-y-4">
              <div className="grid gap-2">
                <span className="text-[1.2rem] font-bold">{agent?.name}</span>
                <span className="flex items-center gap-3 text-accent-strong" role="status">
                  <span className="voice-bars" data-active={phase === "live" && meter.agentSpeaking} aria-hidden>
                    <span />
                    <span />
                    <span />
                    <span />
                    <span />
                  </span>
                  <span className={`font-bold ${phase === "live" && meter.agentSpeaking ? "" : "text-muted"}`}>{stateLabel}</span>
                </span>
              </div>
              <div className="grid justify-items-end gap-1">
                <span className="data text-[3.5rem] leading-none font-medium tracking-[-0.04em]" aria-live="off">
                  {formatDuration(seconds)}
                </span>
                {markers.length > 0 ? (
                  <span className="text-[0.87rem] text-muted">
                    {t.markers.list}: {markers.join(", ")}
                  </span>
                ) : null}
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-x-6 gap-y-4 border-t border-line pt-5">
              <div className="flex min-w-[12rem] flex-1 items-center gap-3">
                {muted ? <MicrophoneSlash size={20} weight="duotone" className="shrink-0 text-muted" aria-hidden /> : <Microphone size={20} weight="duotone" className="shrink-0 text-muted" aria-hidden />}
                <div role="meter" aria-label={tk.micLevel} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(Math.min(1, meter.micLevel * 6) * 100)} className="h-2 flex-1 overflow-hidden rounded-full bg-sunken">
                  <div className="h-full rounded-full bg-ok transition-[width] duration-[120ms] ease-out" style={{ width: `${Math.min(1, meter.micLevel * 6) * 100}%` }} />
                </div>
              </div>
              <div className="flex flex-wrap gap-2">
                <Button
                  aria-pressed={muted}
                  disabled={phase !== "live"}
                  icon={muted ? <Microphone size={18} weight="duotone" aria-hidden /> : <MicrophoneSlash size={18} weight="duotone" aria-hidden />}
                  onClick={() => {
                    voice.current?.setMuted(!muted);
                    setMuted(!muted);
                  }}
                >
                  {muted ? tk.unmute : tk.mute}
                </Button>
                <Button
                  disabled={phase !== "live"}
                  icon={<BookmarkSimple size={18} weight="duotone" aria-hidden />}
                  onClick={() => setMarkers((current) => (current.includes(Math.floor(seconds)) ? current : [...current, Math.floor(seconds)]))}
                >
                  {t.markers.button}
                </Button>
                <Button variant="danger" icon={<PhoneDisconnect size={18} weight="duotone" aria-hidden />} onClick={() => voice.current?.hangup()}>
                  {tk.hangUp}
                </Button>
              </div>
            </div>
          </section>
          {conversation}
        </>
      ) : null}

      {phase === "ended" ? (
        <>
          {notice}
          <section className="grid gap-5 rounded-md border border-line bg-surface p-5 sm:p-7">
            <h2 className="text-[1.2rem] font-bold">{tk.ended.title}</h2>
            <dl className="grid grid-cols-2 gap-4 sm:flex sm:flex-wrap sm:gap-x-12">
              <div className="grid gap-1">
                <dt className="text-[0.8rem] font-bold text-muted">{tk.ended.outcome}</dt>
                <dd>{call.data ? <Badge tone={STATUS_TONE[call.data.status]}>{common.callStatus[call.data.status]}</Badge> : null}</dd>
              </div>
              <div className="grid gap-1">
                <dt className="text-[0.8rem] font-bold text-muted">{tk.ended.duration}</dt>
                <dd className="data text-[1.2rem]">{formatDuration(seconds)}</dd>
              </div>
              <div className="grid gap-1">
                <dt className="text-[0.8rem] font-bold text-muted">{tk.ended.cost}</dt>
                <dd className="data text-[1.2rem]">{call.data ? <Amount cents={call.data.costCents} unmeasuredCount={call.data.unmeasuredCount} estimatedCount={call.data.estimatedCount} /> : ""}</dd>
              </div>
            </dl>
            <div className="flex flex-wrap items-center gap-3 border-t border-line pt-5">
              <Button variant="primary" icon={<Phone size={18} weight="duotone" aria-hidden />} onClick={() => setPhase("idle")}>
                {tk.ended.again}
              </Button>
            </div>
          </section>
          {conversation}
          {sessionForForm ? <EvaluationForm session={sessionForForm} onSaved={() => (sessions.reload(), endedDetail.reload())} suggested={endedDetail.data?.suggested} markers={markers} /> : null}
        </>
      ) : null}

      <section className="grid gap-4">
        <h2 className="text-[1.2rem] font-bold">{t.history.title}</h2>
        {!sessions.data ? <Skeleton lines={3} /> : null}
        {sessions.data && allSessions.length === 0 ? (
          <EmptyState icon={<Flask size={32} weight="duotone" aria-hidden />} title={t.history.empty} />
        ) : null}
        {chosen.length === 2 && chosen[0] && chosen[1] ? <ComparisonView a={chosen[0]} b={chosen[1]} onClose={() => setCompareIds([])} /> : null}
        {allSessions.length > 0 ? (
          <div className="grid gap-2">
            <div className="flex flex-wrap items-center gap-3">
              <Button disabled={chosen.length !== 2} onClick={() => setCompareIds([...compareIds])}>
                {t.history.compare}
              </Button>
              <span className="text-[0.87rem] text-muted">{t.history.compareHint}</span>
            </div>
            <ul className="grid gap-3">
              {allSessions.map((session) => {
                const duration = session.endedAt ? formatDuration(Math.max(0, secondsBetween(session.startedAt, session.endedAt))) : "—";
                const picked = compareIds.includes(session.id);
                const open = expanded === session.id;
                return (
                  <li key={session.id} className="grid gap-3 rounded-md border border-line bg-surface p-4">
                    <div className="flex flex-wrap items-center gap-x-5 gap-y-2 text-[0.93rem]">
                      <label className="flex items-center gap-2" title={t.history.select}>
                        <input type="checkbox" checked={picked} onChange={() => toggleCompare(session.id)} aria-label={t.history.select} />
                      </label>
                      <span className="font-bold">{formatDateTime(session.createdAt, locale)}</span>
                      <span>{session.agentName ?? "—"}</span>
                      <span>{session.scenarioName ?? t.freeChat}</span>
                      <Badge tone={STATUS_TONE[session.status]}>{common.callStatus[session.status]}</Badge>
                      <span className="text-muted">
                        {t.history.duration}: {duration}
                      </span>
                      <span className="text-muted">
                        {t.history.cost}: {formatMoney(session.costCents, locale)}
                      </span>
                      <span className="text-muted">
                        {t.history.score}: {session.evaluation?.score ?? t.evaluation.noScore}
                      </span>
                      {session.isGolden ? <Badge tone="accent">{t.history.golden}</Badge> : null}
                      {session.realEffects ? <Badge tone="warn">{t.realEffects}</Badge> : null}
                      <Button
                        className="ml-auto"
                        onClick={() => {
                          setExpanded(open ? null : session.id);
                          if (!open) sessions.reload();
                        }}
                      >
                        {open ? t.history.close : t.history.open}
                      </Button>
                    </div>
                    {open ? (
                      <div className="grid gap-4 border-t border-line pt-4">
                        <h3 className="text-[0.93rem] font-bold">{t.history.transcript}</h3>
                        <SessionTranscript callId={session.callId} agentName={session.agentName ?? ""} />
                        <EvaluationForm session={session} onSaved={() => sessions.reload()} />
                      </div>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          </div>
        ) : null}
      </section>
    </div>
  );
}
