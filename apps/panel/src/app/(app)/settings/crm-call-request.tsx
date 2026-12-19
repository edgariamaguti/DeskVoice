"use client";

import { useState } from "react";
import en from "../../../i18n/en/settings";
import es from "../../../i18n/es/settings";
import { fill } from "../../../i18n/locales";
import ptBR from "../../../i18n/pt-BR/settings";
import { useDict } from "../../../i18n/provider";
import { useApi } from "../../../ui/api";
import { ActionStatus, useAction } from "../../../ui/errors";
import { Button, Field, Select, TextInput } from "../../../ui/kit";
import type { Agent, Me, Setting } from "../../../ui/types";
import { put } from "./setting-api";

interface Saved {
  agentId: string;
  consentField: string;
  consentVersionField: string;
}

/**
 * O pedido de ligação pelo CRM (#330): a regra de automação do CRM chama o endereço daqui com a ação
 * "chamar webhook", e o agente escolhido liga para o contato, se o negócio trouxer a autorização e a
 * versão do texto aceito.
 */
export function CrmCallRequest({ canConfigure }: { canConfigure: boolean }) {
  const t = useDict(ptBR, en, es);
  const saved = useApi<Setting<Saved | null>>("/settings/deskcomm.call_request");
  const agents = useApi<Agent[]>(canConfigure ? "/agents" : null);
  const me = useApi<Me>("/auth/me");
  const save = useAction();
  const remove = useAction();
  const current = saved.data?.value ?? null;
  const [agentId, setAgentId] = useState<string | null>(null);
  const [field, setField] = useState<string | null>(null);
  const [versionField, setVersionField] = useState<string | null>(null);
  const [secret, setSecret] = useState("");
  const chosenAgent = agentId ?? current?.agentId ?? "";
  const chosenField = field ?? current?.consentField ?? "";
  const chosenVersionField = versionField ?? current?.consentVersionField ?? "";
  const address = me.data?.organizationId && typeof window !== "undefined" ? `${window.location.origin}/api/v1/crm/call-requests/${me.data.organizationId}` : null;
  const agentName = (id: string): string => agents.data?.find((agent) => agent.id === id)?.name ?? id;

  return (
    <div className="grid gap-3 border-t border-line pt-4">
      <h3 className="font-bold">{t.crmCallTitle}</h3>
      <p className="max-w-prose text-muted">{t.crmCallLead}</p>
      <p className="max-w-prose text-muted">{t.crmCallConsent}</p>
      <p role="status">{current ? fill(t.crmCallOn, { agent: agentName(current.agentId), field: current.consentField, version: current.consentVersionField }) : t.crmCallOff}</p>
      {address ? <p className="data break-all">{fill(t.crmCallAddress, { url: address })}</p> : null}
      {canConfigure ? (
        <form
          className="grid gap-3"
          onSubmit={(event) => {
            event.preventDefault();
            void save.run(() => put("deskcomm.call_request", { agentId: chosenAgent, consentField: chosenField, consentVersionField: chosenVersionField, ...(secret.trim() && { secret: secret.trim() }) })).then((ok) => {
              if (!ok) return;
              setSecret("");
              saved.reload();
            });
          }}
        >
          <Field label={t.crmCallAgent}>
            <Select value={chosenAgent} onChange={(event) => setAgentId(event.target.value)} required>
              <option value="" disabled />
              {(agents.data ?? []).map((agent) => (
                <option key={agent.id} value={agent.id}>
                  {agent.name}
                </option>
              ))}
            </Select>
          </Field>
          <Field label={t.crmCallConsentField} hint={t.crmCallConsentFieldHint}>
            <TextInput mono value={chosenField} maxLength={60} required onChange={(event) => setField(event.target.value)} />
          </Field>
          <Field label={t.crmCallVersionField} hint={t.crmCallVersionFieldHint}>
            <TextInput mono value={chosenVersionField} maxLength={60} required onChange={(event) => setVersionField(event.target.value)} />
          </Field>
          <Field label={t.crmCallSecret} hint={t.crmCallSecretHint}>
            <TextInput type="password" autoComplete="new-password" value={secret} minLength={16} maxLength={200} required={!current} onChange={(event) => setSecret(event.target.value)} />
          </Field>
          <div className="flex flex-wrap items-center gap-3">
            <Button type="submit" busy={save.busy}>
              {t.crmCallSave}
            </Button>
            {current ? (
              <Button type="button" busy={remove.busy} onClick={() => void remove.run(() => put("deskcomm.call_request", null)).then(saved.reload)}>
                {t.crmCallRemove}
              </Button>
            ) : null}
            <ActionStatus action={save} />
            <ActionStatus action={remove} />
          </div>
        </form>
      ) : null}
    </div>
  );
}
