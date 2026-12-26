#!/usr/bin/env bash
# Lo ejecuta systemd en la máquina: busca versiones nuevas y, si se pide desde la app, las instala.
# La app solo puede dejar un aviso en actualizador/pedido, con la rama que quiere. Solo vale si es una de las de GitHub.
set -uo pipefail

main() {
  cd "$(dirname "$(readlink -f "$0")")/.." || exit 1
  export GIT_TERMINAL_PROMPT=0
  # La carpeta puede ser de otro usuario, como debian: git, que aquí corre como root, la rechazaría.
  export GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=safe.directory GIT_CONFIG_VALUE_0=$PWD
  local install='' wanted='' from to old
  if [ -e actualizador/pedido/instalar ]; then
    install=1
    # Con límites, por si no fuera un archivo normal.
    wanted=$(timeout 2 head -c 200 actualizador/pedido/instalar 2>/dev/null | tr -d '\0\n')
  fi
  rm -rf actualizador/pedido/instalar actualizador/pedido/comprobar
  from=$(current)
  to=${wanted:-$from}

  trap give_back EXIT
  if ! timeout 60 git fetch -q --prune origin '+refs/heads/*:refs/remotes/origin/*'; then
    state lista 'No se ha podido consultar GitHub.'
    return 1
  fi
  if [ "$to" != "$from" ] && ! others | cut -d' ' -f1 | grep -qxF -- "$to"; then
    state lista 'Esa rama no está disponible.'
    return 1
  fi
  if ! exists "$to"; then
    state lista "La rama $to ya no está en GitHub. Elige otra."
    return 1
  fi
  if [ -z "$install" ] || { [ "$to" = "$from" ] && [ "$(git rev-list --count "HEAD..origin/$to")" = 0 ]; }; then
    state lista
    return 0
  fi

  state instalando
  old=$(git rev-parse HEAD)
  if ! move "$to"; then
    state lista 'Hay cambios hechos a mano en el servidor que impiden actualizar.'
    return 1
  fi
  if bash instalar.sh </dev/null; then
    state lista
    return 0
  fi
  echo "La versión nueva no arranca: se vuelve a $from, $old"
  git checkout -q --no-track -B "$from" "$old"
  if bash instalar.sh </dev/null; then
    state lista 'La versión nueva no ha arrancado y se ha vuelto a la anterior.'
  else
    state lista 'La actualización ha fallado. Entra en el servidor y ejecuta: bash instalar.sh'
  fi
  return 1
}

current() { git symbolic-ref --short -q HEAD || echo main; }
exists() { git rev-parse --verify -q "refs/remotes/origin/$1" >/dev/null; }

# Las demás ramas que se pueden instalar, con su fecha: main y las que tienen algo que main no tiene.
# Se saltan las que traen un actualizador que no sabe cambiar de rama, porque desde ellas no se podría volver.
others() {
  local name date now
  now=$(current)
  git for-each-ref --sort=-committerdate --format='%(refname:lstrip=3) %(committerdate:unix)' refs/remotes/origin | while read -r name date; do
    [ "$name" != HEAD ] && [ "$name" != "$now" ] || continue
    if [ "$name" != main ]; then
      [ "$(git rev-list --count "origin/main..origin/$name" 2>/dev/null)" != 0 ] || continue
    fi
    git show "origin/$name:deploy/actualizar.sh" 2>/dev/null | grep -q '^others()' || continue
    echo "$name $date"
  done
}

# Pone el código de la rama pedida. Falla, sin tocar nada, si se perderían cambios hechos en el servidor.
# En refs/recetario queda lo que se instala, para no tomarlo por un cambio propio si la rama se borra o se rehace en GitHub.
move() {
  local branch
  for branch in HEAD "refs/heads/$1"; do
    git rev-parse --verify -q "$branch" >/dev/null || continue
    [ "$(git rev-list --count "$branch" --not --remotes=origin --glob='refs/recetario/*')" = 0 ] || return 1
  done
  git checkout -q --no-track -B "$1" "origin/$1" || return 1
  git update-ref "refs/recetario/$1" HEAD
  # Para que «git pull» siga sirviendo a mano.
  git config "branch.$1.remote" origin
  git config "branch.$1.merge" "refs/heads/$1"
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
    echo "rama=$(current)"
    others | sed 's/^/otra=/'
    git log --format='novedad=%s' "HEAD..origin/$(current)" 2>/dev/null
  } > actualizador/estado/actual.tmp
  chmod 644 actualizador/estado/actual.tmp
  mv -f actualizador/estado/actual.tmp actualizador/estado/actual
}

# Todo va en una función porque este archivo puede cambiar mientras se ejecuta.
main; exit
