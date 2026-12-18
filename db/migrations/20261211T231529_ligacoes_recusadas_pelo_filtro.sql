-- De onde vieram as ligações que o filtro de entrada de cada linha por registro recusou, com a mesma
-- forma e os mesmos tetos de `inbound_seen`: endereço canônico → a última recusa dele (`at`, ISO
-- 8601) e quantas ligações foram recusadas (`calls`; as retransmissões do mesmo INVITE contam uma).
-- Quem grava é só o processo de voz, a partir do evento de segurança que o Asterisk publica na AMI
-- interna; ficam os endereços dos últimos 30 dias, no máximo 32. O painel só zera a coluna, junto
-- com `inbound_seen`, quando muda o `host` ou o modo da linha. Nada é preenchido para trás, e nada
-- muda no que a central aceita.
alter table trunks add column inbound_refused jsonb not null default '{}'::jsonb;
