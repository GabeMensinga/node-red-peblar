#!/bin/sh
# Haalt een versie van GitHub op en zet die als Node-RED-node neer.
# Bedoeld om OP de Cerbo te draaien (of via ssh), zonder git of npm op het toestel.
#
#   ./install-from-github.sh              # laatste op main
#   ./install-from-github.sh v0.2.0       # een tag
#   GITHUB_TOKEN=ghp_... ./install-from-github.sh   # voor een prive-repo
#
# Haalt de tarball die GitHub zelf aanbiedt, pakt die naast de huidige versie uit en
# wisselt pas om als het uitpakken gelukt is. Zo staat er nooit een halve node in
# node_modules als de verbinding wegvalt.

set -e

REPO=${PEBLAR_REPO:-GabeMensinga/node-red-peblar}
REF=${1:-main}
DEST=${PEBLAR_DEST:-/data/home/nodered/.node-red/node_modules/node-red-contrib-peblar}
WORK=$(mktemp -d)
trap 'rm -rf "$WORK"' EXIT

URL="https://codeload.github.com/$REPO/tar.gz/$REF"
echo "Ophalen: $REPO @ $REF"

if command -v curl >/dev/null 2>&1; then
  if [ -n "$GITHUB_TOKEN" ]; then
    curl -fsSL -H "Authorization: Bearer $GITHUB_TOKEN" "$URL" -o "$WORK/src.tar.gz"
  else
    curl -fsSL "$URL" -o "$WORK/src.tar.gz"
  fi
elif command -v wget >/dev/null 2>&1; then
  if [ -n "$GITHUB_TOKEN" ]; then
    wget -q --header="Authorization: Bearer $GITHUB_TOKEN" -O "$WORK/src.tar.gz" "$URL"
  else
    wget -q -O "$WORK/src.tar.gz" "$URL"
  fi
else
  echo "geen curl of wget gevonden" >&2
  exit 1
fi

mkdir "$WORK/uit"
tar xzf "$WORK/src.tar.gz" -C "$WORK/uit"
SRC=$(find "$WORK/uit" -mindepth 1 -maxdepth 1 -type d | head -n 1)

if [ ! -f "$SRC/package.json" ]; then
  echo "geen package.json in de tarball — klopt repo of ref?" >&2
  exit 1
fi
VERSION=$(sed -n 's/.*"version" *: *"\([^"]*\)".*/\1/p' "$SRC/package.json" | head -n 1)
echo "Gevonden versie $VERSION"

# Alleen wat de node nodig heeft; tests en git-rommel blijven op GitHub.
mkdir -p "$WORK/nieuw"
cp -R "$SRC/lib" "$SRC/nodes" "$SRC/package.json" "$WORK/nieuw/"
[ -d "$SRC/examples" ] && cp -R "$SRC/examples" "$WORK/nieuw/"
[ -f "$SRC/README.md" ] && cp "$SRC/README.md" "$WORK/nieuw/"

mkdir -p "$(dirname "$DEST")"
rm -rf "$DEST.vorige"
[ -d "$DEST" ] && mv "$DEST" "$DEST.vorige"
mv "$WORK/nieuw" "$DEST"
rm -rf "$DEST.vorige"
echo "Geplaatst in $DEST"

if [ -n "$NO_RESTART" ]; then
  echo "Herstart overgeslagen; de nieuwe code is pas actief na een herstart van Node-RED."
  exit 0
fi

if [ -d /service/node-red-venus ]; then
  svc -t /service/node-red-venus
  echo "node-red-venus herstart — versie $VERSION actief"
elif command -v systemctl >/dev/null 2>&1; then
  systemctl restart nodered
  echo "nodered herstart — versie $VERSION actief"
else
  echo "geen bekende service gevonden — herstart Node-RED zelf"
fi
