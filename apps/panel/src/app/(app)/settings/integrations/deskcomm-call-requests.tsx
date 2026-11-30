"use client";

import { useEffect, useState } from "react";
import commonEn from "../../../../i18n/en/common";
import en from "../../../../i18n/en/deskcomm-integration";
import commonEs from "../../../../i18n/es/common";
import es from "../../../../i18n/es/deskcomm-integration";
import { fill } from "../../../../i18n/locales";
import commonPtBR from "../../../../i18n/pt-BR/common";
import ptBR from "../../../../i18n/pt-BR/deskcomm-integration";
import { useDict, useLocale } from "../../../../i18n/provider";
import { api, useApi } from "../../../../ui/api";
import { ActionStatus, useAction } from "../../../../ui/errors";
import { formatDateTime } from "../../../../ui/format";
import { Badge, Button, Field, Notice, Panel, Select, TextArea, TextInput } from "../../../../ui/kit";
import type { Agent } from "../../../../ui/types";

/** O que a API devolve. O segredo vem só na criação e na troca. */
interface Settings {
  agentId: string | null;
  consentField: string | null;
  consentValue: string | null;
  consentText: string | null;
  consentTextVersion: number | null;
}
interface Integration {
  key: { id: string; enabled: boolean; createdAt: string; rotatedAt: string | null } | null;
  settings: Settings;
  url: string | null;
  publicAddress: boolean;
  secret?: string;
}

const PATH = "/integrations/deskcomm";

/**
 * A chave do pedido de ligação que chega do DeskcommCRM (registro 0023, fatia 2). Só de quem
 * administra. O segredo aparece uma vez, logo depois de criar ou trocar, e some ao sair da tela.
 */
