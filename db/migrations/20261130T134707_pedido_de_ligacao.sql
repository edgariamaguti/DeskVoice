-- O pedido de ligação que chega do DeskcommCRM (registro 0023, fatia 3a).
--
-- Cada linha é um envio da automação do CRM que passou pela assinatura. Aceito, ele nasce `due` e
-- só vira chamada pelo processo de voz, por `startOutboundCall`, que confere a política de saída na
-- hora de discar (fatia 3b). Recusado, ele nasce `refused` com o motivo e não liga: a linha fica
-- como resposta a "por que esta pessoa não recebeu a ligação?". Nada aqui origina chamada.

-- O que a integração precisa para ligar: o agente que liga, e o campo do lead que guarda o
-- consentimento com o valor que conta como sim. Sem os três, nenhum pedido é aceito.
alter table integration_keys add column agent_id uuid;
alter table integration_keys add column consent_field text check (char_length(consent_field) between 1 and 100);
alter table integration_keys add column consent_value text check (char_length(consent_value) between 1 and 100);
alter table integration_keys add constraint integration_keys_organization_id_id_key unique (organization_id, id);
alter table integration_keys
  add foreign key (organization_id, agent_id) references agents (organization_id, id) on delete set null (agent_id);
create index integration_keys_agent_idx on integration_keys (organization_id, agent_id);

create table call_requests (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations (id) on delete cascade,
  -- A chave que conferiu o envio. Trocar a chave não apaga o pedido.
  integration_key_id uuid,
  -- O `X-Webhook-Delivery` do CRM: o mesmo id nas retentativas e no Reenviar.
  delivery_id text not null check (char_length(delivery_id) between 1 and 200),
  -- Quem liga: o agente da integração no momento do pedido.
  agent_id uuid,
  -- O número do contato, em E.164. Nulo quando o envio não trouxe um número válido.
  to_e164 text,
  -- Os ids do lado do CRM, para achar o lead e o contato lá. Texto livre do CRM, com teto.
  crm_lead_id text check (char_length(crm_lead_id) <= 100),
  crm_contact_id text check (char_length(crm_contact_id) <= 100),
  -- O consentimento lido: o campo configurado e o valor que veio no envio.
  consent_field text check (char_length(consent_field) <= 100),
  consent_value text check (char_length(consent_value) <= 100),
  -- A hora do evento no CRM (`occurred_at`), quando veio; senão, a da chegada.
  requested_at timestamptz not null,
  due_at timestamptz not null,
  status text not null check (status in ('due', 'placed', 'refused', 'expired', 'cancelled')),
  -- Por que o pedido não virou ligação. Os da chegada (fatia 3a) e os da política e da discagem (3b).
  refusal_code text check (refusal_code in (
    'not_configured', 'no_consent', 'invalid_number', 'recently_requested',
    'organization_suspended', 'outbound_disabled', 'outbound_not_allowed', 'spend_cap_reached', 'outside_window', 'do_not_call',
    'daily_cap_reached', 'attempts_exhausted', 'agent_not_found', 'agent_disabled', 'no_line', 'originate_failed'
  )),
  result_call_id uuid,
  created_at timestamptz not null,
  check ((status = 'refused') = (refusal_code is not null)),
  unique (organization_id, id),
  unique (organization_id, delivery_id),
  foreign key (organization_id, integration_key_id) references integration_keys (organization_id, id) on delete set null (integration_key_id),
  foreign key (organization_id, agent_id) references agents (organization_id, id) on delete set null (agent_id),
  foreign key (organization_id, result_call_id) references calls (organization_id, id) on delete set null (result_call_id)
);
-- O processo de voz procura as linhas `due`; a chegada procura pelo número nas últimas 24 horas.
create index call_requests_due_idx on call_requests (status, due_at) where status = 'due';
create index call_requests_to_idx on call_requests (organization_id, to_e164, created_at);
create index call_requests_key_idx on call_requests (organization_id, integration_key_id);
create index call_requests_agent_idx on call_requests (organization_id, agent_id);
create index call_requests_result_idx on call_requests (organization_id, result_call_id);

alter table call_requests enable row level security;
alter table call_requests force row level security;
create policy organization_isolation on call_requests
  using (organization_id = nullif(current_setting('app.organization_id', true), '')::uuid)
  with check (organization_id = nullif(current_setting('app.organization_id', true), '')::uuid);
grant select, insert, update, delete on call_requests to deskvoice_app, deskvoice_system;

-- A ligação aponta para o pedido que a originou. Nula em toda ligação de antes e em toda que não
-- nasceu de um pedido.
alter table calls add column call_request_id uuid;
alter table calls
  add foreign key (organization_id, call_request_id) references call_requests (organization_id, id) on delete set null (call_request_id);
create index calls_call_request_idx on calls (organization_id, call_request_id) where call_request_id is not null;
