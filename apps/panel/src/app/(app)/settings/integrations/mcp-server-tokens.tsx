"use client";

import { Plus } from "@phosphor-icons/react";
import { useState } from "react";
import { fill } from "../../../../i18n/locales";
import en from "../../../../i18n/en/mcp";
import es from "../../../../i18n/es/mcp";
import ptBR from "../../../../i18n/pt-BR/mcp";
import { useDict, useLocale } from "../../../../i18n/provider";
import type { ServerTokenCreated, ServerTokenView } from "../../../../server/mcp-server-tokens";
import { api, useApi } from "../../../../ui/api";
import { CopyField } from "../../../../ui/copy-field";
import { useAction, useErrorText } from "../../../../ui/errors";
import { formatDateTime } from "../../../../ui/format";
import { Badge, Button, Field, Notice, Panel, TextInput } from "../../../../ui/kit";
import { useSupportSession } from "../../../../ui/me";

/** O cabeçalho é protocolo, igual em todo idioma: `<token>` marca onde vai o valor. */
const HEADER = "Authorization: Bearer <token>";

/**
 * Um token da lista. O botão de revogar só abre a confirmação, que nomeia o token. Revogado fica na
 * lista, marcado. Na sessão de suporte o botão aparece desativado: a API recusa a revogação a ela.
 */
export function McpServerTokenRow({
  token,
  support,
  confirming,
  busy,
  error,
  onAsk,
  onCancel,
  onRevoke,
}: {
  token: ServerTokenView;
  support: boolean;
  confirming: boolean;
  busy: boolean;
  error: string;
  onAsk: () => void;
  onCancel: () => void;
  onRevoke: () => void;
}) {
  const dict = useDict(ptBR, en, es);
  const t = dict.serverTokens;
  const locale = useLocale();
  const active = token.revokedAt === null;
  return (
    <li className="grid gap-2 rounded-sm border border-line px-4 py-3" data-testid={`mcp-server-token-${token.id}`}>
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-medium">{token.name}</span>
        {active ? <Badge tone="ok">{t.active}</Badge> : <Badge>{t.revoked}</Badge>}
      </div>
      <p className="text-[0.87rem] text-muted">
        {fill(t.createdAt, { when: formatDateTime(token.createdAt, locale) })} ·{" "}
        {token.lastUsedAt === null ? t.neverUsed : fill(t.lastUsed, { when: formatDateTime(token.lastUsedAt, locale) })}
        {token.revokedAt === null ? null : ` · ${fill(t.revokedAt, { when: formatDateTime(token.revokedAt, locale) })}`}
      </p>
      {active && !confirming ? (
        <div>
          <Button variant="ghost" disabled={support} onClick={onAsk}>
            {t.revoke}
          </Button>
        </div>
      ) : null}
      {active && confirming ? (
        <Notice tone="fail">
          <p className="font-medium">{fill(t.revokeTitle, { name: token.name })}</p>
          <p>{t.revokeBody}</p>
          <div className="mt-1 flex flex-wrap items-center gap-2">
            <Button variant="danger" disabled={support} busy={busy} onClick={onRevoke}>
              {fill(t.revokeYes, { name: token.name })}
            </Button>
            <Button variant="ghost" onClick={onCancel}>
              {dict.cancel}
            </Button>
          </div>
          {error ? <p className="text-fail">{error}</p> : null}
        </Notice>
      ) : null}
    </li>
  );
}

/** O token recém-criado: o valor em claro só existe aqui, na memória desta tela. */
export function McpServerTokenCreated({ created, onDone }: { created: ServerTokenCreated; onDone: () => void }) {
  const t = useDict(ptBR, en, es).serverTokens;
  return (
    <div className="grid gap-3 rounded-md border border-accent bg-surface p-4" data-testid="mcp-server-token-created">
      <div className="grid gap-1">
        <p className="font-bold">{fill(t.createdTitle, { name: created.name })}</p>
        <p className="text-[0.87rem] text-muted">{t.createdBody}</p>
      </div>
      <CopyField label={t.token} value={created.token} copy={t.copy} copied={t.copied}>
        <Button variant="ghost" onClick={onDone}>
          {t.done}
        </Button>
      </CopyField>
    </div>
  );
}

/** O DeskVoice como servidor MCP: o endereço, o cabeçalho e os tokens. Só quem administra a organização vê. */
export function McpServerTokens() {
  const t = useDict(ptBR, en, es).serverTokens;
  const errorText = useErrorText();
  const support = useSupportSession();
  const state = useApi<{ endpoint: string; tokens: ServerTokenView[] }>("/mcp-server-tokens");
  const creator = useAction();
  const revoker = useAction();
  const [name, setName] = useState("");
  const [created, setCreated] = useState<ServerTokenCreated | null>(null);
  const [revoking, setRevoking] = useState<string | null>(null);

  const create = (): void => {
    void creator.run(async () => {
      setCreated(await api<ServerTokenCreated>("/mcp-server-tokens", { body: { name } }));
      setName("");
      state.reload();
    });
  };
  const revoke = (id: string): void => {
    void revoker.run(() => api(`/mcp-server-tokens/${id}`, { method: "DELETE" })).then((ok) => {
      if (!ok) return;
      setRevoking(null);
      state.reload();
    });
  };

  return (
    <Panel title={t.title} description={t.lead}>
      <div className="grid gap-4" data-testid="mcp-server-tokens">
        {state.error ? <Notice tone="fail">{errorText(state.error)}</Notice> : null}
        {state.data ? (
          <div className="grid gap-3 md:grid-cols-2">
            <Field label={t.endpoint}>
              <TextInput mono readOnly value={state.data.endpoint} onFocus={(event) => event.target.select()} />
            </Field>
            <Field label={t.header}>
              <TextInput mono readOnly value={HEADER} onFocus={(event) => event.target.select()} />
            </Field>
          </div>
        ) : null}

        {created ? (
          <McpServerTokenCreated created={created} onDone={() => setCreated(null)} />
        ) : (
          <form
            className="grid gap-1.5"
            onSubmit={(event) => {
              event.preventDefault();
              create();
            }}
          >
            <div className="grid items-end gap-3 md:grid-cols-[minmax(0,1fr)_auto]">
              <Field label={t.name}>
                <TextInput value={name} onChange={(event) => setName(event.target.value)} required maxLength={80} disabled={support} />
              </Field>
              <Button type="submit" variant="secondary" icon={<Plus size={18} weight="bold" aria-hidden />} busy={creator.busy} disabled={support || name.trim() === ""}>
                {t.create}
              </Button>
            </div>
            <p className="text-[0.87rem] text-muted">{t.nameHint}</p>
          </form>
        )}
        {creator.error ? <Notice tone="fail">{creator.error}</Notice> : null}
        {support ? <p className="text-[0.87rem] text-muted">{t.support}</p> : null}

        {state.data?.tokens.length === 0 ? <p className="text-muted">{t.empty}</p> : null}
        <ul className="grid gap-3">
          {state.data?.tokens.map((token) => (
            <McpServerTokenRow
              key={token.id}
              token={token}
              support={support}
              confirming={revoking === token.id}
              busy={revoker.busy}
              error={revoking === token.id ? revoker.error : ""}
              onAsk={() => setRevoking(token.id)}
              onCancel={() => setRevoking(null)}
              onRevoke={() => revoke(token.id)}
            />
          ))}
        </ul>
      </div>
    </Panel>
  );
}
