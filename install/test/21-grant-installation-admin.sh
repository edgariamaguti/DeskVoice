#!/usr/bin/env bash
# grant-installation-admin.sh: chama o comando no serviço migrate, barra o e-mail ruim antes do
# Docker e só dá a marca com a organização de onde a conta veio confirmada (`--org`).
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"
fake_install
source "$KIT/_common.sh"; set +e; trap - ERR

calls() { cat "$FAKE_DIR/calls.log"; }
grant_calls() { grep -c "run grant-installation-admin" "$FAKE_DIR/calls.log"; }

# Com --org: uma chamada só, com o e-mail e a organização.
: > "$FAKE_DIR/calls.log"; rm -f "$FAKE_DIR/grant_exits"
out="$(bash "$KIT/grant-installation-admin.sh" dono@empresa.com.br --org "Clínica Aurora" 2>&1)"
equal "marca dada sai com zero" 0 "$?"
contains "diz que a conta passou a administrar" "$out" "passou a administrar a instalação"
contains "chama o comando no serviço migrate" "$(calls)" "run --rm -T migrate pnpm --silent --filter @deskvoice/routines run grant-installation-admin"
contains "passa o e-mail e a organização" "$(calls)" "--email dono@empresa.com.br --org Clínica Aurora"
equal "com --org, uma chamada só" 1 "$(grant_calls)"

# O --org pode vir antes do e-mail.
: > "$FAKE_DIR/calls.log"
out="$(bash "$KIT/grant-installation-admin.sh" --org "Clínica Aurora" dono@empresa.com.br 2>&1)"
equal "--org antes do e-mail também vale" 0 "$?"
contains "--org antes do e-mail: passa os dois" "$(calls)" "--email dono@empresa.com.br --org Clínica Aurora"

# A organização não confere: o comando sai com 4, e o script diz que nada mudou.
: > "$FAKE_DIR/calls.log"; echo 4 > "$FAKE_DIR/grant_exits"
out="$(bash "$KIT/grant-installation-admin.sh" dono@empresa.com.br --org "Outra" 2>&1)"
equal "organização que não confere sai com erro" 1 "$?"
contains "organização que não confere: nada foi alterado" "$out" "A organização não confere com a de onde a conta veio"
lacks "organização que não confere: não diz que deu a marca" "$out" "passou a administrar"

# Sem --org e sem terminal: mostra o cartão (a saída do comando), para e diz como passar o --org.
: > "$FAKE_DIR/calls.log"; echo 5 > "$FAKE_DIR/grant_exits"
printf 'Conta dono@empresa.com.br\n  Veio da organização Clínica Aurora\n' > "$FAKE_DIR/grant_output"
out="$(bash "$KIT/grant-installation-admin.sh" dono@empresa.com.br 2>&1)"
equal "sem --org e sem terminal sai com erro" 1 "$?"
contains "sem --org: mostra o cartão da conta" "$out" "Veio da organização Clínica Aurora"
contains "sem --org: diz como passar a organização" "$out" "--org \"Nome da organização\""
lacks "sem --org: não diz que deu a marca" "$out" "passou a administrar"
equal "sem --org: só a chamada do cartão" 1 "$(grant_calls)"
lacks "sem --org: a chamada do cartão não leva --org" "$(calls)" "--org"
contains "sem --org: pede a organização em que a pessoa trabalha" "$out" "o nome da organização em que essa pessoa trabalha (a que você espera)"
lacks "sem --org: não pede a organização de onde a conta veio" "$out" "de onde a conta veio"

# Sem --org e com terminal: a pergunta é pela organização que você espera, não pelo nome do cartão.
if command -v script >/dev/null 2>&1; then
  : > "$FAKE_DIR/calls.log"; printf '5\n0\n' > "$FAKE_DIR/grant_exits"
  printf 'Clínica Aurora\n' | script -qec "bash $KIT/grant-installation-admin.sh dono@empresa.com.br" /dev/null > "$SANDBOX/tty_out" 2>&1
  out="$(tr -d '\r' < "$SANDBOX/tty_out")"
  contains "com terminal: pergunta a organização em que a pessoa trabalha" "$out" "Digite o nome da organização em que essa pessoa trabalha (a que você espera):"
  lacks "com terminal: não pergunta de onde a conta veio" "$out" "de onde esta conta veio"
  contains "com terminal: passa o nome digitado" "$(calls)" "--email dono@empresa.com.br --org Clínica Aurora"
  equal "com terminal: o cartão e a marca" 2 "$(grant_calls)"
else
  flunk "com terminal: falta o comando script (util-linux) para dar um terminal ao teste"
fi
rm -f "$FAKE_DIR/grant_output"

# Sem --org, a conta já administrava: o comando sai com 3 e o script não pergunta nada.
: > "$FAKE_DIR/calls.log"; echo 3 > "$FAKE_DIR/grant_exits"
out="$(bash "$KIT/grant-installation-admin.sh" dono@empresa.com.br 2>&1)"
equal "conta que já administrava sai com zero" 0 "$?"
contains "conta que já administrava: nada foi alterado" "$out" "já administrava a instalação"

