#!/bin/sh
set -eu

ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
SRC="$ROOT/third_party/mediaremote-adapter"
OUT="$ROOT/src-tauri/resources/mediaremote-adapter"
BUILD="$OUT/build"

if [ "$(uname -s)" != "Darwin" ]; then
  echo "mediaremote-adapter is only built on macOS" >&2
  exit 1
fi
if ! command -v cmake >/dev/null 2>&1; then
  echo "cmake is required to build MediaRemoteAdapter.framework" >&2
  exit 1
fi

rm -rf "$BUILD"
cmake -S "$SRC" -B "$BUILD" -DCMAKE_BUILD_TYPE=Release -DCMAKE_OSX_ARCHITECTURES=arm64\;x86_64
cmake --build "$BUILD" --config Release
rm -rf "$OUT/MediaRemoteAdapter.framework"
cp -R "$BUILD/MediaRemoteAdapter.framework" "$OUT/MediaRemoteAdapter.framework"
cp "$SRC/bin/mediaremote-adapter.pl" "$OUT/mediaremote-adapter.pl"
cp "$SRC/LICENSE" "$OUT/LICENSE.mediaremote-adapter"
echo "Bundled MediaRemoteAdapter.framework in $OUT"
