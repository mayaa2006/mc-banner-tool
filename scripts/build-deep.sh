#!/bin/sh
# Rebuilds src/core/deep.wasm.ts from deep.c. Needs zig (pip install ziglang, then ZIG="python -m ziglang").
set -e
cd "$(dirname "$0")/../src/core"
OUT=$(mktemp -d)
${ZIG:-zig} cc -target wasm32-freestanding -O3 -ffast-math -msimd128 -nostdlib -Wl,--no-entry -Wl,--export=run -Wl,--export=cross \
  $(grep -oE '\bp_[a-z]+' deep.c | sort -u | sed 's/^/-Wl,--export=/') -o "$OUT/deep.wasm" deep.c
{ echo "/** Built from deep.c by scripts/build-deep.sh. */"; printf "export const WASM = '"; base64 < "$OUT/deep.wasm" | tr -d '\n'; echo "';"; } > deep.wasm.ts
rm -r "$OUT"
