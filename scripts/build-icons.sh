#!/usr/bin/env sh
# Renders all app icons from the master SVG (assets/logo/adapt-icon.svg). Needs rsvg-convert (librsvg).
# Output is committed, so packaging works without librsvg.
set -eu
cd "$(dirname "$0")/.."
SRC=assets/logo/adapt-icon.svg
command -v rsvg-convert >/dev/null || { echo "rsvg-convert not found (install librsvg)"; exit 1; }
mkdir -p build/icons
rsvg-convert -w 1024 -h 1024 "$SRC" -o build/icon.png            # electron-builder: Windows .ico + macOS .icns are made from this
for s in 16 24 32 48 64 128 256 512 1024; do
  rsvg-convert -w "$s" -h "$s" "$SRC" -o "build/icons/${s}x${s}.png"   # Linux (hicolor sizes)
done
rsvg-convert -w 1024 -h 1024 "$SRC" -o assets/logo/adapt-icon-1024.png
echo "icons written to build/ and assets/logo/"
