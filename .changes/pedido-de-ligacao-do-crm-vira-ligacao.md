---
impact: new_capability
section: added
title: O pedido de ligação aceito do DeskcommCRM vira ligação, pela checagem das ligações de saída
---

O pedido aceito agora vira ligação em segundos, do agente da integração para o número do contato, sempre pela mesma checagem de toda ligação de saída: política ligada, horário, lista de não ligar, teto diário, tentativas e teto de gasto. É uma tentativa por pedido. O pedido que não virou ligação em 15 minutos expira sem discar. Recusado pela checagem (fora do horário, por exemplo) ou não atendido, ele abre a pendência "Retornar para" na hora, menos para número na lista de não ligar; nada é empurrado para depois. A linha do tempo da ligação mostra o que a autorizou: a hora do pedido, o campo do consentimento e o valor lido, sem nenhum dado do CRM. O agente recebe uma linha fixa dizendo que retorna um pedido de contato. Quem já instalou não precisa fazer nada: sem a chave e a regra configuradas, nada muda. Crédito: @edgariamaguti.
