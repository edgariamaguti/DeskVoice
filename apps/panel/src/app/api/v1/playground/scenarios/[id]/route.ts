import { playgroundScenarioInput } from "@deskvoice/core";
import { handle, notFound } from "../../../../../../server/context";
import { SCENARIO_COLUMNS } from "../../../../../../server/playground";

const patchBody = playgroundScenarioInput.partial().refine((value) => Object.keys(value).length > 0, { message: "nothing to change" });

// Editar um cenário da organização. O `slug` pode mudar como o resto.
export const PATCH = handle({ body: patchBody, configure: true, support: false }, async ({ q, params, body }) => {
  const sets: string[] = [];
  const values: unknown[] = [params.id];
  const push = (column: string, value: unknown, cast?: string): void => {
    values.push(value);
    sets.push(`${column} = $${values.length}${cast ?? ""}`);
  };
  if (body.slug !== undefined) push("slug", body.slug);
  if (body.name !== undefined) push("name", body.name);
  if (body.description !== undefined) push("description", body.description);
  if (body.persona !== undefined) push("persona", JSON.stringify(body.persona), "::jsonb");
  if (body.script !== undefined) push("script", JSON.stringify(body.script), "::jsonb");
  if (body.criteria !== undefined) push("criteria", JSON.stringify(body.criteria), "::jsonb");
  if (sets.length === 0) throw notFound();
  const updated = await q.exec(`update playground_scenarios set ${sets.join(", ")}, updated_at = now() where id = $1`, values);
  if (updated === 0) throw notFound();
  const row = await q.one(`select ${SCENARIO_COLUMNS} from playground_scenarios where id = $1`, [params.id]);
  if (!row) throw notFound();
  return row;
});

// Apagar um cenário customizado. A sessão de teste que o usou fica no histórico, com `scenarioId` nulo.
export const DELETE = handle({ configure: true, support: false }, async ({ q, params }) => {
  if ((await q.exec("delete from playground_scenarios where id = $1", [params.id])) === 0) throw notFound();
  return null;
});
