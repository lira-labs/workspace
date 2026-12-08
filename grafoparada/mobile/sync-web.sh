#!/usr/bin/env bash
set -euo pipefail
SRC="../web"
DST="./www"
rm -rf "$DST"
mkdir -p "$DST"
cp -r "$SRC/css" "$SRC/js" "$SRC/data" "$SRC/img" "$SRC/audio" "$DST/"
cp "$SRC/index.html" "$SRC/real_transit_engine.js" "$SRC/laya_voice_engine.js" "$SRC/manifest.webmanifest" "$SRC/sw.js" "$DST/"
echo "Synced GrafoParada web assets to $DST"
