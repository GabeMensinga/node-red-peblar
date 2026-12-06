#!/bin/sh
# Haalt een versie van GitHub op en zet die als Node-RED-node neer.
# Bedoeld om OP de Cerbo te draaien (of via ssh), zonder git of npm op het toestel.
#
#   ./install-from-github.sh              # laatste tag
#   ./install-from-github.sh v0.2.0       # een bepaalde tag
#   ./install-from-github.sh main         # ongetest werk op main
#   GITHUB_TOKEN=ghp_... ./install-from-github.sh   # voor een prive-repo
#
# Haalt de tarball die GitHub zelf aanbiedt, pakt die naast de huidige versie uit en
# wisselt pas om als het uitpakken gelukt is. Zo staat er nooit een halve node
# als de verbinding wegvalt.
#
# Net als sync.sh: de bron staat in /data/node-red-peblar (daar zoekt de flow ook
# bin/set-vrmflags.py) en wordt met `npm install <pad>` gekoppeld. Rechtstreeks in
# node_modules zetten werkt tot npm daar de volgende keer opruimt.

set -e

REPO=${PEBLAR_REPO:-GabeMensinga/node-red-peblar}
REF=$1
DEST=${PEBLAR_DEST:-/data/node-red-peblar}
NODERED=${NODERED_DIR:-/data/home/nodered/.node-red}
WORK=$(mktemp -d)
trap 'rm -rf "$WORK"' EXIT

haal () {
  if command -v curl >/dev/null 2>&1; then
    if [ -n "$GITHUB_TOKEN" ]; then curl -fsSL -H "Authorization: Bearer $GITHUB_TOKEN" "$1"
    else curl -fsSL "$1"; fi
  elif command -v wget >/dev/null 2>&1; then
    if [ -n "$GITHUB_TOKEN" ]; then wget -q --header="Authorization: Bearer $GITHUB_TOKEN" -O - "$1"
    else wget -q -O - "$1"; fi
  else
    echo "geen curl of wget gevonden" >&2
    return 1
  fi
}

if [ -z "$REF" ]; then
  # Eerste "name" in de tag-lijst is de nieuwste tag.
  REF=$(haal "https://api.github.com/repos/$REPO/tags" | sed -n 's/.*"name": *"\([^"]*\)".*/\1/p' | head -n 1)
  [ -n "$REF" ] || { echo "geen tag gevonden; geef een tag of 'main' mee" >&2; exit 1; }
fi

URL="https://codeload.github.com/$REPO/tar.gz/$REF"
echo "Ophalen: $REPO @ $REF"

haal "$URL" > "$WORK/src.tar.gz"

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
cp -R "$SRC/lib" "$SRC/nodes" "$SRC/bin" "$SRC/package.json" "$WORK/nieuw/"
[ -d "$SRC/examples" ] && cp -R "$SRC/examples" "$WORK/nieuw/"
[ -f "$SRC/README.md" ] && cp "$SRC/README.md" "$WORK/nieuw/"

mkdir -p "$(dirname "$DEST")"
rm -rf "$DEST.vorige"
[ -d "$DEST" ] && mv "$DEST" "$DEST.vorige"
mv "$WORK/nieuw" "$DEST"
rm -rf "$DEST.vorige"
chown -R nodered:nodered "$DEST" 2>/dev/null || true
echo "Geplaatst in $DEST"

# Een keer koppelen; daarna verwijst package.json al naar deze map.
if ! grep -q 'node-red-contrib-peblar' "$NODERED/package.json" 2>/dev/null; then
  ( cd "$NODERED" && npm install "$DEST" >/dev/null ) && echo "via npm gekoppeld (file:$DEST)"
  chown -R nodered:nodered "$NODERED/node_modules" "$NODERED/package.json" "$NODERED/package-lock.json" 2>/dev/null || true
fi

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
