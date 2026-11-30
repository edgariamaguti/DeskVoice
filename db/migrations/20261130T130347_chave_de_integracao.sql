-- A chave de integração (registro 0023, fatia 2): uma por organização e por tipo, e o único tipo é o
-- pedido de ligação que chega do DeskcommCRM. O segredo é o mesmo que o CRM usa para assinar o
-- envio da automação `call_webhook` (HMAC-SHA256). Por isso ele fica cifrado e não em resumo:
-- conferir a assinatura pede o segredo, e não só o resumo dele.
--
-- O `id` vai no endereço da rota pública e só diz qual chave conferir. Sozinho ele não autoriza
-- nada.

create table integration_keys (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations (id) on delete cascade,
  -- Vocabulário fechado em packages/core (`INTEGRATION_KINDS`).
  kind text not null check (kind in ('deskcomm_call_requests')),
  -- Cifrado com `encryptSecret`. Nunca volta pela API.
  secret_enc text not null,
  -- Desligada recusa todo pedido, e a chave continua guardada até ser trocada.
  enabled boolean not null default true,
  created_at timestamptz not null,
  rotated_at timestamptz,
  unique (organization_id, kind)
);

alter table integration_keys enable row level security;
alter table integration_keys force row level security;
create policy organization_isolation on integration_keys
  using (organization_id = nullif(current_setting('app.organization_id', true), '')::uuid)
  with check (organization_id = nullif(current_setting('app.organization_id', true), '')::uuid);
-- Os mesmos direitos das outras tabelas da organização. A tela cria, troca e desliga pela
-- organização. A rota pública acha a chave pelo `id` pelo papel de sistema, antes de saber a
-- organização, e só lê (`findIntegrationKeyForRequest`).
grant select, insert, update, delete on integration_keys to deskvoice_app, deskvoice_system;
