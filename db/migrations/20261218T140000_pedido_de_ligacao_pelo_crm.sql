-- O pedido de ligação que vem do DeskcommCRM (issue #330): uma regra de automação do CRM pede, pela
-- ação "chamar webhook", que o agente ligue para o contato do evento.
--
-- Uma linha por entrega do CRM. O CRM repete a mesma entrega (mesmo `delivery_id`) quando não
-- recebe 2xx, e a repetição não pode virar uma segunda ligação: a chave única segura isso. A linha
-- guarda o que aconteceu com o pedido, para a repetição receber a mesma resposta: a ligação que
-- saiu (`call_id`) ou a recusa da política de saída (`refusal_code`). O telefone não fica aqui; ele
-- está na própria ligação, que segue as regras de retenção dela.
--
-- O CRM manda também a chave `Idempotency-Key`: a mesma chave na mesma organização nunca vira uma
-- segunda ligação, mesmo numa entrega nova. O índice único segura isso no banco, e não só no código.
--
-- A linha é a prova da autorização: o campo do negócio e o valor afirmativo que ele trazia, e o
-- campo e a versão do texto que a pessoa aceitou, como estavam no pedido. Os nomes dos campos ficam
-- junto porque a configuração pode mudar depois.
-- Só acrescenta: quem já instalou não vê mudança até configurar o pedido pelo CRM.
create table crm_call_requests (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations (id) on delete cascade,
  delivery_id text not null check (length(delivery_id) between 1 and 200),
  idempotency_key text not null check (length(idempotency_key) between 1 and 200),
  consent_field text not null check (length(consent_field) between 1 and 60),
  consent_value text not null check (length(consent_value) between 1 and 60),
  consent_version_field text not null check (length(consent_version_field) between 1 and 60),
  consent_version text not null check (length(consent_version) between 1 and 100),
  call_id uuid,
  refusal_code text check (refusal_code is null or length(refusal_code) between 1 and 60),
  created_at timestamptz not null default now(),
  unique (organization_id, delivery_id)
);
create unique index crm_call_requests_idempotency_key_idx on crm_call_requests (organization_id, idempotency_key);

alter table crm_call_requests enable row level security;
alter table crm_call_requests force row level security;
create policy organization_isolation on crm_call_requests
  using (organization_id = nullif(current_setting('app.organization_id', true), '')::uuid)
  with check (organization_id = nullif(current_setting('app.organization_id', true), '')::uuid);
grant select, insert, update, delete on crm_call_requests to deskvoice_app, deskvoice_system;
