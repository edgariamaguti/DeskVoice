import { playgroundScenarioInput } from "@deskvoice/core";
import { handle } from "../../../../../server/context";
import { SCENARIO_COLUMNS } from "../../../../../server/playground";

// A biblioteca de cenários do Playground (spec de 16/12/2026). Nenhum vem semeado: ela começa
// vazia, e quem testa cria os cenários pela tela (decisão 0024).
export const GET = handle({}, ({ q }) => q.many(`select ${SCENARIO_COLUMNS} from playground_scenarios order by name, id`));

export const POST = handle({ body: playgroundScenarioInput, configure: true, support: false }, async ({ q, body }) => {
  const created = await q.one<{ id: string }>(
    `insert into playground_scenarios (organization_id, slug, name, description, persona, script, criteria)
     values ($1, $2, $3, $4, $5::jsonb, $6::jsonb, $7::jsonb) returning id`,
    [q.organizationId, body.slug, body.name, body.description, JSON.stringify(body.persona), JSON.stringify(body.script), JSON.stringify(body.criteria)],
  );
  if (!created) throw new Error("Playground scenario was not created");
  return created;
});
