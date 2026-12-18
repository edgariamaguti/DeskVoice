-- De onde vem a ligação (issue #801). A empresa que publica um número diferente em cada lugar (o
-- perfil no Google, o site, um anúncio) dá um nome a cada número, e a ligação recebida guarda o nome
-- que o número tinha quando chegou: renomear o número depois não reescreve o histórico.
--
-- Opcional nos dois lados. Sem nome, nada muda: a ligação fica com `source_label` nulo, e a tela e a
-- nota do CRM seguem como antes. Só a ligação recebida pelo telefone preenche; a de saída, a do
-- navegador e a do WhatsApp ficam nulas. Nada é preenchido para trás.
alter table phone_numbers add column source_label text check (source_label is null or char_length(source_label) between 1 and 60);
alter table calls add column source_label text check (source_label is null or char_length(source_label) between 1 and 60);
