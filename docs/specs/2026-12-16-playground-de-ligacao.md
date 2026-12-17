# Playground de Ligação: testar o agente por voz, com cenário, avaliação e histórico

- **Estado:** desenho aceito pelo dono em 16/12/2026; fatias F1 e F2 implementadas, F3 pendente.
- **Data:** 2026-12-16
- **Quem pediu:** o dono, a partir da especificação do Playground de Ligação (Muse, 16/12/2026).
- **Base medida:** `origin/main` em `3805c80` (0.64.0).

## 1. Problema

O painel não roda teste de texto no motor Gemini Live ("Este motor ainda não roda testes"), e a
conversa pelo navegador (`calls/talk`) é crua: sem cenário, sem roteiro, sem avaliação e sem
histórico comparável. Falta um lugar para testar qualquer agente por voz, no navegador, com
critérios de sucesso e guardado para comparar depois de mudar o prompt — sem telefonia e sem
custo de tronco.

## 2. O que já existia no código (conferido antes de desenhar)

- **A ligação por voz no navegador já está pronta.** `apps/panel/src/app/(app)/calls/talk/page.tsx`
  e `apps/panel/src/audio/call.ts` falam com `apps/voice/src/web-calls.ts` e `web-transport.ts` por
  WebSocket PCM16 8 kHz (não é WebRTC). Token de 60 s, no máximo 3 chamadas web simultâneas por
  organização, teto de custo e de duração por chamada e teto de gasto do mês. Só recusa o motor
  `simulated`; Gemini Live é aceito. Grava em `calls` com `channel = 'web'`, com transcrição ao vivo,
  mudo, latência por turno e custo no fim.
- **"Simular uma chamada" (`/api/v1/calls/simulate`) é outro motor** — o `simulated`, de roteiro e
  sem voz. Não é base de transporte.
- **`agent_tests`/`agent_test_runs` são de texto** (veredito por turno, `config_hash`). Não têm
  duração, áudio nem latência: sessão de voz não estende isso.
- **Efeitos segurados têm precedente**: `notifyHumans` (`packages/tools/src/notify.ts`) segura o
  WhatsApp da chamada `simulated` e devolve `withheld`; o resto das ferramentas de escrita não
  era segurado em nenhum caminho.
- **Não existe "lead de formulário"** neste repositório: o contexto de chamada é montado em
  `call-session.ts` com `composeInstructions` (instruções do agente + destinos + bloco lembrado).
- **O preço por minuto** vem do `pricing` de cada motor (`packages/voice-engine/src/engines/*`),
  exposto em `/api/v1/engines`. O Gemini Live só tem preço por token (sem `centsPerMinute`).
- **Gravação** (`openRecording` em `call-session.ts`) não filtra canal: vale para qualquer chamada
  que passe por ela, inclusive a web, quando `calls.recording_enabled` está ligado.
- **A tela `talk` e a rota `/calls/web` não têm restrição de papel**: operador já pode ligar.

## 3. Alternativas

- **Estender `agent_test_runs`** para voz: recusado. É de texto, não tem duração nem áudio, e
  o schema (`turns jsonb` com veredito por turno) não tem lugar para transcrição nem latência.
- **Tabela nova `playground_sessions` + nova fonte no `usage_ledger`**: recusado na implementação.
  A ligação de playground é uma chamada web em `calls`, e o custo dela já está em `usage_ledger`
  pelo `call_id` (voz, filtro, analista). A sessão aponta para a chamada: o custo da sessão é a soma
  das linhas da ligação, e o teto do mês vale sem caminho novo. Escolhemos o menor caminho.
- **Tabela nova `playground_sessions` + `playground_scenarios`** (escolhida): a sessão só aponta a
  chamada; nada de custo, transcrição ou evento é duplicado.

## 4. Decisões do dono (16/12/2026)

1. **Custo entra no teto mensal da organização:** sim — a ligação de playground é uma chamada web
   comum, então já entra na soma do mês e no teto de gasto, sem código novo.
2. **Quem liga "efeitos reais":** só dono/admin, por sessão, desligado por padrão; a sessão de
   suporte da instalação nunca. A rota recusa com 403 a quem não é dono/admin.
3. **i18n:** os três idiomas (pt-BR, en, es) já na F1, como no resto do painel.

## 5. O contrato

### 5.1 Dados (`db/migrations/20261217T100512_playground_de_ligacao.sql`)

- **`playground_scenarios`**: `slug` (único por organização), `name`, `description`, `persona`,
  `script` e `criteria` (jsonb, validados por zod em `packages/core/src/playground.ts`). RLS por
  organização e grants como as demais.
- **`playground_sessions`**: `agent_id`, `scenario_id` (nulo na conversa livre; apagar o cenário
  anula a coluna e mantém a sessão), `call_id` (único por organização), `user_id`, `real_effects`
  (padrão `false`), `evaluation`, `rated_at`, `is_golden`, `created_at`. Apagar o agente leva as
  sessões; apagar a chamada também.
- O estado da sessão (ligando, concluída, falhou) não é duplicado: é o da chamada em `calls`.

### 5.2 Os oito cenários de SDR

