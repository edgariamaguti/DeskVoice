#!/usr/bin/env bash
# Dá a uma conta a marca de quem administra a instalação: atualizar e, quando houver mais de uma
# organização, cuidar de todas. É a saída de emergência para quando ninguém mais administra.
#
#   bash install/grant-installation-admin.sh                 pergunta o e-mail
#   bash install/grant-installation-admin.sh voce@empresa.com.br
#   bash install/grant-installation-admin.sh voce@empresa.com.br --org "Nome da organização"
#
# Antes de dar a marca, mostra a conta: quando foi criada, de qual organização veio e de quais
# participa. A marca só sai depois de você confirmar o nome da organização de onde a conta veio:
# pelo --org, ou digitando quando o script pergunta. Sem terminal, passe o --org.
#
# Só funciona de dentro da VPS: quem tem acesso ao servidor já é dono da instalação.
source "$(dirname "${BASH_SOURCE[0]}")/_common.sh"

usage_org='bash install/grant-installation-admin.sh voce@empresa.com.br --org "Nome da organização"'
email=""
org=""
has_org=0
while [ $# -gt 0 ]; do
  case "$1" in
    -h|--help) sed -n '2,13p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'; exit 0 ;;
    --org)
      [ $# -ge 2 ] || die "Faltou o nome da organização depois de --org." "Use: $usage_org"
      org="$2"; has_org=1; shift 2 ;;
    --org=*) org="${1#--org=}"; has_org=1; shift ;;
    *) [ -z "$email" ] || die "Argumento a mais: $1." "Use: $usage_org"
       email="$1"; shift ;;
  esac
done
require_install

if [ -z "$email" ]; then
  [ -t 0 ] || die "Faltou o e-mail." "Passe o e-mail como argumento: bash install/grant-installation-admin.sh voce@empresa.com.br"
  read -r -p "  E-mail da conta que vai administrar a instalação: " email || die "Não consegui ler a resposta." "Passe o e-mail como argumento: bash install/grant-installation-admin.sh voce@empresa.com.br"
fi
reason="$(valid_email "$email")" || die "O e-mail não vale: $reason." "Confira e rode de novo. Nada foi alterado."

# Roda no serviço `migrate`, o mesmo de `reset-password.sh`: é o que tem a conexão certa.
run_grant() {
  status=0
  # --silent: os códigos 3, 4 e 5 são respostas esperadas, e sem ele o pnpm imprime um banner de
  # erro (com o e-mail escapado) antes da mensagem do comando. A saída do comando e o código ficam.
  dc run --rm -T migrate pnpm --silent --filter @deskvoice/routines run grant-installation-admin -- --email "$email" "$@" </dev/null || status=$?
}

if [ "$has_org" = 0 ]; then
  # Primeiro só o cartão da conta: o comando sai com 5 quando falta confirmar a organização. Com 7
  # (a origem não pode ser confirmada), não pergunta nada: nenhum nome conferiria.
  run_grant
  if [ "$status" = 5 ]; then
    [ -t 0 ] || die "Falta confirmar a organização em que essa pessoa trabalha. Nada foi alterado." "Confira a conta acima e rode de novo com o --org e o nome da organização em que essa pessoa trabalha (a que você espera): bash install/grant-installation-admin.sh $email --org \"Nome da organização\""
    read -r -p "  Digite o nome da organização em que essa pessoa trabalha (a que você espera): " org || die "Não consegui ler a resposta." "Use: $usage_org"
    has_org=1
  fi
fi
if [ "$has_org" = 1 ]; then
  [ -n "${org//[[:space:]]/}" ] || die "O nome da organização ficou vazio. Nada foi alterado." "Use: $usage_org"
  run_grant --org "$org"
fi

case "$status" in
  0) ok "A conta $email passou a administrar a instalação. Fica gravado na auditoria da instalação." ;;
  3) ok "A conta $email já administrava a instalação. Nada foi alterado." ;;
  2) die "Não existe conta com o e-mail $email nesta instalação." "Confira o e-mail. Nada foi alterado." ;;
  4) die "A organização não confere com a de onde a conta veio (veja acima). Nada foi alterado." "Confira a conta antes de dar a marca. Se é ela mesma, rode de novo com o nome da organização de onde ela veio." ;;
  7) die "A organização em que a conta $email foi criada não existe mais, ou a conta saiu dela (veja acima). A marca não pode ser dada a esta conta. Nada foi alterado." "Confira a conta acima. A origem dela não pode ser confirmada por nenhum nome." ;;
  6) die "A conta $email não participa de nenhuma organização. Nada foi alterado." "Quem administra a instalação precisa entrar numa organização antes: convide a pessoa por ela." ;;
  *) die "Não consegui dar a marca à conta (código $status)." "Confira se o banco está no ar com bash install/healthcheck.sh e rode de novo." ;;
esac
