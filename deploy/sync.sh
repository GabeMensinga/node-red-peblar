#!/bin/sh
# Zet deze map op de Cerbo (of een andere Node-RED-host) en herstart Node-RED.
#
#   deploy/sync.sh                 # host uit $CERBO_HOST, anders root@venus.local
#   deploy/sync.sh root@192.168.88.10
#   SSH_KEY=~/.ssh/cerbo deploy/sync.sh   # specifieke sleutel
#   NO_RESTART=1 deploy/sync.sh    # wel kopieren, zelf herstarten
#
# Bewust tar-over-ssh en geen rsync: Venus OS heeft rsync niet standaard.
# Bewust geen npm op de Cerbo: dit package heeft geen dependencies, dus de map
# in node_modules zetten is genoeg.

set -e

HOST=${1:-${CERBO_HOST:-root@venus.local}}
DEST=/data/home/nodered/.node-red/node_modules/node-red-contrib-peblar
HERE=$(cd "$(dirname "$0")/.." && pwd)

# Expres zonder aanhalingstekens verderop: dit mogen meerdere ssh-opties zijn.
# Geef de sleutel mee als er meerdere op de Mac staan — biedt ssh de verkeerde aan,
# dan kan een mislukte inlogpoging je IP tijdelijk buitensluiten op Venus OS.
SSH_OPTS=${SSH_OPTS:-}
[ -n "$SSH_KEY" ] && SSH_OPTS="-i $SSH_KEY $SSH_OPTS"

VERSION=$(node -p "require('$HERE/package.json').version")

echo "Node-RED-nodes $VERSION -> $HOST:$DEST"

echo "- tests draaien"
( cd "$HERE" && npm test >/dev/null ) || { echo "  tests falen, niets gekopieerd"; exit 1; }

echo "- kopieren"
( cd "$HERE" && tar czf - lib nodes examples package.json README.md ) \
  | ssh $SSH_OPTS "$HOST" "mkdir -p $DEST && tar xzf - -C $DEST"

if [ -n "$NO_RESTART" ]; then
  echo "- herstart overgeslagen (NO_RESTART); nieuwe code is pas actief na een herstart"
  exit 0
fi

echo "- Node-RED herstarten"
ssh $SSH_OPTS "$HOST" '
  if [ -d /service/node-red-venus ]; then
    svc -t /service/node-red-venus && echo "  node-red-venus herstart"
  elif command -v systemctl >/dev/null 2>&1; then
    systemctl restart nodered && echo "  nodered herstart"
  else
    echo "  geen bekende service gevonden — herstart Node-RED zelf"
    exit 1
  fi
'

echo "Klaar. Flows blijven staan; alleen de nodes zijn vervangen."
