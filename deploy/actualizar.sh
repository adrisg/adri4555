#!/usr/bin/env bash
# Lo ejecuta systemd en la máquina: busca versiones nuevas y, si se pide desde la app, las instala.
# La app solo puede dejar un aviso en actualizador/pedido; nunca se lee nada de lo que contenga.
set -uo pipefail

main() {
  cd "$(dirname "$(readlink -f "$0")")/.." || exit 1
  export GIT_TERMINAL_PROMPT=0
  # La carpeta puede ser de otro usuario, como debian: git, que aquí corre como root, la rechazaría.
  export GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=safe.directory GIT_CONFIG_VALUE_0=$PWD
  local install='' old
  [ -e actualizador/pedido/instalar ] && install=1
  rm -rf actualizador/pedido/instalar actualizador/pedido/comprobar

  trap give_back EXIT
  if ! timeout 60 git fetch -q origin main; then
    state lista 'No se ha podido consultar GitHub.'
    return 1
  fi
  if [ -z "$install" ] || [ "$(git rev-list --count HEAD..origin/main)" = 0 ]; then
    state lista
    return 0
  fi

  state instalando
  old=$(git rev-parse HEAD)
  if ! git merge -q --ff-only origin/main; then
    state lista 'Hay cambios hechos a mano en el servidor que impiden actualizar.'
    return 1
  fi
  if bash instalar.sh </dev/null; then
    state lista
    return 0
  fi
  echo "La versión nueva no arranca: se vuelve a $old"
  git reset -q --keep "$old"
  if bash instalar.sh </dev/null; then
    state lista 'La versión nueva no ha arrancado y se ha vuelto a la anterior.'
  else
    state lista 'La actualización ha fallado. Entra en el servidor y ejecuta: bash instalar.sh'
  fi
  return 1
}

# Lo que git ha creado como root vuelve a ser del dueño de la carpeta, para que pueda seguir usando git a mano.
give_back() {
  local owner
  owner=$(stat -c %u:%g .)
  [ "$owner" = 0:0 ] || find . \( -path ./actualizador -o -path ./.env \) -prune -o -exec chown -h "$owner" {} +
}

# Una línea por dato. Se escribe aparte y se cambia de golpe, para que la app no lea medio archivo.
state() {
  {
    echo "fase=$1"
    echo "version=$(git rev-parse --short HEAD)"
    echo "fecha=$(git log -1 --format=%ct)"
    echo "comprobado=$(date +%s)"
    echo "error=${2:-}"
    git log --format='novedad=%s' HEAD..origin/main
  } > actualizador/estado/actual.tmp
  chmod 644 actualizador/estado/actual.tmp
  mv -f actualizador/estado/actual.tmp actualizador/estado/actual
}

# Todo va en una función porque este archivo puede cambiar mientras se ejecuta.
main; exit