São exemplos, não semeados: a biblioteca de cada organização começa vazia, e quem testa cria os
cenários pela tela. Decisão 2A da issue [#772](https://github.com/DeskLabs-OpenSource/DeskVoice/issues/772),
registrada em [`0024`](../decisions/0024-playground-de-ligacao.md): cenário de venda semeado é regra
de um ramo de negócio no núcleo, e viria só em português. Os oito, como exemplo de biblioteca: lead
ideal, pede preço cedo, corrige horário, não qualifica, pede humano/opt-out, ocupado, pergunta se é
IA e loop de comparação.

### 5.3 O bloco de contexto

`playgroundContextBlock(persona)` monta o perfil de quem liga (nome, negócio, desafio, faturamento,
urgência; só os campos preenchidos) entre `<perfil-do-lead-de-teste>` e o marcador de fechamento,
com o mesmo escape do bloco lembrado (`rememberedLiteral`). O texto entra depois das instruções do
agente, em `call-session.ts` (`withPlayground`), como dado — nunca como instrução. **O roteiro do
testador não entra**: ele é da tela, e o agente que soubesse o que vai ser perguntado não estaria
sendo testado. O roteiro do motor simulado passa intacto (qualquer texto colado quebraria o JSON).

### 5.4 A chamada de playground

`POST /api/v1/playground/sessions` (painel) manda `playground: { scenarioId, realEffects }` para o
processo de voz em `POST /calls/web`. Em `web-calls.ts`, o cenário é conferido antes de a chamada
nascer (cenário de outra organização ou apagado recusa com `scenario_not_found`, sem chamada
órfã), e a chamada e a sessão nascem na mesma transação. A resposta (`sessionId`, `callId`,
`token`, `ws`) abre o mesmo WebSocket de sempre.

### 5.5 Efeitos segurados

`Tool.effect = "outside"` marca as ferramentas que escrevem fora do sistema: `agenda_marcar`,
`agenda_remarcar`, `send_whatsapp`, `create_task`, `call_webhook`, `notify_human` e
`request_approval`. Na sessão de playground com `real_effects = false`, `runTool` não as executa:
devolve `ok: true` com `withheld: true` e um texto para o modelo seguir a conversa sem mencionar o
teste. O `tool_called` continua sendo gravado (é o que a avaliação vai procurar), e o `tool_result`
sai com `withheld: true` para a linha do tempo e para a autodetecção. `notifyHumans` também segura
o WhatsApp por `withholdEffects`. Com `real_effects = true`, tudo se comporta como chamada comum.

### 5.6 O custo

O custo da sessão é o da ligação (`calls.cost_cents`, soma do extrato pelo `call_id`). Antes de
ligar, a tela mostra o preço por minuto quando o motor o declara (`centsPerMinute` agora sai em
`/api/v1/engines`); no Gemini Live, que cobra por token, a tela diz que o custo exato aparece ao
encerrar, em vez de inventar um número.

### 5.7 As rotas do painel

- `GET/POST /api/v1/playground/scenarios` — lista e cria (dono/admin).
- `PATCH/DELETE /api/v1/playground/scenarios/[id]` — edita e apaga (dono/admin).
- `GET /api/v1/playground/sessions` — histórico com agente, cenário, status, custo, avaliação e
  marca de referência.
- `POST /api/v1/playground/sessions` — abre a sessão de teste; `realEffects` só dono/admin.
- `GET/PATCH /api/v1/playground/sessions/[id]` — detalhe e gravação da avaliação (operador pode).
- Todas as rotas de escrita do Playground são `forbid` à sessão de suporte, em
  `fences/support-session-routes.ts`.

### 5.8 A tela

`/playground` (menu, grupo Montar): agente, cenário (ou conversa livre) com persona, roteiro e
critérios visíveis, interruptor de efeitos reais (só habilitado para dono/admin), custo estimado,
aviso de sessão de teste, e o mesmo palco de ligação do `talk` (cronômetro, quem fala, transcrição
ao vivo, mudo, encerrar). Ao encerrar, o formulário de avaliação (checklist de oito itens, nota
1–5, observações, marca de golden). O histórico lista as sessões, abre a transcrição de cada uma e
compara duas lado a lado (duração, custo, nota, checklist e observações).

## 6. Fatias e aceite

- **F1 — sessão de playground (feita):** tabelas, chamada web com cenário no contexto e
  efeitos segurados por padrão, tela mínima (agente → cenário → aviso de custo → ligar →
  transcrição/cronômetro/custo ao vivo → encerrar salva). *Aceites 1, 2 e 4.*
- **F2 — avaliação e histórico (feita):** formulário pós-encerrar, avaliação guardada na sessão,
  lista de histórico e transcrição de sessão encerrada. *Aceite 3.*
- **F3 — comparação e extras (feita):** comparação lado a lado das duas sessões selecionadas,
  "marcar momento" (instantes em segundos, guardados na avaliação), latência por turno na tela
  (a linha do tempo já mostra `turn_latency`), editor de cenários na tela (dono/admin) e
  **detecção automática** em `detectPlayground` (`packages/core/src/playground.ts`): preço na fala
  do agente, `agenda_marcar`/`agenda_remarcar`/`transfer_to_human` nos `tool_result`, próximo passo
  e ferramentas seguradas, que pré-preenche o checklist. O opt-out ainda não é detectado (não há
  evento próprio de lista de não ligar no caminho da chamada).
- **Testes:** `packages/core/src/playground.test.ts` (unidade), `apps/voice/src/playground.db.test.ts`
  (sessão, contexto, efeito segurado e efeito real) e
  `apps/panel/src/app/api/v1/playground/playground.db.test.ts` (rotas, CRUD, limites de papel).

## 7. Fora de escopo (v1)

- Teste automatizado sem humano no motor live (o simulado por texto cobre isso).
- Telefonia/tronco no playground.
- Avaliação automática por LLM (pode ser v2, com o analista existente).
