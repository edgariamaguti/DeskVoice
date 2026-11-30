---
impact: new_capability
section: added
title: O pedido de ligação do DeskcommCRM é gravado, aceito ou recusado com o motivo, ainda sem ligar
---

Com a chave criada em Configurações → Integrações, a integração passa a guardar o agente que liga, o campo do lead que traz o consentimento e o valor que conta como sim. Cada pedido assinado que chega é gravado: aceito, quando o consentimento é o sim configurado e o número não teve outro pedido aceito nas últimas 24 horas; recusado, com o motivo (integração sem agente ou sem regra, sem consentimento, número inválido ou pedido recente), quando não. O mesmo envio repetido pelo CRM devolve o pedido que já existe. O apagamento a pedido do titular tira o número e os ids do CRM do pedido. **Nesta versão o pedido aceito ainda não vira ligação.** Quem já instalou não precisa fazer nada. Crédito: @edgariamaguti.
