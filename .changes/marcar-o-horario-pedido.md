---
impact: new_capability
section: added
title: O agente confere e marca numa ida só o dia e a hora que a pessoa disse
---

Nova ferramenta de agenda, `agenda_marcar_pedido`, pela `crm_find_and_book_appointment` do DeskcommCRM. Quando a pessoa já diz o dia e a hora ("quinta às duas da tarde"), o agente lê de volta o que entendeu e, depois do sim, confere e marca numa chamada só, em vez de consultar a lista, ler as opções e marcar em outra volta. Ao telefone isso tira uma espera da conversa. O dia vai como dia civil e a hora como hora local, sem o modelo converter fuso. Se o horário estiver ocupado, nada é gravado e voltam os horários livres do mesmo dia para oferecer. Dia que já passou tem fala própria. O teto por ligação é o mesmo da `agenda_marcar`, contado à parte. Crédito: @edgariamaguti.
