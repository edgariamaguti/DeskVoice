# 0024: Playground de ligação: o teste sem efeitos reais não sai da instalação, e nenhum cenário vem semeado

- **Estado:** aceita em 2026-12-17.
- **Data:** 2026-12-17
- **Quem decidiu:** o pedido de decisão foi aberto na issue
  [#772](https://github.com/DeskLabs-OpenSource/DeskVoice/issues/772), para o ajuste do
  [#771](https://github.com/DeskLabs-OpenSource/DeskVoice/pull/771). Os dois itens marcados
  **[dono]** abaixo dizem o que ficou valendo.
- **Desenho:** [`2026-12-16-playground-de-ligacao.md`](../specs/2026-12-16-playground-de-ligacao.md)

## Contexto

O Playground de ligação testa um agente por voz no navegador, com cenário, avaliação e histórico.
A ligação de teste nasce em `calls` como qualquer chamada pelo navegador, e a sessão
(`playground_sessions`) aponta para ela. Com "efeitos reais" desligados, o padrão, as ferramentas
que escrevem fora do sistema não agem durante a conversa: devolvem que foi anotado, e a linha do
tempo marca `withheld`.

Duas perguntas ficaram abertas na revisão do #771:

1. Depois que a ligação de teste termina, a rotina de resumo ainda manda o aviso no WhatsApp ao
   dono e o relatório `call.report` aos webhooks. Com isso, "efeitos reais desligados" valia só
   durante a conversa.
2. O #771 semeava oito cenários de venda (SDR) em toda organização, na primeira abertura da tela.

## Decisão

1. **[dono] O teste sem efeitos reais não sai da instalação (1A).** Na sessão com
   `real_effects = false`, a rotina de resumo não manda o aviso no WhatsApp ao dono nem o relatório
   `call.report` aos webhooks. "Efeitos reais desligados" vale até o fim da ligação, e não só
   durante a conversa. A condição entra na fatia que traz a rotina de resumo para o Playground, com
   teste. Com `real_effects = true`, a ligação de teste se comporta como uma chamada comum.

   Resposta: "Em 17/12/2026 o dono autorizou seguir a recomendação dos pedidos de decisão abertos
   enquanto não pode responder; vale 1A e 2A (issue #772)".

2. **[dono] Nenhum cenário vem semeado (2A).** A biblioteca de cenários de cada organização começa
   vazia, e quem testa cria os cenários pela tela. Não existe coluna de cenário padrão nem função
   de semeadura. Os oito cenários de SDR ficam como exemplo no desenho, seção 5.2.

   Resposta: "Em 17/12/2026 o dono autorizou seguir a recomendação dos pedidos de decisão abertos
   enquanto não pode responder; vale 1A e 2A (issue #772)".

## Alternativas descartadas

| Alternativa | Por que não |
|---|---|
| 1B: deixar o aviso e o relatório saírem, com uma marca de teste | Campo novo no contrato do webhook, e quem recebe precisa filtrar. Quem não filtra trata o teste como ligação de verdade |
| 1C: não fazer | Um teste manda WhatsApp ao dono e dispara webhooks como se fosse uma ligação de verdade |
| 2B: semear um conjunto neutro nos três idiomas | Escrever, traduzir e manter uma semeadura que ninguém pediu |
| 2C: deixar os oito semeados | Regra de um ramo de negócio no núcleo, texto só em português para quem usa inglês ou espanhol, e o cenário apagado voltando |

## Consequências

**Boas:**

- Quem testa com efeitos reais desligados sabe que nada sai da instalação, nem durante nem depois
  da ligação.
- O núcleo não carrega roteiro de venda, e a tela não mostra texto em português para quem usa outro
  idioma.

**Custos:**

- A primeira tela do Playground começa vazia: o primeiro teste pede criar um cenário, ou usar a
  conversa livre.
- Se algum outro caminho depois da ligação sai da instalação além do aviso e do relatório, não foi
  medido na issue. Fica para o parecer do ajuste do #771.
