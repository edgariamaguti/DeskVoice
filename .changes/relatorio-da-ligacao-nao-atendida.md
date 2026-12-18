---
impact: new_capability
section: added
title: A ligação feita que ninguém atendeu também avisa o webhook e o CRM
---

Quando o agente liga para alguém e ninguém atende, o relatório da ligação (`call.report`) agora vai para os webhooks que o pediram, com `endReason: "no_answer"`, e a nota no CRM, se estiver ligada, entra na conversa de quem não atendeu com a frase "Ninguém atendeu.". Antes esse fim não avisava nenhum dos dois, e quem pediu a ligação não tinha como mandar um "tentamos te ligar" por outro canal. O relatório continua sem o número: quem pediu a ligação recebeu o `callId` na resposta e liga um ao outro por ele. A religação e a ligação recebida em que quem ligou desistiu antes de atender ficam de fora. Os dois avisos continuam desligados de fábrica. Com o conector do DeskcommCRM (com o endereço do CRM), o DeskVoice também avisa o CRM, pela rota `POST /api/v1/voice/ligacao-feita-nao-atendida`, com o número, o `callId` e a hora do fim. Lá isso dispara o gatilho de automação "Quando uma ligação feita não for atendida". O CRM publica uma vez por `callId`, então a falha que pode passar repete sem disparar duas vezes. Cada desfecho aparece na linha do tempo da ligação. Crédito: @edgariamaguti.
