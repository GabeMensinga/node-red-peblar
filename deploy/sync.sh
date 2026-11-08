#!/bin/sh
# Zet deze map op de Cerbo (of een andere Node-RED-host) en herstart Node-RED.
#
#   deploy/sync.sh                 # host uit $CERBO_HOST, anders root@venus.local
#   deploy/sync.sh cerbo
#   SSH_KEY=~/.ssh/cerbo deploy/sync.sh   # specifieke sleutel
#   NO_RESTART=1 deploy/sync.sh    # wel kopieren, zelf herstarten
#
# Bewust tar-over-ssh en geen rsync: Venus OS heeft rsync niet standaard.
#
# De bron gaat naar /data/node-red-peblar en wordt daarna met `npm install <pad>`
# aan Node-RED gekoppeld. Niet rechtstreeks in node_modules plakken: npm beschouwt
# wat niet in package.json staat als overbodig en gooit het weg bij de eerstvolgende
# `npm install` in die map. Dat is hier een keer gebeurd.

set -e

HOST=${1:-${CERBO_HOST:-root@venus.local}}
SRC=/data/node-red-peblar
NODERED=/data/home/nodered/.node-red
HERE=$(cd "$(dirname "$0")/.." && pwd)

# Expres zonder aanhalingstekens verderop: dit mogen meerdere ssh-opties zijn.
# Geef de sleutel mee als er meerdere op de Mac staan — biedt ssh de verkeerde aan,
# dan kan een mislukte inlogpoging je IP tijdelijk buitensluiten op Venus OS.
SSH_OPTS=${SSH_OPTS:-}
[ -n "$SSH_KEY" ] && SSH_OPTS="-i $SSH_KEY $SSH_OPTS"

VERSION=$(node -p "require('$HERE/package.json').version")

echo "Node-RED-nodes $VERSION -> $HOST:$SRC"

echo "- tests draaien"
( cd "$HERE" && npm test >/dev/null ) || { echo "  tests falen, niets gekopieerd"; exit 1; }

# De voorbeeldflow staat in git met dry-run AAN: wie hem voor het eerst importeert
# hoort eerst te kunnen kijken wat er zou gebeuren. Maar hier gaat hij naar een echte
# installatie, en daar is dry-run juist fout - dan lijkt na een import alles stuk.
# Vandaar: voor het kopieren opnieuw bouwen met schrijven aan.
#
# En daarna meteen weer terug, ook als dit script halverwege afbreekt. build.py schrijft
# naar het bestand dat in git staat; zonder dit blijft er een voorbeeldflow achter met
# schrijven AAN en met jouw eigen paaladres erin, en die commit je vroeg of laat mee.
# PEBLAR_HOST en PEBLAR_DRYRUN gaan hier expres uit: staan ze in je omgeving geexporteerd,
# dan zou het herstelde bestand ze alsnog bevatten.
trap '( cd "$HERE" && unset PEBLAR_HOST PEBLAR_DRYRUN && python3 flow/build.py >/dev/null 2>&1 )' EXIT

echo "- voorbeeldflow bouwen met schrijven aan"
if [ -z "$PEBLAR_HOST" ]; then
  echo "  let op: PEBLAR_HOST niet gezet, de flow krijgt het voorbeeldadres"
  echo "  (bestaande laadpaal-configs op het toestel blijven ongemoeid)"
fi
( cd "$HERE" && PEBLAR_DRYRUN=0 python3 flow/build.py >/dev/null ) \
  || { echo "  bouwen mislukt, niets gekopieerd"; exit 1; }

echo "- kopieren"
( cd "$HERE" && tar czf - lib nodes examples bin package.json README.md ) \
  | ssh $SSH_OPTS "$HOST" "mkdir -p $SRC && tar xzf - -C $SRC && chown -R nodered:nodered $SRC"

echo "- map voor bewaarde keuzes"
ssh $SSH_OPTS "$HOST" "mkdir -p /data/peblar-state && chown nodered:nodered /data/peblar-state"

echo "- koppelen aan Node-RED"
ssh $SSH_OPTS "$HOST" "
  cd $NODERED || exit 1
  if grep -q 'node-red-contrib-peblar' package.json; then
    echo '  staat al in package.json, alleen bestanden ververst'
  else
    npm install $SRC >/dev/null 2>&1 && echo '  via npm gekoppeld (file:$SRC)'
    chown -R nodered:nodered node_modules package.json package-lock.json 2>/dev/null || true
  fi
"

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
