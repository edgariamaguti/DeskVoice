-- O texto do consentimento que a pessoa aceitou no formulário (registro 0023, fatia 4).
--
-- Quem configura a integração cola o texto exatamente como aparece no formulário. Cada mudança vira
-- uma versão nova, e as antigas ficam: o pedido guarda a versão que valia quando chegou, e a linha do
-- tempo da ligação diz qual texto a pessoa tinha aceitado. Só de acréscimo, como a auditoria.

create table integration_consent_texts (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations (id) on delete cascade,
  kind text not null check (kind in ('deskcomm_call_requests')),
  version int not null check (version >= 1),
  body text not null check (char_length(body) between 1 and 4000),
  created_at timestamptz not null,
  -- Quem colou o texto. Nulo se a pessoa saiu da equipe.
  created_by_user_id uuid,
  unique (organization_id, id),
  unique (organization_id, kind, version),
  foreign key (organization_id, created_by_user_id) references users (organization_id, id) on delete set null (created_by_user_id)
);
create index integration_consent_texts_author_idx on integration_consent_texts (organization_id, created_by_user_id);

alter table integration_consent_texts enable row level security;
alter table integration_consent_texts force row level security;
create policy organization_isolation on integration_consent_texts
  using (organization_id = nullif(current_setting('app.organization_id', true), '')::uuid)
  with check (organization_id = nullif(current_setting('app.organization_id', true), '')::uuid);
grant select, insert on integration_consent_texts to deskvoice_app, deskvoice_system;

-- O pedido guarda a versão do texto que valia quando chegou.
alter table call_requests add column consent_text_id uuid;
alter table call_requests
  add foreign key (organization_id, consent_text_id) references integration_consent_texts (organization_id, id) on delete set null (consent_text_id);
create index call_requests_consent_text_idx on call_requests (organization_id, consent_text_id);
