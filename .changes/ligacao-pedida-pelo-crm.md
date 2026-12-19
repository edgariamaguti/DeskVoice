---
impact: new_capability
section: added
title: O CRM pode pedir que o agente ligue para o lead novo, com autorização e pela política de saída
---

Em Configurações → WhatsApp → Avançado, na parte do DeskcommCRM, a opção "Ligar para o lead novo, a pedido do CRM" dá o endereço para a ação "Chamar webhook" de uma regra do CRM, com o agente que liga, o campo do negócio que traz a autorização, o campo que traz a versão do texto aceito e o segredo da regra. A ligação passa pela política de saída inteira e só sai com a assinatura do segredo, uma resposta afirmativa no campo de autorização (sem ela, volta `no_consent`) e a versão do texto aceito (sem ela, volta `no_consent_version`). Os dois valores ficam gravados como prova e aparecem na linha do tempo da ligação. Cada pedido traz um lead só. A mesma entrega do CRM, ou a mesma chave no cabeçalho `Idempotency-Key` quando quem chama manda uma, gera no máximo uma ligação, e a repetição recebe a resposta da primeira. Nada muda para quem não configurar a opção. Crédito: @edgariamaguti.
