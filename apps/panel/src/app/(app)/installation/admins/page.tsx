"use client";

import { UserPlus } from "@phosphor-icons/react";
import { useState } from "react";
import en from "../../../../i18n/en/installation";
import es from "../../../../i18n/es/installation";
import { fill } from "../../../../i18n/locales";
import ptBR from "../../../../i18n/pt-BR/installation";
import { useDict, useLocale } from "../../../../i18n/provider";
import { api, useApi } from "../../../../ui/api";
import { ActionStatus } from "../../../../ui/errors";
import { formatDateTime } from "../../../../ui/format";
import { Badge, Button, Field, Notice, Panel, Skeleton, TextInput } from "../../../../ui/kit";
import { useMe } from "../../../../ui/me";
import teamEn from "../../../../i18n/en/team";
import teamEs from "../../../../i18n/es/team";
import teamPtBR from "../../../../i18n/pt-BR/team";
import { useInstallationAction } from "../errors";

interface Admin {
  accountId: string;
  email: string;
  name: string;
  since: string | null;
}

/** O cartão da conta que vai para a lista (`GET /installation/admins/candidate`). */
interface Candidate {
  email: string;
  createdAt: string;
  alreadyAdmin: boolean;
  origin: { name: string } | null;
  /** A conta tem organizações, mas a de nascimento não existe mais: nenhum nome confirma a origem. */
  originLost: boolean;
  organizations: { name: string; role: "owner" | "admin" | "operator"; since: string; disabled: boolean }[];
}

export default function InstallationAdmins() {
  const t = useDict(ptBR, en, es).admins;
  const locale = useLocale();
  const me = useMe();
  const { data, reload } = useApi<{ explicit: boolean; admins: Admin[] }>("/installation/admins");
  const remove = useInstallationAction();
  const roles = useDict(teamPtBR, teamEn, teamEs).roles;
  const look = useInstallationAction();
  const add = useInstallationAction();
  const [confirming, setConfirming] = useState<Admin | null>(null);
  const [email, setEmail] = useState("");
  const [candidate, setCandidate] = useState<Candidate | null>(null);
  // O nome da organização de origem, digitado por quem põe. A tela não o preenche nem o compara: a
  // conferência é do servidor.
  const [organization, setOrganization] = useState("");
  const closeCard = () => {
    setCandidate(null);
    setOrganization("");
  };
  return (
    <>
      <Panel title={t.title} description={t.lead}>
        {!data ? (
          <Skeleton />
        ) : (
          <div className="grid gap-3">
            {data.explicit ? null : <Notice>{t.implicit}</Notice>}
            <ul className="grid">
              {data.admins.map((admin) => (
                <li key={admin.accountId} className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-line py-3 last:border-b-0">
                  <span className="font-bold">{admin.name || admin.email}</span>
                  <span className="data text-muted">{admin.email}</span>
                  {admin.email === me?.email ? <Badge>{t.you}</Badge> : null}
                  <span className="text-[0.87rem] text-muted">{admin.since ? fill(t.since, { when: formatDateTime(admin.since, locale) }) : t.byRole}</span>
                  {/* Quem administra só pela regra da fundadora não tem marca para tirar. */}
                  {admin.since ? (
                    <span className="ml-auto">
                      <Button variant="ghost" onClick={() => setConfirming(admin)}>
                        {t.remove}
                      </Button>
                    </span>
                  ) : null}
                </li>
              ))}
            </ul>
            {confirming ? (
              <div className="grid gap-2 rounded-xs border border-warn p-3">
                <p>{fill(t.removeConfirm, { email: confirming.email })}</p>
                <div className="flex flex-wrap gap-2">
                  <Button
                    variant="danger"
                    busy={remove.busy}
                    onClick={() =>
                      void remove.run(() => api(`/installation/admins/${confirming.accountId}`, { method: "DELETE" })).then((ok) => {
                        setConfirming(null);
                        if (ok) reload();
                      })
                    }
                  >
                    {t.removeYes}
                  </Button>
                  <Button variant="ghost" onClick={() => setConfirming(null)}>
                    {t.cancel}
                  </Button>
                </div>
              </div>
            ) : null}
            <ActionStatus action={remove} />
          </div>
        )}
      </Panel>
      <Panel title={t.addTitle} description={t.addLead}>
        <form
          className="flex flex-wrap items-end gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            closeCard();
            void look.run(async () => setCandidate(await api<Candidate>(`/installation/admins/candidate?email=${encodeURIComponent(email.trim())}`)));
          }}
        >
          <Field label={t.email}>
            <TextInput
              className="max-w-md"
              type="email"
              required
              value={email}
              onChange={(event) => {
                setEmail(event.target.value);
                closeCard();
              }}
            />
          </Field>
          <Button type="submit" variant="primary" icon={<UserPlus size={18} weight="duotone" aria-hidden />} busy={look.busy}>
            {t.add}
          </Button>
        </form>
        {/* A busca só mostra o erro: achar a conta não é salvar nada. */}
        {look.error ? <Notice tone="fail">{look.error}</Notice> : null}
        {!candidate && add.done ? <ActionStatus action={add} /> : null}
        {candidate ? (
          <section aria-label={t.cardTitle} className="mt-3 grid gap-2 rounded-xs border border-warn p-3">
            <h3 className="font-bold">{t.cardTitle}</h3>
            <p className="data">{candidate.email}</p>
            <p className="text-muted">{fill(t.created, { when: formatDateTime(candidate.createdAt, locale) })}</p>
            {candidate.origin ? (
              <p className="font-bold">{fill(t.origin, { name: candidate.origin.name })}</p>
            ) : (
              <Notice>{candidate.originLost ? t.originLost : t.noOrigin}</Notice>
            )}
            {candidate.organizations.length > 0 ? (
              <div>
                <p className="text-[0.87rem] text-muted">{t.memberships}</p>
                <ul className="grid gap-1">
                  {candidate.organizations.map((org, index) => (
                    <li key={`${org.name}-${index}`}>
                      <span className="font-bold">{org.name}</span>{" "}
                      <span className="text-[0.87rem] text-muted">
                        {fill(t.membership, { role: roles[org.role], when: formatDateTime(org.since, locale) })}
                        {org.disabled ? ` · ${t.disabled}` : ""}
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
            {candidate.alreadyAdmin ? (
              <Notice>{t.alreadyAdmin}</Notice>
            ) : candidate.origin ? (
              <form
                className="flex flex-wrap items-end gap-2"
                onSubmit={(event) => {
                  event.preventDefault();
                  void add.run(() => api("/installation/admins", { body: { email: candidate.email, organization } })).then((ok) => {
                    if (!ok) return;
                    setEmail("");
                    closeCard();
                    reload();
                  });
                }}
              >
                <Field label={t.confirmLabel} hint={t.confirmHint}>
                  <TextInput className="max-w-md" autoComplete="off" value={organization} onChange={(event) => setOrganization(event.target.value)} />
                </Field>
                <Button type="submit" variant="primary" busy={add.busy} disabled={organization.trim() === ""}>
                  {t.confirm}
                </Button>
                <Button variant="ghost" onClick={closeCard}>
                  {t.cancel}
                </Button>
              </form>
            ) : null}
            {add.error ? <Notice tone="fail">{add.error}</Notice> : null}
          </section>
        ) : null}
      </Panel>
    </>
  );
}
