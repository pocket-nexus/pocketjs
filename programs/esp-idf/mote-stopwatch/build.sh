#!/usr/bin/env bash
# Activate ESP-IDF and the Xtensa Rust toolchain before running this script.
set -euo pipefail
cd "$(dirname "$0")/../../.."
: "${IDF_PATH:?Source the ESP-IDF export.sh before building}"
POCKET_MOTE_ROOT="$(cd "${POCKET_MOTE_ROOT:-../pocket-mote}" && pwd)"
M5STACK_ROOT="$(cd "${M5STACK_ROOT:-../m5stack-firmware}" && pwd)"
export POCKET_MOTE_ROOT M5STACK_ROOT
test -f "$POCKET_MOTE_ROOT/runtime/mote_asset.h"
test -f "$M5STACK_ROOT/platforms/esp-idf/m5_bsp_stopwatch/CMakeLists.txt"
project="$PWD/programs/esp-idf/mote-stopwatch"
cfg="$project/pocket.host.config.ts"
out="$PWD/.pocket-build/mote-stopwatch"
export POCKETJS_MINIFY=1
bun tools/pocket.ts host export --config "$cfg" --out "$out/profile"
bun tools/pocket.ts compile --config "$cfg" --project-root "$PWD" --outdir "$out" --output "$out/app.pkb"
cd "$project"
idf.py -B "$out/idf" -D SDKCONFIG="$out/sdkconfig" -D POCKET_GENERATED="$out" build
