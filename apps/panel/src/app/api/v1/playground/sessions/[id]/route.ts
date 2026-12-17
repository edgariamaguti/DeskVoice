import { handle } from "../../../../../../server/context";
import { playgroundSession, playgroundSessionDetail, playgroundSessionPatch } from "../../../../../../server/playground";

export const GET = handle({}, ({ q, params }) => playgroundSessionDetail(q, params.id ?? ""));

// A avaliação de quem testou (checklist, nota, observações) e a marca de sessão de referência.
// Quem pode testar pode avaliar: operador incluído.
export const PATCH = handle({ body: playgroundSessionPatch, support: false }, async ({ q, params, body }) => {
  if (body.evaluation !== undefined) {
    await q.exec("update playground_sessions set evaluation = $2::jsonb, rated_at = now() where id = $1", [params.id ?? "", JSON.stringify(body.evaluation)]);
  }
  if (body.isGolden !== undefined) {
    await q.exec("update playground_sessions set is_golden = $2 where id = $1", [params.id ?? "", body.isGolden]);
  }
  return playgroundSession(q, params.id ?? "");
});