# Conta sem nenhuma organização: o comando sai com 6.
: > "$FAKE_DIR/calls.log"; echo 6 > "$FAKE_DIR/grant_exits"
out="$(bash "$KIT/grant-installation-admin.sh" dono@empresa.com.br --org "Clínica Aurora" 2>&1)"
equal "conta sem organização sai com erro" 1 "$?"
contains "conta sem organização: diz o motivo" "$out" "não participa de nenhuma organização"

# Código que o script não conhece (pnpm sem o comando numa imagem antiga, por exemplo): o --silent
# cala o pnpm, então o código aparece na mensagem.
: > "$FAKE_DIR/calls.log"; echo 9 > "$FAKE_DIR/grant_exits"
out="$(bash "$KIT/grant-installation-admin.sh" dono@empresa.com.br --org "Clínica Aurora" 2>&1)"
equal "código desconhecido sai com erro" 1 "$?"
contains "código desconhecido: diz qual foi" "$out" "Não consegui dar a marca à conta (código 9)."

# A origem da conta não pode ser confirmada: o comando sai com 7, e o script mostra o cartão e para,
# sem perguntar o nome da organização. Sem terminal e com terminal (`script` dá um terminal ao script,
# e a entrada já traz um nome: se o `read` rodasse, haveria uma segunda chamada).
lost_card() { printf 'Conta dono@empresa.com.br\n  A organização em que esta conta foi criada não existe mais, ou a conta saiu dela\n' > "$FAKE_DIR/grant_output"; }
: > "$FAKE_DIR/calls.log"; echo 7 > "$FAKE_DIR/grant_exits"; lost_card
out="$(bash "$KIT/grant-installation-admin.sh" dono@empresa.com.br 2>&1)"
equal "origem desconhecida, sem terminal, sai com erro" 1 "$?"
contains "origem desconhecida: mostra o cartão" "$out" "não existe mais, ou a conta saiu dela"
contains "origem desconhecida: diz que a marca não pode ser dada" "$out" "A marca não pode ser dada a esta conta"
lacks "origem desconhecida, sem terminal: não pede o --org" "$out" "--org \"Nome da organização\""
equal "origem desconhecida, sem terminal: só a chamada do cartão" 1 "$(grant_calls)"

if command -v script >/dev/null 2>&1; then
  : > "$FAKE_DIR/calls.log"; printf '7\n0\n' > "$FAKE_DIR/grant_exits"; lost_card
  printf 'Clínica Aurora\n' | script -qec "bash $KIT/grant-installation-admin.sh dono@empresa.com.br" /dev/null > "$SANDBOX/tty_out" 2>&1
  out="$(tr -d '\r' < "$SANDBOX/tty_out")"
  contains "origem desconhecida, com terminal: mostra o cartão" "$out" "não existe mais, ou a conta saiu dela"
  lacks "origem desconhecida, com terminal: não pergunta o nome" "$out" "Digite o nome da organização"
  lacks "origem desconhecida, com terminal: não diz que deu a marca" "$out" "passou a administrar"
  equal "origem desconhecida, com terminal: só a chamada do cartão" 1 "$(grant_calls)"
else
  flunk "origem desconhecida, com terminal: falta o comando script (util-linux) para dar um terminal ao teste"
fi

# Com --org e a origem desconhecida, o comando também sai com 7.
: > "$FAKE_DIR/calls.log"; echo 7 > "$FAKE_DIR/grant_exits"; lost_card
out="$(bash "$KIT/grant-installation-admin.sh" dono@empresa.com.br --org "Clínica Aurora" 2>&1)"
equal "origem desconhecida com --org sai com erro" 1 "$?"
contains "origem desconhecida com --org: diz que a marca não pode ser dada" "$out" "A marca não pode ser dada a esta conta"
rm -f "$FAKE_DIR/grant_output" "$FAKE_DIR/grant_exits"

# --org vazio não chama o comando.
: > "$FAKE_DIR/calls.log"; rm -f "$FAKE_DIR/grant_exits"
out="$(bash "$KIT/grant-installation-admin.sh" dono@empresa.com.br --org "  " 2>&1)"
equal "--org vazio sai com erro" 1 "$?"
lacks "--org vazio: não chama o comando" "$(calls)" "grant-installation-admin"

: > "$FAKE_DIR/calls.log"
out="$(bash "$KIT/grant-installation-admin.sh" isto-nao-e-email 2>&1)"
equal "e-mail inválido sai com erro" 1 "$?"
lacks "e-mail inválido: não chama o comando" "$(calls)" "grant-installation-admin"

out="$(bash "$KIT/grant-installation-admin.sh" 2>&1)"
equal "sem e-mail e sem terminal sai com erro" 1 "$?"
contains "sem e-mail: diz como passar" "$out" "Passe o e-mail como argumento"

out="$(bash "$KIT/grant-installation-admin.sh" --help 2>&1)"
equal "--help sai com zero" 0 "$?"
contains "--help conta a confirmação da organização" "$out" "--org"

finish
