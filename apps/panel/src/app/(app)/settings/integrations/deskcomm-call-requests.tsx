"use client";

import { useState } from "react";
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
import { Badge, Button, Field, Notice, Panel, TextInput } from "../../../../ui/kit";

/** O que a API devolve. O segredo vem só na criação e na troca. */
interface Integration {
  key: { id: string; enabled: boolean; createdAt: string; rotatedAt: string | null } | null;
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
  const [secret, setSecret] = useState<string | null>(null);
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
      </div>
    </Panel>
  );
}
