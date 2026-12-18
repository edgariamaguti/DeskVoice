-- Playground de Ligação (desenho em docs/specs/2026-12-16-playground-de-ligacao.md).
--
-- Um cenário é um roteiro de teste salvo pela organização. Nenhum vem semeado: a biblioteca começa
-- vazia (decisão 0024). Uma sessão é uma ligação de teste feita pelo navegador com um cenário, ou sem
-- cenário nenhum (conversa livre). A ligação nasce em `calls` como qualquer chamada pelo navegador
-- (`channel = 'web'`), e a sessão aponta para ela: o custo, a transcrição e os eventos moram lá.
-- Nada aqui entra no extrato (`usage_ledger`): o custo da sessão é a soma das linhas da ligação.
-- Só acrescenta: quem já instalou não vê mudança até abrir o Playground.
create table playground_scenarios (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations (id) on delete cascade,
  -- Identificador estável do cenário na organização.
  slug text not null check (slug ~ '^[a-z0-9-]{1,60}$'),
  name text not null check (length(name) between 1 and 120),
  description text not null default '' check (length(description) <= 600),
  -- O perfil de quem liga (nome, negócio, desafio, faturamento, urgência): validado por zod em
  -- `packages/core/src/playground.ts` (`playgroundPersona`); o banco não interpreta.
  persona jsonb not null default '{}'::jsonb,
  -- O roteiro do testador: [{ say, goal }], em ordem.
  script jsonb not null default '[]'::jsonb,
  -- Os critérios de sucesso do cenário, um por linha.
  criteria jsonb not null default '[]'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, id),
  unique (organization_id, slug)
);
create index playground_scenarios_org_idx on playground_scenarios (organization_id, name);

create table playground_sessions (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations (id) on delete cascade,
  agent_id uuid not null,
  -- Nulo na conversa livre. Apagar o cenário não leva a sessão: a ligação de teste existiu.
  scenario_id uuid,
  call_id uuid not null,
  -- Quem pediu a sessão. Sem chave: a sessão fica mesmo que a pessoa saia da organização.
  user_id uuid,
  -- `false` (o padrão): as ferramentas que escrevem fora não agem nesta sessão; devolvem que foi
  -- anotado e a linha do tempo marca `withheld`. `true` só por escolha explícita de dono/admin.
  real_effects boolean not null default false,
  -- A avaliação de quem testou (checklist, nota, observações): validada por zod na rota.
  evaluation jsonb,
  rated_at timestamptz,
  -- Sessão de referência (golden) para comparar com as próximas do mesmo cenário.
  is_golden boolean not null default false,
  created_at timestamptz not null default now(),
  unique (organization_id, id),
  -- Uma ligação é de uma sessão só.
  unique (organization_id, call_id),
  foreign key (organization_id, agent_id) references agents (organization_id, id) on delete cascade,
  foreign key (organization_id, scenario_id) references playground_scenarios (organization_id, id) on delete set null (scenario_id),
  foreign key (organization_id, call_id) references calls (organization_id, id) on delete cascade
);
create index playground_sessions_org_idx on playground_sessions (organization_id, created_at desc);

-- Mesmo isolamento das outras tabelas da organização.
alter table playground_scenarios enable row level security;
alter table playground_scenarios force row level security;
create policy organization_isolation on playground_scenarios
  using (organization_id = nullif(current_setting('app.organization_id', true), '')::uuid)
  with check (organization_id = nullif(current_setting('app.organization_id', true), '')::uuid);
grant select, insert, update, delete on playground_scenarios to deskvoice_app, deskvoice_system;

alter table playground_sessions enable row level security;
alter table playground_sessions force row level security;
create policy organization_isolation on playground_sessions
  using (organization_id = nullif(current_setting('app.organization_id', true), '')::uuid)
  with check (organization_id = nullif(current_setting('app.organization_id', true), '')::uuid);
grant select, insert, update, delete on playground_sessions to deskvoice_app, deskvoice_system;
