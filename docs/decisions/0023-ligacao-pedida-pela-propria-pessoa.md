# 0023: A ligação que a própria pessoa pede, por uma chave de integração

- **Estado:** proposta; passa a valer quando o dono aceitar na issue
  [#330](https://github.com/DeskLabs-OpenSource/DeskVoice/issues/330) e o PR que a traz entrar na
  `main`
- **Data:** 2026-11-30
- **Quem decide:** dono do projeto. Toca a doutrina de ligações de saída e cria o primeiro token de
  integração
- **Atualiza:** [`0004`](0004-ligacoes-de-saida-desligadas.md) e
  [`0009`](0009-autenticacao.md) (a linha "Token de API de entrada")

## Contexto

Em 23/11/2026 o dono recusou, por enquanto, que um sistema de fora peça uma ligação: o retorno que
a pessoa pede continuava manual. A pergunta voltaria quando a fatia 3 da
[#364](https://github.com/DeskLabs-OpenSource/DeskVoice/issues/364) estivesse na `main`, e
faltavam duas coisas: o desenho do token de integração e a prova de que foi a pessoa que pediu.

A fatia 3 entrou com o #465: `call_backs`, a rotina que acorda na hora marcada e a discagem por
`startOutboundCall` (`packages/core/src/call-backs.ts`, `apps/voice/src/call-backs.ts`).
`startOutboundCall` (`apps/voice/src/outbound.ts`) chama `checkOutboundAllowed` na mesma transação
que cria a linha em `calls`, e é o único caminho que origina chamada.

O caso de uso: uma empresa recebe pedidos de orçamento por um formulário (o de um anúncio, por
exemplo). A pessoa preenche, marca a caixa que autoriza o contato e espera ser chamada. Hoje alguém
da equipe precisa ver o pedido e disparar a ligação pela tela. Quanto mais demora, menos gente
atende.

O que o DeskcommCRM já sabe mandar decide o formato da chave. A ação `call_webhook` das automações
(`lib/automation/actions/call-webhook.ts`, no DeskcommCRM) envia um envelope fixo
`{event, occurred_at, happened_at, delivery_id, data}`, com `data.contact.phone_number` e
`data.lead.custom_fields`. Os cabeçalhos são fixos: ela **não** deixa configurar um
`Authorization`. O que ela oferece é assinatura com segredo: `X-Webhook-Signature: t=<ts>,v1=<hex>`,
um HMAC-SHA256 de `"<ts>.<delivery>.<corpo>"`, mais `X-Webhook-Delivery` (o mesmo id nas
retentativas e no Reenviar) e `X-Webhook-Timestamp`. Desde a v1.128.0 do DeskcommCRM, as caixas
de consentimento de um formulário de anúncio da Meta chegam ao lead como
`custom_disclaimer_<chave>` = `true` ou `false`, em `custom_fields`.

## Decisão

### 1. A doutrina ganha uma frase

Ao lado da religação, em [ligações de saída](../doctrine/ligacoes-de-saida.md):

> O retorno pedido pela própria pessoa, por um formulário que registra o consentimento, também
> cabe, pelo mesmo caminho e com os limites desta seção.

Continua valendo tudo o que a doutrina recusa: o pedido é sempre de um número, nunca de uma lista.
Não há lote, importação nem discagem em sequência.

### 2. A chave de integração: uma por organização, que só pede ligação

- **O segredo HMAC é a chave.** Quem configura cria a chave na tela, cola no CRM como segredo da
  automação, e ela aparece uma vez só. Trocar invalida a anterior na hora. Desligar a integração
  recusa todo pedido.
- **Guardada cifrada**, como a senha de linha e a chave de IA (`packages/core/src/secrets.ts`),
  porque conferir HMAC exige o segredo e não só o resumo. Nunca volta pela API.
- **Escopo único:** a chave só cria um pedido de ligação. Não lê, não lista e não alcança outra
  rota.
- **Falha fechado:** sem assinatura, assinatura errada, carimbo fora de 5 minutos ou `delivery_id`
  já visto → recusa, sem criar nada. O CRM manda sem assinatura quando não consegue decifrar o
  segredo dele, e esse caso também é recusado.
- **Rota própria**, fora do `handle` de sessão:
  `POST /api/v1/integrations/deskcomm/call-requests/<id-da-integração>`. O id no caminho só diz
  qual chave conferir; sozinho, não autoriza nada.
- **Auditoria:** criar, trocar e desligar a chave entram na Auditoria. Cada pedido, aceito ou
  recusado, entra na linha do tempo com o motivo.

É o token de API de entrada que a [`0009`](0009-autenticacao.md) deixou para "a primeira integração
que precisar dele (o conector com o DeskcommCRM)".

### 3. A prova do pedido: o que o DeskVoice prova, e o que não

O DeskVoice não vê o formulário. Ele não prova que a pessoa marcou a caixa. O que ele faz é
**recusar pedido sem consentimento declarado e guardar quem declarou, quando e com que texto**, e
a tela diz isso com essas palavras.

- Quem configura informa **o campo do lead que guarda o consentimento** e **o valor que conta como
  sim**. Sem os dois, a integração não liga.
- Quem configura cola **o texto que a pessoa aceitou**, como aparece no formulário. Cada mudança
  no texto vira uma versão nova.
- Pedido sem o campo, ou com outro valor → recusa com código próprio (`no_consent`), sem ligação.
- Todo pedido aceito grava na linha do tempo da ligação: a integração, o `delivery_id`, o id do
  lead e do contato no CRM, o campo e o valor lidos, a versão do texto aceito e a hora do pedido.
- Nada do CRM chega ao modelo, pela regra da [`0022`](0022-conector-com-o-deskcomm-pelo-mcp.md): o
  agente sabe só que está retornando um pedido de contato.

### 4. O caminho do pedido até a ligação

1. A rota confere a chave, lê o envelope pelo Zod e confere o consentimento.
2. Grava o pedido em `call_requests`, com `unique (organization_id, delivery_id)`, e enfileira a
   mesma tarefa de hora marcada da religação, para agora.
3. O processo de voz reivindica o pedido como faz com `call_backs` e chama `startOutboundCall`,
   que confere a política na hora de discar.
4. O resultado vai para a linha do tempo. Recusado, expirado ou não atendido vira a pendência
   "Retornar para <número>", como na religação, menos para número na lista de não ligar.

**Limites deste caminho**, além dos cinco da doutrina:

- um pedido aceito por número a cada 24 horas;
- uma tentativa por pedido;
- prazo de 15 minutos para discar. Pedido que não virou ligação nesse prazo expira e vira
  pendência. Fora da janela de horário, ele não é empurrado para a manhã seguinte: vira pendência
  na hora, como na religação.

## Alternativas descartadas

| Alternativa | Por que não |
|---|---|
| Token Bearer no cabeçalho `Authorization` | O `call_webhook` do CRM não deixa configurar esse cabeçalho. Exigiria mudar o CRM para uma integração que o CRM já consegue fazer assinada |
| Generalizar `call_backs` em vez de uma tabela nova | `call_backs.origin_call_id` aponta para a ligação que caiu. O pedido não tem ligação de origem, e deixar a coluna opcional enfraquece a regra da religação. A tabela nova reaproveita a reivindicação e o fechamento |
| Aceitar o pedido sem conferir consentimento, deixando a lei com o operador | A doutrina parte do lado de quem recebe. Sem a recusa no código, a integração vira um disparador com um passo a mais |
| Empurrar para a próxima janela o pedido que chega fora do horário | Uma fila que dispara de manhã é um lote. A religação já recusa isso pelo mesmo motivo |
| Deixar o DeskVoice ler o formulário direto | Cada fonte de formulário teria um conector. O CRM já junta as fontes, e o consentimento chega nele |

## Consequências

**Boas:**

- O retorno que a pessoa pediu sai em segundos, sem ninguém na tela, e sempre pela checagem.
- "Por que esta pessoa recebeu esta ligação?" tem resposta na linha do tempo: o pedido, o campo, o
  valor e o texto aceito.
- A ligação passa a dizer de onde nasceu. Para estas ligações, isso cobre a lacuna da revisão de
  26/11/2026 (quem fez a ligação de saída não ficava gravado).

**Custos:**

- O primeiro segredo de integração guardado para conferir HMAC: mais uma chave cifrada para
  trocar e auditar.
- O DeskVoice confia no que o CRM declara. Um operador que aponta o campo errado, ou cola um texto
  que a pessoa não leu, passa pela checagem. A tela diz isso, e a responsabilidade fica com quem
  opera.
- `max_attempts_per_contact` conta todas as ligações de saída para o número, sem prazo
  (`apps/voice/src/outbound-policy.ts`). Quem pede orçamento mais de uma vez chega no limite. Fica
  como está até o dono decidir.

**O que esta decisão não é:** aconselhamento jurídico. Qual texto de consentimento serve, e se ele
basta para voz artificial no país de quem recebe, é de quem opera.

**Quando rever:** depois da primeira operação real com operadora (tempo entre o pedido e a ligação,
quantos pedidos expiram, quantos são recusados por consentimento), ou se outra fonte além do
DeskcommCRM pedir para usar a mesma chave.

## Fatias

1. Este registro e a frase da doutrina (só docs).
2. A chave de integração: tabela, cifra, criação e troca na tela, conferência da assinatura,
   Auditoria. A rota responde que a integração ainda não liga.
3. O pedido de ligação: `call_requests`, a rota, o consentimento, a fila e a discagem por
   `startOutboundCall`, com os limites acima.
4. A tela e a receita: campo e valor do consentimento, texto aceito com versão, agente escolhido,
   e o guia [O pedido de ligação do DeskcommCRM](../guides/pedido-de-ligacao-do-crm.md).
