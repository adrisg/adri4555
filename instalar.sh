#!/usr/bin/env bash
# Instala o actualiza Recetario con Docker. Uso: bash instalar.sh
set -euo pipefail
cd "$(dirname "$0")"

if ! docker compose version >/dev/null 2>&1; then
  echo "Falta Docker con Compose. Instálalo siguiendo https://docs.docker.com/engine/install/" >&2
  exit 1
fi
if ! docker info >/dev/null 2>&1; then
  echo "Docker no responde. Comprueba que está en marcha y que tienes permiso (prueba con sudo)." >&2
  exit 1
fi

if [ ! -e .env ]; then
  key=
  if [ -t 0 ]; then
    echo "Clave de IA de https://platform.claude.com (no se verá al pegarla)."
    read -rsp "Pégala y pulsa Intro, o pulsa Intro para dejarlo para luego: " key
    echo
  fi
  (umask 077; cat > .env <<EOF
# Clave de https://platform.claude.com
ANTHROPIC_API_KEY=$key
# Puerto de este servidor al que apuntará nginx
PORT=3000
EOF
  )
fi

# Los códigos fijos de versiones anteriores ya no se usan.
sed -i -E '/^(INVITE_CODE|ADMIN_CODE)=/d; /^# Código (que pide la app|para crear cuentas de administrador)/d' .env

mkdir -p actualizador/estado actualizador/pedido
export YTDLP_SEMANA; YTDLP_SEMANA=$(date +%G-%V)
echo "Preparando Recetario. La primera vez tarda un poco."
if ! docker compose up -d --build --wait --wait-timeout 90; then
  echo "No ha arrancado. Mira el error con: docker compose logs" >&2
  exit 1
fi

# Retira la versión anterior de esta app, que ya no se usa.
docker image prune -f --filter label=com.docker.compose.project=recetario >/dev/null || true

value() { sed -n "s/^$1=//p" .env | tail -1; }
port=$(value PORT)
echo
echo "Recetario está en marcha en http://$(hostname -I | cut -d' ' -f1):${port:-3000}"
echo
# Solo muestra algo la primera vez, cuando crea al administrador.
docker compose exec -T -e NODE_NO_WARNINGS=1 recetario node src/admin.js
[ -n "$(value ANTHROPIC_API_KEY)" ] || echo "Falta la clave de IA: escríbela en $PWD/.env y repite  bash instalar.sh"
