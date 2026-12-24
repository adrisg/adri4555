#!/usr/bin/env bash
# Crea en Proxmox una máquina virtual Debian 13 con Docker y Recetario.
# Se ejecuta como root en la consola del nodo. Solo crea una máquina nueva: no modifica las demás.
set -euo pipefail

IMAGE_URL=https://cloud.debian.org/images/cloud/trixie/latest
IMAGE=debian-13-genericcloud-amd64.qcow2
REPO=https://github.com/adrisg/adri4555.git
KEY=/root/.ssh/recetario_vm

fail() { echo "ERROR: $*" >&2; exit 1; }
ask() { # pregunta, valor por defecto
  local answer
  read -rp "$1${2:+ [$2]}: " answer
  echo "${answer:-$2}"
}
is_ip() {
  local IFS=. part
  [[ $1 =~ ^[0-9]{1,3}(\.[0-9]{1,3}){3}$ ]] || return 1
  for part in $1; do ((10#$part <= 255)) || return 1; done
}

main() {
  [ "$(id -u)" = 0 ] || fail "ejecútalo como root."
  command -v qm >/dev/null && command -v pvesh >/dev/null || fail "esto no es un nodo de Proxmox."
  [ "$(uname -m)" = x86_64 ] || fail "solo funciona en procesadores x86_64."
  [ -t 0 ] || fail "necesita una consola interactiva."

  local storages storage bridge cidr ip gateway id sure tmp
  storages=$(pvesm status --content images | awk 'NR > 1 && $3 == "active" {print $1}')
  [ -n "$storages" ] || fail "no hay ningún almacenamiento para discos de máquinas."
  echo "Almacenamientos disponibles: $(echo $storages)"
  storage=$(ask "Almacenamiento" "$(head -1 <<<"$storages")")
  grep -qxF -- "$storage" <<<"$storages" || fail "no existe el almacenamiento «$storage»."

  bridge=$(ask "Puente de red" vmbr0)
  [ -d "/sys/class/net/$bridge/bridge" ] || [ -n "${SKIP_BRIDGE_CHECK:-}" ] || fail "no existe el puente «$bridge»."

  echo "Elige una IP libre de tu red, fuera del rango que reparte el router."
  cidr=$(ask "IP con máscara, por ejemplo 192.168.1.50/24" "")
  ip=${cidr%/*}
  [[ $cidr =~ /([0-9]{1,2})$ ]] && ((BASH_REMATCH[1] >= 8 && BASH_REMATCH[1] <= 30)) && is_ip "$ip" || fail "la IP debe tener la forma 192.168.1.50/24."
  if ping -c 1 -W 1 "$ip" >/dev/null 2>&1; then fail "la IP $ip ya la usa otro equipo."; fi
  gateway=$(ask "Puerta de enlace (router)" "$(ip route show default | awk '{print $3; exit}')")
  is_ip "$gateway" || fail "la puerta de enlace no es válida."

  id=$(pvesh get /cluster/nextid | tr -dc 0-9)
  echo
  echo "Se va a crear la máquina virtual $id, llamada «recetario»:"
  echo "  Debian 13, 2 núcleos, 3 GB de memoria, 12 GB de disco en $storage"
  echo "  Red $bridge, IP $cidr, puerta de enlace $gateway"
  sure=$(ask "Escribe si para continuar" "")
  [[ ${sure,,} =~ ^s[ií]?$ ]] || { echo "Cancelado. No se ha creado nada."; exit 0; }

  echo "1/4 Descargando Debian"
  tmp=$(mktemp -d /var/tmp/recetario.XXXXXX)
  # shellcheck disable=SC2064
  trap "rm -rf '$tmp'" EXIT
  curl -fL --progress-bar "$IMAGE_URL/$IMAGE" -o "$tmp/$IMAGE"
  curl -fsSL "$IMAGE_URL/SHA512SUMS" -o "$tmp/SHA512SUMS"
  (cd "$tmp" && grep " $IMAGE\$" SHA512SUMS | sha512sum -c --quiet -) || fail "la descarga está dañada."

  echo "2/4 Creando la máquina $id"
  mkdir -p /root/.ssh && chmod 700 /root/.ssh
  [ -f "$KEY" ] || ssh-keygen -q -t ed25519 -N '' -C recetario-vm -f "$KEY"
  qm create "$id" --name recetario --ostype l26 --cores 2 --cpu host --memory 3072 --onboot 1 \
    --net0 "virtio,bridge=$bridge" --scsihw virtio-scsi-pci --serial0 socket --vga serial0 >/dev/null
  trap "rm -rf '$tmp'; echo; echo 'No ha terminado. La máquina $id se queda como está; revísala o bórrala desde Proxmox.' >&2" EXIT
  qm set "$id" --scsi0 "$storage:0,import-from=$tmp/$IMAGE" >/dev/null
  qm set "$id" --ide2 "$storage:cloudinit" --boot order=scsi0 --ciuser debian --sshkeys "$KEY.pub" \
    --ipconfig0 "ip=$cidr,gw=$gateway" >/dev/null
  qm disk resize "$id" scsi0 12G >/dev/null
  qm start "$id"

  echo "3/4 Esperando a que arranque (hasta 3 minutos)"
  local ssh=(ssh -i "$KEY" -o IdentitiesOnly=yes -o StrictHostKeyChecking=accept-new
    -o "UserKnownHostsFile=$KEY.$id.hosts" -o ConnectTimeout=5 -o LogLevel=ERROR "debian@$ip")
  rm -f "$KEY.$id.hosts"
  local ready=
  for _ in $(seq 36); do
    if "${ssh[@]}" -o BatchMode=yes true 2>/dev/null; then ready=1; break; fi
    sleep 5
  done
  [ -n "$ready" ] || fail "la máquina no responde en $ip. Comprueba la IP y la puerta de enlace."

  echo "4/4 Instalando Docker y Recetario"
  "${ssh[@]}" "sudo REPO='$REPO' bash -s" <<'REMOTE'
set -euo pipefail
cloud-init status --wait >/dev/null || true
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
apt-get install -y -qq ca-certificates curl git >/dev/null
install -m 0755 -d /etc/apt/keyrings
curl -fsSL https://download.docker.com/linux/debian/gpg -o /etc/apt/keyrings/docker.asc
chmod a+r /etc/apt/keyrings/docker.asc
. /etc/os-release
echo "deb [arch=amd64 signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/debian $VERSION_CODENAME stable" > /etc/apt/sources.list.d/docker.list
apt-get update -qq
apt-get install -y -qq docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin >/dev/null
systemctl enable --quiet --now docker
[ -d /opt/recetario ] || git clone -q -b main "$REPO" /opt/recetario
REMOTE
  # Con terminal, para que el instalador pueda pedir la clave de IA sin mostrarla.
  "${ssh[@]}" -t "cd /opt/recetario && sudo bash instalar.sh"

  trap "rm -rf '$tmp'" EXIT
  echo
  echo "Listo. En nginx, apunta tu dirección a http://$ip:3000"
  echo "Para entrar en la máquina desde aquí:  ssh -i $KEY debian@$ip"
  echo "La app está en /opt/recetario"
}

main
