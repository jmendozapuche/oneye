#!/usr/bin/env bash
# Crea un servidor de prueba en Google Cloud. Ejecutar desde Cloud Shell, dentro del repo:
#   ./deploy-gcp.sh          crea el servidor (o actualiza OnEYE si ya existe)
#   ./deploy-gcp.sh borrar   lo elimina todo y deja de cobrar
set -euo pipefail
cd "$(dirname "$0")"

NAME=oneye
ZONE=${ZONE:-us-east1-b}
REGION=${ZONE%-*}
PROJECT=$(gcloud config get-value project 2>/dev/null)
[[ -n $PROJECT && $PROJECT != "(unset)" ]] || { echo "Elige un proyecto: gcloud config set project ID"; exit 1; }

confirm() { read -rp "$1 (escribe si): " answer; [[ $answer == si ]] || { echo "Cancelado."; exit 1; }; }
exists() { "$@" --format='value(name)' >/dev/null 2>&1; }

if [[ ${1:-} == borrar ]]; then
  confirm "Se borrarán el servidor, sus datos, la IP y las reglas '$NAME' del proyecto $PROJECT."
  gcloud compute instances delete "$NAME" --zone "$ZONE" --quiet || true
  gcloud compute addresses delete "$NAME" --region "$REGION" --quiet || true
  gcloud compute firewall-rules delete "$NAME" --quiet || true
  echo "Comprueba que no quede nada: https://console.cloud.google.com/compute/instances?project=$PROJECT"
  exit
fi

confirm "Se creará o actualizará un servidor e2-medium en $ZONE, proyecto $PROJECT. Google lo cobra hasta que lo borres."
gcloud services enable compute.googleapis.com

exists gcloud compute addresses describe "$NAME" --region "$REGION" ||
  gcloud compute addresses create "$NAME" --region "$REGION"
IP=$(gcloud compute addresses describe "$NAME" --region "$REGION" --format='value(address)')
# sslip.io convierte la IP en un dominio gratuito; así Caddy puede obtener el certificado.
DOMAIN=${DOMAIN:-${IP//./-}.sslip.io}

exists gcloud compute firewall-rules describe "$NAME" ||
  gcloud compute firewall-rules create "$NAME" --target-tags "$NAME" --allow tcp:80,tcp:443,tcp:44444,udp:44444
exists gcloud compute instances describe "$NAME" --zone "$ZONE" ||
  gcloud compute instances create "$NAME" --zone "$ZONE" --machine-type e2-medium --address "$IP" --tags "$NAME" \
    --image-family ubuntu-2404-lts-amd64 --image-project ubuntu-os-cloud --boot-disk-size 20GB \
    --no-service-account --no-scopes

remote() { gcloud compute ssh "$NAME" --zone "$ZONE" --quiet --command "$1"; }
echo "Esperando a que arranque el servidor…"
for try in {1..20}; do
  remote true 2>/dev/null && break
  [[ $try -lt 20 ]] || { echo "El servidor no respondió por SSH."; exit 1; }
  sleep 6
done

# Se envía el código desde aquí: el servidor no necesita acceso a GitHub.
git archive HEAD | remote "rm -rf oneye && mkdir oneye && tar x -C oneye"
remote "set -e
  cloud-init status --wait >/dev/null || true
  command -v docker >/dev/null || { sudo apt-get update -q && sudo apt-get install -yq docker.io docker-compose-v2 docker-buildx; }
  cd oneye
  # El código se crea una vez y se conserva entre actualizaciones.
  umask 077
  [ -s ~/codigo ] || openssl rand -hex 5 > ~/codigo
  printf 'DOMAIN=%s\nANNOUNCED_IP=%s\nCREATE_CODE=%s\n' '$DOMAIN' '$IP' \"\$(cat ~/codigo)\" > .env
  sudo docker compose up -d --build"

echo
echo "Listo. En un minuto estará en: https://$DOMAIN"
echo "Código para crear eventos (no lo publiques): $(remote 'cat ~/codigo')"
echo "Al terminar la prueba: ./deploy-gcp.sh borrar"
