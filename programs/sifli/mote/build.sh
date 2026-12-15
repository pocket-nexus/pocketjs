#!/usr/bin/env bash
# Activate the SiFli SDK first. POCKET_MOTE_ROOT names the companion checkout.
set -eo pipefail
cd "$(dirname "$0")/../../.."
export POCKETJS_ROOT=$PWD
POCKET_MOTE_ROOT="$(cd "${POCKET_MOTE_ROOT:-../pocket-mote}" && pwd)"
export POCKET_MOTE_ROOT
if [[ ! -f "$POCKET_MOTE_ROOT/runtime/mote_asset.h" ]]; then
  echo "Set POCKET_MOTE_ROOT to a pocket-mote checkout with binary scene support" >&2
  exit 1
fi
export SIFLI_SDK_BOARD_SEARCH_PATH="$POCKET_MOTE_ROOT/ports/sifli/boards"
: "${SIFLI_SDK:?Source the SiFli SDK export.sh before building}"
project=$PWD/programs/sifli/mote
out=$PWD/.pocket-build/mote-sf57
export POCKET_PROFILE_EXPORT_DIR="$out/profile"
export POCKET_BUNDLE="$out/app.pkb"
export POCKETJS_MINIFY=1
POCKETJS_QUICKJS_SOURCE="$(bun -e '
  import { ensureQuickJsSource } from "./tools/quickjs-bytecode.ts";
  import { ESP_IDF_QUICKJS_NG_0_14_0 } from "./contracts/spec/quickjs-bytecode.ts";
  process.stdout.write(ensureQuickJsSource(ESP_IDF_QUICKJS_NG_0_14_0).directory)
')"
export POCKETJS_QUICKJS_SOURCE
test -f "$POCKETJS_QUICKJS_SOURCE/quickjs.h"
cfg=$project/pocket.host.config.ts
bun tools/pocket.ts host export --config "$cfg" --out "$POCKET_PROFILE_EXPORT_DIR"
bun tools/pocket.ts compile --config "$cfg" --project-root "$PWD" --outdir "$out" --output "$POCKET_BUNDLE"
target=thumbv8m.main-none-eabihf
CARGO_TARGET_DIR="$out/cargo" CARGO_PROFILE_RELEASE_PANIC=abort cargo build --release --locked \
  --no-default-features --target "$target" --manifest-path programs/sifli/archive/Cargo.toml
export POCKET_RUNTIME_ARCHIVE="$out/cargo/$target/release/libpocket_sifli_runtime.a"
cd "$project/project"
scons --board=sf32lb57ey_mosaicox_n16r8-qspi -j8 "$@"
