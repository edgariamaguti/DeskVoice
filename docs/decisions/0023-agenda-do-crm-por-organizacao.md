# 0023: A agenda do CRM chega à ligação pela organização

- **Estado:** aceita em 2026-12-17. O dono autorizou, em 17/12/2026, seguir a recomendação dos pedidos de
  decisão abertos enquanto não pode responder, e o pedido do #767 recomendava mesclar. Entrou no
  [#767](https://github.com/DeskLabs-OpenSource/DeskVoice/pull/767) (`4332bca`).
- **Data:** 2026-12-14
- **Quem decidiu:** proposta na issue
  [#330](https://github.com/DeskLabs-OpenSource/DeskVoice/issues/330), fatia 1b, seguindo a regra 1
  da resposta de desenho de 24/11/2026.
- **Atualiza:** [`0022`](0022-conector-com-o-deskcomm-pelo-mcp.md)

## Contexto

A 0022 fixou que o cliente da agenda é da organização, e não do processo (decisão 6). As fatias 1a e
2a entregaram o cliente (`createDeskcommAgendaClient`) e a tela do conector (#601), que grava o
endereço do CRM (`crmUrl`), o token e o canal no conector `deskcomm` de cada organização.

Faltava a ligação usar isso. Hoje `loadTools()` roda uma vez por processo, as ferramentas de agenda
nascem com `available: deps.agenda !== undefined` e, sem cliente no processo, ficam escondidas na
sessão e na tela. Um cliente global em `ToolDeps.agenda` serviria a mesma agenda para todas as
organizações, o que a 0022 proíbe.

## Decisão

1. **Quem liga a agenda é o conector `deskcomm` com `crmUrl`.** Não há chave, tela nem credencial
   novas: o endereço e o token são os que a tela do conector já grava, cifrados como hoje. Sem
   `crmUrl`, ou com outro conector, a organização não tem agenda, e nada muda para ela.
2. **A sessão resolve o cliente pelo `OrgQuery` da ligação**, uma vez por ligação, e o entrega à
   ferramenta por `ToolContext.agenda`. A ferramenta usa `ctx.agenda ?? deps.agenda`: o segundo fica
   para o teste. Um cliente por ligação, e não um cache por organização, porque o cliente guarda se a
   última consulta da ligação veio provisória, e a marcação que vem dela é dita como "a equipe confirma".
3. **A disponibilidade da agenda é decidida por organização.** As ferramentas de agenda declaram
   `needsAgenda: true`. A sessão as oferece ao motor quando a organização tem agenda, mesmo com
   `available: false` no processo; a tela (`GET /api/v1/tools`) as lista para marcar nas mesmas
   condições. Nenhuma outra ferramenta com `available: false` é liberada por isso.
4. **Configuração que não abre não derruba a ligação.** Conector malformado ou token que não decifra:
   a ligação segue sem as ferramentas de agenda, como a organização que não a ligou, e o erro vai ao
   log. Quem ligou não ouve nada diferente de uma ligação sem agenda.

## Alternativas descartadas

| Alternativa | Por que não |
|---|---|
| Um cliente global em `ToolDeps.agenda`, lido no início do processo | Serve a agenda de uma organização na ligação de outra. A 0022 proíbe |
| Uma configuração própria da agenda, separada do conector | Duplica o endereço e o token que o conector já guarda, com duas telas para a mesma credencial |
| Guardar o cliente por organização entre ligações | A memória de "consulta provisória" passaria de uma ligação para outra, e a troca do token na tela só valeria depois de reiniciar |
| Derrubar a ligação quando a configuração não abre | A ligação é o produto de quem liga; a agenda é uma ferramenta dela |

## Consequências

**Boas:**

- A organização que configurou o CRM marca, consulta e remarca na agenda durante a ligação, e a tela
  mostra as três ferramentas só para ela.
- O isolamento é o mesmo das outras leituras da ligação: o cliente nasce do `q` da organização.

**Custos:**

- **Uma leitura do conector por ligação**, na primeira escolha de ferramentas. É a mesma leitura que o
  envio de mensagem já faz.
- **Uma ferramenta marcada pode sumir depois.** Se a organização tirar o `crmUrl`, as de agenda
  marcadas no agente deixam de ir ao motor, como acontece hoje com uma ferramenta MCP desmarcada.
- **Com o token que não abre, a ligação segue sem a agenda.** A tela lista as ferramentas de agenda pelo `crmUrl`,
  sem decifrar o token. Num conector com `crmUrl` e um token que não se decifra, a tela oferece as
  três para marcar, e a ligação segue sem elas, com uma linha de erro no log de cada ligação. A tela
  Saúde do sistema mostra isso na linha "Agenda do DeskcommCRM", que aparece só para a organização com
  o endereço do CRM gravado e avisa quando o token não abre com a chave da instalação.
