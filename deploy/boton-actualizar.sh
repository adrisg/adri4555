#!/usr/bin/env bash
# Opcional: activa o quita el botón «Actualizar» de la app.
# Uso, como root y con la app ya instalada con Docker: bash deploy/boton-actualizar.sh activar|quitar
set -euo pipefail
APP=$(cd "$(dirname "$(readlink -f "$0")")/.." && pwd)

[ "$(id -u)" = 0 ] || { echo "Ejecuta este script como root, por ejemplo con sudo." >&2; exit 1; }

case "${1:-}" in
  activar)
    [ -d /run/systemd/system ] || { echo "Hace falta un sistema con systemd, como Debian." >&2; exit 1; }
    git -C "$APP" rev-parse --verify -q origin/main >/dev/null || { echo "La app tiene que estar descargada con git." >&2; exit 1; }
    mkdir -p "$APP/actualizador/estado" "$APP/actualizador/pedido"
    # La app, que dentro del contenedor es el usuario 1000, solo puede escribir en «pedido».
    chown 1000:1000 "$APP/actualizador/pedido"
    cat > /etc/systemd/system/recetario-actualizador.service <<EOF
[Unit]
Description=Busca e instala versiones nuevas de Recetario
After=network-online.target docker.service
Wants=network-online.target

[Service]
Type=oneshot
Environment=HOME=/root
ExecStart=/bin/bash "$APP/deploy/actualizar.sh"
EOF
    cat > /etc/systemd/system/recetario-actualizador.path <<EOF
[Unit]
Description=Atiende el botón Actualizar de Recetario

[Path]
PathExists=$APP/actualizador/pedido/instalar
PathExists=$APP/actualizador/pedido/comprobar

[Install]
WantedBy=multi-user.target
EOF
    cat > /etc/systemd/system/recetario-actualizador.timer <<EOF
[Unit]
Description=Busca versiones nuevas de Recetario

[Timer]
OnBootSec=2min
OnUnitInactiveSec=6h
RandomizedDelaySec=10min

[Install]
WantedBy=timers.target
EOF
    systemctl daemon-reload
    systemctl enable --quiet --now recetario-actualizador.path recetario-actualizador.timer
    if systemctl start recetario-actualizador.service; then
      echo "Botón activado. Lo verán los administradores en la app, en Cuenta."
    else
      echo "Activado, pero la primera comprobación ha fallado. Mira: journalctl -u recetario-actualizador -n 30" >&2
      exit 1
    fi
    ;;
  quitar)
    systemctl disable --quiet --now recetario-actualizador.path recetario-actualizador.timer 2>/dev/null || true
    rm -f /etc/systemd/system/recetario-actualizador.service
    rm -f /etc/systemd/system/recetario-actualizador.path
    rm -f /etc/systemd/system/recetario-actualizador.timer
    systemctl daemon-reload
    # Sin este archivo, la app deja de mostrar el botón.
    rm -f "${APP:?}/actualizador/estado/actual"
    echo "Botón quitado. Para actualizar: cd $APP && git pull && bash instalar.sh"
    ;;
  *)
    echo "Uso: bash deploy/boton-actualizar.sh activar|quitar" >&2
    exit 1
    ;;
esac
