---
impact: new_capability
section: added
title: O CRM pode pedir que o agente ligue para o lead novo, com autorização e pela política de saída
---

Em Configurações → WhatsApp → Avançado, na parte do DeskcommCRM, a opção "Ligar para o lead novo, a pedido do CRM" dá o endereço para a ação "Chamar webhook" de uma regra do CRM, com o agente que liga, o campo do negócio que traz a autorização e o segredo da regra. A ligação passa pela política de saída inteira, só sai com a assinatura do segredo e uma resposta afirmativa no campo de autorização (sem ela, volta `no_consent`), e cada entrega do CRM gera no máximo uma ligação. Nada muda para quem não configurar a opção. Crédito: @edgariamaguti.
