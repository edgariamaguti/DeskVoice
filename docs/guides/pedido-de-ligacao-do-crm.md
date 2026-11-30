# O pedido de ligação do DeskcommCRM

Quem preenche o formulário de uma empresa e marca a caixa que autoriza o contato espera ser chamado.
Este guia mostra como fazer uma automação do DeskcommCRM pedir ao DeskVoice que o agente ligue para
essa pessoa em segundos, e o que o DeskVoice confere antes de discar. O desenho está no
[registro 0023](../decisions/0023-ligacao-pedida-pela-propria-pessoa.md).

> **O DeskVoice não interpreta a lei.** Ele recusa o pedido sem o consentimento declarado e guarda o
> que leu. Qual texto de consentimento serve, e se ele basta para ligação com voz de IA no país de
> quem recebe, é de quem opera a instalação. Confira com quem conhece o seu caso antes de ligar.

## O que precisa existir antes

1. **As ligações de saída ligadas** na organização, com finalidade e base legal declaradas, e uma
   linha telefônica com número de saída. Veja a [doutrina de ligações de saída](../doctrine/ligacoes-de-saida.md).
2. **Um agente** que vai fazer a ligação, com o número dele na linha.
3. **O painel num endereço https público.** O CRM manda o pedido pela internet. Um painel aberto só por
   túnel, ou sem https, não recebe.
4. **O formulário com o consentimento chegando ao lead no CRM.** No formulário de anúncio da Meta, a
   caixa do aviso personalizado chega ao lead como `custom_disclaimer_<chave da caixa>`, com `true`
   quando a pessoa marcou (DeskcommCRM 1.128.0 em diante). Num formulário do site, use um campo
   personalizado do lead.

## No DeskVoice

Em **Configurações → Integrações → Pedidos de ligação do DeskcommCRM**:

1. **Criar chave.** O segredo aparece uma vez: copie agora. A tela mostra também o endereço da
   automação.
2. Em **Quem liga e com que consentimento**, preencha:
   - **Agente que liga**;
   - **Campo do consentimento no lead**, por exemplo `custom_disclaimer_tcpa`;
   - **Valor que conta como sim**, por exemplo `true`;
   - **Texto que a pessoa aceitou**, colado exatamente como aparece no formulário.
3. **Salvar.** Cada mudança no texto vira uma versão nova, e as anteriores ficam guardadas.

Sem os quatro campos, todo pedido é recusado com `not_configured`.

## No DeskcommCRM

Crie uma automação:

1. **Gatilho:** o lead novo (`lead.created`), de preferência filtrado pela origem do formulário.
2. **Ação:** chamar webhook (`call_webhook`).
   - **Endereço:** o que a tela do DeskVoice mostra.
   - **Segredo:** o que apareceu ao criar a chave.
3. Ative a automação e envie um lead de teste.

O CRM assina cada envio com o segredo (`X-Webhook-Signature`) e manda o mesmo id de entrega nas
retentativas e no Reenviar (`X-Webhook-Delivery`). O DeskVoice usa os dois.

## O que acontece com cada pedido

| Situação | Resposta ao CRM | O que o DeskVoice faz |
|---|---|---|
| Sem assinatura, assinatura errada ou com mais de 5 minutos | 401, com o motivo | Nada |
| Integração desligada | 403 | Nada |
| Sem agente, campo, valor ou texto configurados | 200, `refused`, `not_configured` | Grava o pedido recusado |
| O campo não traz o valor de sim | 200, `refused`, `no_consent` | Grava o pedido recusado, com o valor lido |
| O número não é telefone | 200, `refused`, `invalid_number` | Grava o pedido recusado |
| O mesmo número teve um pedido aceito nas últimas 24 horas | 200, `refused`, `recently_requested` | Grava o pedido recusado |
| O mesmo envio de novo | 200, com o estado do pedido que já existe | Nada novo |
| Tudo certo | 200, `due` | Liga em segundos, pela checagem de saída |

Aceito, o pedido passa pela mesma checagem de toda ligação de saída: política ligada, horário, lista
de não ligar, teto diário, tentativas e teto de gasto. É **uma tentativa por pedido**.

- **Recusado pela checagem** (fora do horário, por exemplo) **ou não atendido:** a pendência
  "Retornar para" é aberta na hora, para alguém da equipe. Nada é empurrado para depois.
- **Número na lista de não ligar:** recusa, sem pendência.
- **O processo de voz não discou em 15 minutos:** o pedido expira, sem discar.

A linha do tempo da ligação mostra o que a autorizou: a hora do pedido, o campo e o valor do
consentimento lidos e a versão do texto aceito. Nenhum dado do CRM vai para a linha do tempo nem
para o agente, que só recebe uma linha dizendo que retorna um pedido de contato.

## O que fica de fora

- **Lote, importação ou lista.** Cada pedido é de um número só, e a doutrina recusa o resto.
- **Esperar a janela abrir.** O pedido fora do horário vira pendência, como a religação.
- **Provar o formulário.** O DeskVoice confia no campo que o CRM manda. Apontar o campo errado, ou colar
  um texto que a pessoa não viu, passa pela checagem: a responsabilidade é de quem configura.
