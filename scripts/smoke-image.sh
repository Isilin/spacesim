#!/usr/bin/env bash
# Prouve l'image de production sur un vrai Postgres 18 (chantier 52.5) : amorçage explicite,
# service, un seul serveur par univers, arrêt propre et reprise.
#
# Usage : scripts/smoke-image.sh <image>
set -euo pipefail

IMAGE="$1"
ID="spacesim-smoke-$$"
URL="postgres://spacesim:ci@$ID-pg:5432/spacesim"

cleanup() {
  status=$?
  if [ "$status" -ne 0 ]; then
    for name in app rival; do
      echo "--- journal de $name" >&2
      docker logs "$ID-$name" >&2 2>&1 || true
    done
  fi
  docker rm -fv "$ID-app" "$ID-rival" "$ID-pg" >/dev/null 2>&1 || true
  docker network rm "$ID" >/dev/null 2>&1 || true
  exit "$status"
}
trap cleanup EXIT

fail() { echo "ÉCHEC : $*" >&2; exit 1; }
ok() { echo "ok : $*"; }
sql() { docker exec "$ID-pg" psql -h 127.0.0.1 -U postgres -d "${2:-spacesim}" -v ON_ERROR_STOP=1 -tAc "$1"; }
serve() { docker run -d --name "$ID-$1" --network "$ID" -e DATABASE_URL="$URL" "${@:2}" "$IMAGE" >/dev/null; }
code() { docker exec "$ID-app" wget -S -q -O /dev/null "http://127.0.0.1:3001$1" 2>&1 | awk '/HTTP\//{c=$2} END{print c}'; }
# Lit tout le flux : `grep -q` sort au premier résultat, et `pipefail` prend alors pour un échec
# la coupure subie par la commande en amont.
has() { grep -e "$1" >/dev/null; }
page() { docker exec "$ID-app" wget -q -O - "http://127.0.0.1:3001$1"; }
wait_healthy() {
  for _ in $(seq 1 120); do
    docker exec "$ID-app" wget -q -O /dev/null http://127.0.0.1:3001/health 2>/dev/null && return
    [ "$(docker inspect -f '{{.State.Running}}' "$ID-app")" = true ] || fail "le serveur s'est arrêté"
    sleep 1
  done
  fail "pas de réponse sur /health"
}

docker network create "$ID" >/dev/null
docker run -d --name "$ID-pg" --network "$ID" -e POSTGRES_PASSWORD=ci postgres:18-alpine >/dev/null
# En TCP : l'image lance d'abord un serveur temporaire, joignable par la seule socket Unix.
for _ in $(seq 1 60); do
  docker exec "$ID-pg" pg_isready -h 127.0.0.1 -U postgres -q && break
  sleep 1
done
# Comme en ligne : un rôle propriétaire de sa base, sans superutilisateur.
sql "CREATE ROLE spacesim LOGIN PASSWORD 'ci'" postgres >/dev/null
sql "CREATE DATABASE spacesim OWNER spacesim" postgres >/dev/null

serve app
[ "$(docker wait "$ID-app")" != 0 ] || fail "une base vide a démarré sans amorçage explicite"
docker logs "$ID-app" 2>&1 | has "Aucun univers en base" || fail "mauvaise raison d'échec"
docker rm "$ID-app" >/dev/null
ok "une base vide refuse de démarrer sans SPACESIM_BOOTSTRAP"

serve app -e SPACESIM_BOOTSTRAP=1
wait_healthy
ok "l'univers est créé sur demande"

serve rival
page / | has '<div id="root"' || fail "client joueur absent"
page /admin/ | has '/admin/assets/' || fail "admin absent"
asset=$(page / | grep -o '/assets/[^"]*\.js' | awk 'NR == 1')
[ "$(code "$asset")" = 200 ] || fail "$asset"
for path in /assets/absent.js /documentation/json /dev/grant; do
  [ "$(code "$path")" = 404 ] || fail "$path devrait répondre 404"
done
ok "le client et l'admin sont servis, la spec et les triches ne le sont pas"

[ "$(docker wait "$ID-rival")" != 0 ] || fail "deux serveurs sur le même univers"
docker logs "$ID-rival" 2>&1 | has "Un autre serveur" || fail "mauvaise raison de refus"
ok "un second serveur est refusé"

docker stop -t 20 "$ID-app" >/dev/null
[ "$(docker inspect -f '{{.State.ExitCode}}' "$ID-app")" = 0 ] || fail "arrêt forcé ou en erreur"
stopped=$(docker logs "$ID-app" 2>&1 | sed -n 's/.*arrêté au tick \([0-9]*\).*/\1/p')
[ "$(sql 'select tick from games')" = "$stopped" ] || fail "le dernier tick n'est pas en base"
seed=$(sql 'select seed from games')
docker rm "$ID-app" >/dev/null
ok "arrêt propre au tick $stopped, tout est écrit"

serve app
wait_healthy
# Coupé net, le serveur doit pouvoir revenir : le verrou part avec sa connexion.
docker kill "$ID-app" >/dev/null
docker start "$ID-app" >/dev/null
wait_healthy
[ "$(sql 'select seed from games')" = "$seed" ] || fail "l'univers a changé"
[ "$(sql 'select tick from games')" -ge "$stopped" ] || fail "le temps a reculé"
ok "le même univers reprend, après un arrêt propre comme après une coupure"
