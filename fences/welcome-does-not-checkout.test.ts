// dono: @DeskLabs-OpenSource/maintainers
// motivo: `pull_request_target` e `workflow_run` rodam com o token do repositório de destino, mesmo
//   quando o evento veio de um fork. Fazer checkout do código do fork ou chamar action de terceiros
//   ali entrega esse token a código que ninguém revisou (a classe de ataque "pwn request"). Pelo
//   mesmo caminho entram o artefato que a run do fork gerou (download-artifact), o script que
//   roda com o token (github-script) e o texto do evento escrito direto no shell: o nome do ramo e
//   o título vêm de quem abriu o PR.
// revisar em: 2027-05-10
import { describe, it, expect } from "vitest";
import { REPO_ROOT, asRecord, expectClean, fixture, jobs, loadWorkflows, triggers } from "./_lib";

/** Gatilhos que rodam com o token de escrita do repositório mesmo quando o evento veio de um fork. */
const PRIVILEGED = new Set(["pull_request_target", "workflow_run"]);

/** Actions do GitHub que, nesses gatilhos, trazem para dentro algo do fork ou rodam código com o token. */
const REFUSED = ["actions/checkout", "actions/download-artifact", "actions/github-script"];

/** Só actions mantidas pelo GitHub, e nenhuma das recusadas (ação local também exige checkout). */
function allowed(uses: string): boolean {
  return /^(actions|github)\//.test(uses) && !REFUSED.some((refused) => uses.startsWith(`${refused}@`) || uses === refused);
}

/** Expressão `${{ }}`, casada sem gula para atravessar o `{0}` de um format(). */
const EXPRESSION = /\$\{\{([\s\S]*?)\}\}/g;
/** Dado do evento dentro da expressão, em ponto ou em colchetes: o valor vira código antes de o bash rodar. */
const EVENT_DATA = /\bgithub\s*(\.\s*|\[\s*['"])(event|head_ref)\b(?!_)/;

function check(root: string): string[] {
  const violations: string[] = [];
  for (const { file, doc } of loadWorkflows(root)) {
    if (!triggers(doc).some((t) => PRIVILEGED.has(t))) continue;
    for (const [name, job] of jobs(doc)) {
      const steps = Array.isArray(job.steps) ? job.steps.map(asRecord) : [];
      for (const uses of [job.uses, ...steps.map((step) => step.uses)]) {
        if (typeof uses === "string" && !allowed(uses)) violations.push(`${file}: job \`${name}\` usa \`${uses}\``);
      }
      for (const step of steps) {
        if (typeof step.run !== "string") continue;
        for (const [found, inside] of step.run.matchAll(EXPRESSION)) {
          if (EVENT_DATA.test(inside ?? "")) violations.push(`${file}: job \`${name}\` escreve \`${found}\` no shell`);
        }
      }
    }
  }
  return violations;
}

describe("welcome-does-not-checkout", () => {
  it("workflow de pull_request_target ou workflow_run não baixa código nem chama action de terceiros", () => {
    expectClean(
      check(REPO_ROOT),
      "Workflow com `pull_request_target` ou `workflow_run` só comenta ou etiqueta, com `gh api` num passo `run`, sem checkout, download-artifact nem github-script; dado do evento entra pelo `env:` do passo, nunca como `${{ github.event... }}` no script. Se precisa do código do PR, o lugar é o ci.yml (`pull_request`), que roda sem segredo e sem escrita.",
    );
  });

  it("reprova checkout, artefato, github-script, action de terceiros, action local e evento no shell", () => {
    expect(check(fixture("welcome-does-not-checkout"))).toEqual([
      ".github/workflows/after-ci.yml: job `label` usa `actions/checkout@v4`",
      ".github/workflows/after-ci.yml: job `label` usa `actions/download-artifact@v4`",
      ".github/workflows/after-ci.yml: job `label` escreve `${{ github.event.workflow_run.head_branch }}` no shell",
      ".github/workflows/after-ci.yml: job `label` escreve `${{ format('{0}', github.event.workflow_run.head_branch) }}` no shell",
      ".github/workflows/after-ci.yml: job `label` escreve `${{ github['event'].workflow_run.head_branch }}` no shell",
      ".github/workflows/welcome.yml: job `greet` usa `actions/checkout@v4`",
      ".github/workflows/welcome.yml: job `greet` usa `someone/comment-action@v1`",
      ".github/workflows/welcome.yml: job `greet` usa `./.github/actions/setup`",
      ".github/workflows/welcome.yml: job `greet` usa `actions/github-script@v7`",
      ".github/workflows/welcome.yml: job `greet` escreve `${{ github.head_ref }}` no shell",
    ]);
  });
});
