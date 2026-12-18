---
impact: new_capability
section: added
title: O CRM pode pedir que o agente ligue para o lead novo, com autorização e pela política de saída
---

Em Configurações → WhatsApp → Avançado, na parte do DeskcommCRM, a opção "Ligar para o lead novo, a pedido do CRM" mostra um endereço para a ação "Chamar webhook" de uma regra de automação do CRM. Com ela gravada (o agente que liga, o campo do negócio que traz a autorização e o segredo da regra), o CRM pede a ligação quando, por exemplo, um negócio novo entra pelo formulário.

A ligação sai pelo mesmo caminho de toda ligação de saída: sem a política de saída ligada nada é discado, e a janela de horário, a lista de não ligar, o teto diário e as tentativas por pessoa continuam valendo. O pedido só é aceito com a assinatura do segredo, com carimbo de até 5 minutos, e com uma resposta afirmativa no campo de autorização; sem ela, volta `no_consent`. Cada entrega do CRM gera no máximo uma ligação, mesmo quando o CRM repete o pedido. Nada muda para quem não configurar a opção. Crédito: @edgariamaguti.