export function DeskcommCallRequests() {
  const t = useDict(ptBR, en, es);
  const common = useDict(commonPtBR, commonEn, commonEs);
  const locale = useLocale();
  const integration = useApi<Integration>(PATH);
  const action = useAction();
  const saveRules = useAction();
  const agents = useApi<Agent[]>("/agents");
  const [secret, setSecret] = useState<string | null>(null);
  // As regras como estão nos campos; o valor de sim nasce `true`, o que a caixa da Meta manda.
  const [rules, setRules] = useState({ agentId: "", consentField: "", consentValue: "true", consentText: "" });
  // Trocar e desligar esperam confirmação: o botão só abre o pedido.
  const [confirming, setConfirming] = useState<"rotate" | "disable" | null>(null);

  const issue = (): Promise<boolean> =>
    action.run(async () => {
      const issued = await api<Integration>(PATH, { method: "POST" });
      setSecret(issued.secret ?? null);
      setConfirming(null);
      integration.reload();
    });
  const turnOff = (): Promise<boolean> =>
    action.run(async () => {
      await api<Integration>(PATH, { method: "DELETE" });
      setSecret(null);
      setConfirming(null);
      integration.reload();
    });

  const data = integration.data;
  const key = data?.key ?? null;
  useEffect(() => {
    const saved = integration.data?.settings;
    if (saved) setRules({ agentId: saved.agentId ?? "", consentField: saved.consentField ?? "", consentValue: saved.consentValue ?? "true", consentText: saved.consentText ?? "" });
  }, [integration.data]);
  const complete = data?.settings.agentId && data.settings.consentField && data.settings.consentValue && data.settings.consentText;
  const save = (): Promise<boolean> =>
    saveRules.run(async () => {
      await api<Integration>(`${PATH}/settings`, { method: "PUT", body: { agentId: rules.agentId, consentField: rules.consentField, consentValue: rules.consentValue, consentText: rules.consentText } });
      integration.reload();
    });

  return (
    <Panel
      title={t.title}
      description={t.lead}
      actions={key ? <Badge tone={key.enabled ? "ok" : "neutral"}>{key.enabled ? t.enabled : t.disabled}</Badge> : undefined}
    >
      <div className="grid gap-4">
        {data && !data.publicAddress ? <Notice tone="warn">{t.notPublic}</Notice> : null}
        {key && data?.url ? (
          <>
            <Field label={t.address}>
              <TextInput mono readOnly value={data.url} onFocus={(event) => event.currentTarget.select()} />
            </Field>
            <p className="text-[0.87rem] text-muted">{t.addressHint}</p>
            <p className="text-[0.87rem] text-muted">
              {key.rotatedAt ? fill(t.rotatedAt, { at: formatDateTime(key.rotatedAt, locale) }) : fill(t.createdAt, { at: formatDateTime(key.createdAt, locale) })}
            </p>
          </>
        ) : data ? (
          <p className="text-muted">{t.none}</p>
        ) : null}
        {secret ? (
          <Notice tone="warn">
            <Field label={t.secret}>
              <TextInput mono readOnly value={secret} onFocus={(event) => event.currentTarget.select()} />
            </Field>
            <p className="mt-1">{t.secretOnce}</p>
          </Notice>
        ) : null}
        {confirming ? (
          <Notice tone="fail">
            <p>{confirming === "rotate" ? t.rotateConfirm : t.disableConfirm}</p>
            <div className="mt-1 flex flex-wrap gap-2">
              <Button variant="danger" busy={action.busy} onClick={() => void (confirming === "rotate" ? issue() : turnOff())}>
                {confirming === "rotate" ? t.rotateYes : t.disableYes}
              </Button>
              <Button variant="ghost" onClick={() => setConfirming(null)}>
                {common.actions.cancel}
              </Button>
            </div>
          </Notice>
        ) : null}
        {data ? (
          <div className="flex flex-wrap items-center gap-3">
            {key ? (
              <>
                <Button variant="secondary" onClick={() => setConfirming("rotate")}>
                  {t.rotate}
                </Button>
                {key.enabled ? (
                  <Button variant="ghost" onClick={() => setConfirming("disable")}>
                    {t.disable}
                  </Button>
                ) : null}
              </>
            ) : (
              <Button busy={action.busy} onClick={() => void issue()}>
                {t.create}
              </Button>
            )}
            <ActionStatus action={action} />
          </div>
        ) : null}
        {key ? (
          <form
            className="grid gap-4 border-t border-line pt-4"
            onSubmit={(event) => {
              event.preventDefault();
              void save();
            }}
          >
            <div className="grid gap-1">
              <h3 className="font-bold text-ink">{t.rulesTitle}</h3>
              <p className="text-[0.93rem] text-muted">{t.rulesLead}</p>
            </div>
            {!complete ? <Notice tone="warn">{t.rulesMissing}</Notice> : null}
            <div className="grid gap-3 md:grid-cols-2">
              <Field label={t.agent}>
                <Select value={rules.agentId} onChange={(event) => setRules({ ...rules, agentId: event.target.value })} required>
                  <option value="">{t.agentNone}</option>
                  {(agents.data ?? []).map((agent) => (
                    <option key={agent.id} value={agent.id}>
                      {agent.name}
                    </option>
                  ))}
                </Select>
              </Field>
              <Field label={t.consentValue}>
                <TextInput mono value={rules.consentValue} onChange={(event) => setRules({ ...rules, consentValue: event.target.value })} required maxLength={100} />
              </Field>
            </div>
            <Field label={t.consentField}>
              <TextInput mono value={rules.consentField} onChange={(event) => setRules({ ...rules, consentField: event.target.value })} required maxLength={100} placeholder={t.consentFieldPlaceholder} />
            </Field>
            <p className="text-[0.87rem] text-muted">{t.consentFieldHint}</p>
            <Field label={t.consentText}>
              <TextArea rows={5} value={rules.consentText} onChange={(event) => setRules({ ...rules, consentText: event.target.value })} required maxLength={4000} />
            </Field>
            <p className="text-[0.87rem] text-muted">
              {t.consentTextHint}
              {data?.settings.consentTextVersion ? ` ${fill(t.consentTextVersion, { version: data.settings.consentTextVersion })}` : null}
            </p>
            <p className="text-[0.87rem] text-muted">{t.notLegalAdvice}</p>
            <div className="flex flex-wrap items-center gap-3">
              <Button type="submit" busy={saveRules.busy}>
                {t.saveRules}
              </Button>
              <ActionStatus action={saveRules} />
            </div>
          </form>
        ) : null}
      </div>
    </Panel>
  );
}
