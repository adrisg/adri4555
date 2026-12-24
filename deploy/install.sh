#!/usr/bin/env bash
# Instala o actualiza Recetario en un contenedor Debian o Ubuntu.
# Uso, como root y desde la carpeta del proyecto: bash deploy/install.sh
set -euo pipefail

NODE_VERSION=v22.24.0
SRC=$(cd "$(dirname "$0")/.." && pwd)
APP=/opt/recetario
NODE=/opt/recetario-node
CONF=/etc/recetario.env

[ "$(id -u)" = 0 ] || { echo "Ejecuta este script como root." >&2; exit 1; }
[ "$SRC" != "$APP" ] || { echo "Descomprime el proyecto en otra carpeta, por ejemplo /root/recetario." >&2; exit 1; }
case "$(uname -m)" in
  x86_64) ARCH=x64 ;;
  aarch64) ARCH=arm64 ;;
  *) echo "Procesador no compatible: $(uname -m)" >&2; exit 1 ;;
esac

echo "1/4 Preparando el sistema"
apt-get update -qq
DEBIAN_FRONTEND=noninteractive apt-get install -y -qq curl ca-certificates xz-utils python3 python3-venv >/dev/null
id recetario >/dev/null 2>&1 || useradd --system --home-dir /var/lib/recetario --shell /usr/sbin/nologin recetario

echo "2/4 Node.js $NODE_VERSION"
if [ "$("$NODE/bin/node" -v 2>/dev/null || true)" != "$NODE_VERSION" ]; then
  tmp=$(mktemp -d)
  trap 'rm -rf "$tmp"' EXIT
  file="node-$NODE_VERSION-linux-$ARCH.tar.xz"
  curl -fsSL "https://nodejs.org/dist/$NODE_VERSION/$file" -o "$tmp/$file"
  curl -fsSL "https://nodejs.org/dist/$NODE_VERSION/SHASUMS256.txt" -o "$tmp/SHASUMS256.txt"
  (cd "$tmp" && grep " $file\$" SHASUMS256.txt | sha256sum -c --quiet -)
  rm -rf "$NODE"
  mkdir -p "$NODE"
  tar -xJf "$tmp/$file" -C "$NODE" --strip-components=1
fi

echo "3/4 Aplicación"
[ -x /opt/recetario-ytdlp/bin/pip ] || python3 -m venv /opt/recetario-ytdlp
/opt/recetario-ytdlp/bin/pip install -q --disable-pip-version-check --upgrade "yt-dlp[default]" -r "$SRC/media/requirements.txt"
[ -e /opt/recetario-whisper/model.bin ] || /opt/recetario-ytdlp/bin/python -c "from faster_whisper import download_model; download_model('small', output_dir='/opt/recetario-whisper')"
chmod -R a+rX /opt/recetario-ytdlp /opt/recetario-whisper
# Se prepara aparte: si falla la descarga, la versión en marcha no se toca.
rm -rf "$APP.new"
mkdir -p "$APP.new"
cp -r "$SRC/src" "$SRC/public" "$SRC/media" "$SRC/licenses" "$SRC/package.json" "$SRC/package-lock.json" "$APP.new/"
(cd "$APP.new" && PATH="$NODE/bin:$PATH" npm ci --omit=dev --no-audit --no-fund --silent)
chmod -R a+rX "$APP.new"
rm -rf "$APP"
mv "$APP.new" "$APP"

if [ ! -e "$CONF" ]; then
  (umask 077; cat > "$CONF" <<EOF
# Código que pide la app para crear una cuenta
INVITE_CODE=$(od -An -N8 -tx1 /dev/urandom | tr -d ' \n')
# Clave de https://platform.claude.com
ANTHROPIC_API_KEY=
PORT=3000
DB_PATH=/var/lib/recetario/recetas.db
EOF
  )
fi
if ! grep -q '^ADMIN_CODE=' "$CONF"; then
  printf '\n# Código para crear cuentas de administrador, que pueden crear usuarios\nADMIN_CODE=%s\n' "$(od -An -N8 -tx1 /dev/urandom | tr -d ' \n')" >> "$CONF"
fi

echo "4/4 Servicio"
install -m 644 "$SRC/deploy/recetario.service" /etc/systemd/system/recetario.service
systemctl daemon-reload
systemctl enable --quiet recetario
systemctl restart recetario
for _ in 1 2 3 4 5 6 7 8 9 10; do
  if curl -fs --noproxy '*' http://127.0.0.1:3000/salud >/dev/null; then
    echo
    echo "Recetario está en marcha en http://$(hostname -I | cut -d' ' -f1):3000"
    echo "Código de invitación: $(sed -n 's/^INVITE_CODE=//p' "$CONF")"
    echo "Código de administrador: $(sed -n 's/^ADMIN_CODE=//p' "$CONF")"
    grep -q '^ANTHROPIC_API_KEY=.' "$CONF" || echo "Falta la clave de IA: nano $CONF  y después  systemctl restart recetario"
    exit 0
  fi
  sleep 1
done
echo "La app no responde. Mira el error con: journalctl -u recetario -n 50" >&2
exit 1
