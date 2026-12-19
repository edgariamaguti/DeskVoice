# 0025: Ligação pedida pelo CRM conta como retorno pedido pela própria pessoa, com condições

- **Estado:** proposta, aguardando o dono. Nada disto vale antes da resposta dele na issue
  [#330](https://github.com/DeskLabs-OpenSource/DeskVoice/issues/330), prevista para depois de
  24/12/2026.
- **Data:** 2026-12-19
- **Quem decide:** o dono do projeto. A recomendação abaixo é a do time na issue #330.
- **Lei afetada:** [doutrina de ligações de saída](../doctrine/ligacoes-de-saida.md), seção "O que não
  entra no projeto".

## Contexto

O DeskcommCRM tem regras de automação. Uma delas, com a ação "Chamar webhook" no evento
`lead.created`, pode pedir ao DeskVoice que o agente ligue para o contato do lead que acabou de
entrar, por exemplo pelo formulário do site. O ramo `feat/ligacao-pedida-pelo-crm` cria a entrada
`POST /api/v1/crm/call-requests/<organização>` para isso.

A doutrina de saída aceita "retorno de contato pedido" e recusa qualquer coisa perto de disparo.
Um sistema de fora pedindo ligação fica no meio: pode ser a pessoa que preencheu o formulário e
marcou "quero que me liguem", ou pode virar uma lista de leads despejada pelo CRM.

## Decisão proposta

O pedido do CRM conta como **retorno pedido pela própria pessoa** quando, e só quando, todas as
condições abaixo valem. Cada uma é imposta pelo código, com teste.

1. **Uma ligação por lead e por pedido, sem lote.** O corpo é o envelope de um evento, com um
   contato e um negócio. Lista em qualquer ponto do envelope é recusada com `400 invalid_body`.
2. **Os mesmos limites de `checkOutboundAllowed`.** A ligação sai por `startOutboundCall`, o único
   caminho de origem: política ligada com finalidade declarada, janela, lista de não ligar, teto
   diário e tentativas por pessoa. A recusa da política volta ao CRM com o código dela e fica
   gravada como chamada `refused`.
3. **A prova da autorização no pedido.** O negócio traz dois campos, escolhidos pelo operador na
   configuração: a resposta afirmativa da pessoa e a versão do texto de autorização que ela aceitou.
   Sem a primeira, `422 no_consent`; sem a segunda, `422 no_consent_version`. Os nomes dos campos, o
   valor e a versão ficam gravados em `crm_call_requests` e aparecem na linha do tempo da ligação
   (evento `crm_call_requested`).
4. **Uma chave de idempotência.** É o cabeçalho `Idempotency-Key`, quando quem chama manda um, ou
   então a entrega do CRM (`X-Webhook-Delivery`), que é assinada e igual em todas as tentativas da
   mesma execução da regra. A ação "Chamar webhook" do DeskcommCRM só manda cabeçalhos fixos, então
   o caminho comum é a entrega. Sem nenhum dos dois, `400 idempotency_key_required`. A mesma chave na
   mesma organização devolve a resposta do primeiro pedido, sem discar de novo. Um índice único no
   banco (organização + chave) segura isso, e a entrega continua com o seu próprio índice único.
5. **Assinatura do segredo da regra**, com carimbo de no máximo 5 minutos, e opção desligada até o
   operador configurar agente, campos e segredo.

## Alternativas descartadas

| Alternativa | Por que não |
|---|---|
| Recusar na triagem, como discador | A pessoa que pede retorno pelo formulário é exatamente o caso que a doutrina diz que cabe. Sem a entrada, quem precisa disso monta um caminho fora da checagem |
| Aceitar o pedido com o campo de autorização só, sem a versão do texto | "Sim" sem o texto aceito não prova o que a pessoa autorizou. Quando o texto do formulário muda, não dá para saber qual valia |
| Aceitar lote, com um item por lead | Abre a porta para importar lista pelo CRM. Lote é volume, e volume é o que a doutrina impede |
| Exigir a `Idempotency-Key` em todo pedido | A ação "Chamar webhook" do DeskcommCRM não tem cabeçalho próprio: todo pedido do CRM voltaria 400. A entrega assinada já é igual em todas as tentativas da mesma execução |

## Consequências

**Boas:**

- Quem preenche o formulário e pede retorno recebe a ligação em minutos, pela mesma checagem de
  toda ligação de saída.
- A operação tem a prova do que a pessoa aceitou, ligada à ligação que saiu.

**Custos:**

- O negócio precisa trazer os dois campos. Sem eles, o pedido é recusado, com código, e o CRM mostra
  a falha na execução da regra.
- Sem `Idempotency-Key`, a chave é a entrega: se a regra rodar de novo para o mesmo lead, a entrega
  nova é um pedido novo. Quem segura a segunda ligação nesse caso é o limite de tentativas por
  pessoa da política de saída.
- A versão do texto é o que o CRM manda. O DeskVoice guarda, não confere se o texto existia.

**O que esta decisão não é:** aconselhamento jurídico. Se a autorização vale como base legal no caso
de quem opera é assunto de quem opera.
