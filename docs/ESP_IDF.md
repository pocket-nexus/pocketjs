# ESP-IDF component maintenance

**One program archive contains the canonical runtime, software renderer and
PPA factory.** Components under `platforms/esp-idf` supply platform
allocation, the generated QuickJS guest, display transport and an optional
owner task. ESP32-P4 can register PPA; S3, C3 and C6 use the software renderer.

| Component | Dependencies |
| --- | --- |
| `pocket_runtime` | IDF heap/log; one Rust archive |
| `pocket_guest_quickjs` | runtime and espressif/quickjs-ng 0.14.0 |
| `pocket_display_esp_lcd` | runtime and esp_lcd SPI/I80 transport |
| `pocket_display_esp_dpi` | runtime, esp_driver_dma and esp_driver_ppa: a picture in a MIPI-DSI framebuffer |
| `pocket_render_esp_ppa` | runtime and esp_driver_ppa |
| `pocket_input_touch` | One esp_lcd_touch contact with logical coordinate scaling |
| `pocket_input_gpio` | GPIO and ADC button masks with debounce |
| `pocket_runner` | runtime, FreeRTOS and esp_timer |

Only the runner creates a task. Only the PPA component includes accelerator
headers. Package admission and UI state remain in runtime crates.

**The M5Stack board targets live in pocket-nexus/pocket-targets**
(`@pocketjs/targets`). Its `pocket_app` component
(`kits/esp-idf/components/pocket_app`) composes these components for the Tab5,
CoreP4X, StopWatch, StickS3 and AtomS3, and builds against the source release
of the installed `@pocketjs/framework` version or the checkout `POCKETJS_ROOT`
names. On the Tab5 (`targets/m5stack-tab5/host/main.c`) the DPI display turns
a landscape picture 90 degrees onto a portrait panel with the PPA and moves
retained pixels for content that only scrolled
(`POCKET_DISPLAY_RETAINED_MOVE`), from the shown framebuffer when it has two
(`POCKET_DISPLAY_SHOWN_COPY`); two PPA renderers, one per core, split every
strip (`pocketjs_esp32p4_ppa_lanes`). While those copies run, the coordinator
visits first the strips that repaint none of the copied pixels: a strip that
does has to wait for its copy.

## Native archive identity

The runtime component owns:

```text
pocket_runtime/lib/<target>/libpocket_idf_runtime.a
pocket_runtime/lib/<target>/build-receipt.json
pocket_runtime/lib/<target>/fast-raster/libpocket_idf_runtime.a
pocket_runtime/lib/<target>/fast-raster/build-receipt.json
```

**`POCKETJS_FAST_RASTER=ON` links the second archive of the target**, whose
software rasterizer has the kernels of `POCKET_RASTER_FAST`. The firmware picks
the quality with `pocket_runtime_config.raster_quality`. Without the option
`pocket_runtime_create` writes the reason to the ESP log and returns `NULL` for
`POCKET_RASTER_FAST`.

`programs/esp-idf/archive` composes `pocket-archive` (`programs/sdk/archive`) and
`pocket-render-esp-ppa` with its C factory feature. The generic SDK archive has
no platform driver dependency. Both compositions use one allocator and panic
handler backed by the six `pocket_host_*` hooks in `pocket_runtime/src/hooks.c`.

```sh
bun tools/packaging/esp-idf/native.ts --target esp32p4 --archiver /path/to/llvm-ar
bun tools/packaging/esp-idf/native.ts --target esp32s3 --cargo /path/to/xtensa-rust/bin/cargo
bun tools/packaging/esp-idf/native.ts --target esp32c3
bun tools/packaging/esp-idf/native.ts --target esp32c6
bun tools/packaging/esp-idf/stage.ts --output /path/to/staged-components
```

The script uses the supplied toolchain and builds both archives of the target.
Compiler commits are pinned in
`tools/build/toolchains/esp-idf/compiler-pins.json`. Receipts record compiler,
target, features, build policy, source digest, archive digest, byte size and P4
archiver identity.
Release staging verifies these fields before copying files. Vendoring discovers local path dependencies and expands workspace inheritance.
`cargo vendor` includes registry dependencies; the staged workspace builds with
network access disabled and an empty Cargo home. No crate allowlist controls
the source closure. A component release advertises the targets whose verified
archives it contains; staging fails for a target with one of its two archives.

`POCKETJS_RUST_FROM_SOURCE=ON` enables development builds. RISC-V runs a locked
`cargo build --no-default-features`; S3 adds `-Zbuild-std=core,alloc`, and
`POCKETJS_FAST_RASTER=ON` adds `--features fast-raster`.
`POCKETJS_CARGO` selects Cargo and its adjacent rustc. `POCKET_RUNTIME_ARCHIVE`
selects an existing prepared archive when source builds are disabled;
`POCKETJS_FAST_RASTER` has no effect on it.

**P4 archive preparation removes Rust-bundled soft-float compiler-rt C members.**
ESP-IDF supplies their symbols through ROM or libgcc under its `ilp32f` ABI.
The preparation rules participate in receipt identity.

## Package and host contract boundaries

The product owns `pocket.host.config.ts`, which names the `pocket-host/2` host
contract by path and holds the application in its `app` section. **The runtime admits a package whose plan the exported facts
satisfy**; the host contract hash records which host contract the package was
compiled against. `pocket host export --config <file> --out <directory>` writes
`pocket_profile.h`, `pocket_profile.rs` and the stamped `pocket.host.json`.
These are build outputs, not checked-in platform definitions.

`pocketjs_compile_app(TARGET <target> NAME <name> [HOST_CONFIG <file>]
[PROJECT_ROOT <directory>] [PROFILE_EXPORT_DIR <directory>]
[COMPILER_RECEIPT <file>] [DEPENDS …])` compiles the host config's `app`
section for its one host (`pocket compile --config`) and exports the program's
host contract. `PROJECT_ROOT` defaults to the config's directory.
`pocketjs_profile_header(TARGET <target> NAME <name>)` exports the host contract
without compiling an application. Both invoke the Pocket CLI and record imported
host config modules and host contracts in depfiles. All three CMake helpers accept
`HOST_CONFIG`; its default is the IDF project root's
`pocket.host.config.ts`.

`pocketjs_embed_bundle(TARGET <target> NAME <name> BUNDLE <file>
PROFILE_EXPORT_DIR <directory>)` consumes prebuilt artifacts using Python.
This path requires Python, the bundle and exported artifacts; it does not
require Bun, the Pocket CLI or the TypeScript host config modules. `PROFILE_EXPORT_DIR`
defaults to `<current-binary-directory>/pocketjs/<name>/profile`; export there
before configuring an offline build. Missing exports produce a command naming
the required host config and output directory.

The Python helper reads the exported `pocket.host.json`, requires its
`hostAbi` stamp to equal the bundle's binding generation and admits the
bundle's host-input section by the facts: raster density, animation class, rate
against the cadences, viewport, presentation and capabilities. A host contract
with another id and the same facts admits the bundle. The generated
`pocketjs_bundle_<name>.h` supplies the bundle's storage and admitted
application geometry; the program includes `pocket_profile.h` and points
`pocket_runtime_config.profile` at `pocket_profile.facts`. **The runtime admits
the bundle against that `pocket_profile_facts` record and reads no JSON**; the
exported `pocket.host.json` is a build input to the Python helper. The CMake helpers add the
`pocket_runtime` include directory, which holds the `pocket_runtime.h` that
`pocket_profile.h` includes.

The runtime admits bundle bytes through the shared Rust package loader,
checks the binding generation and plan, installs assets and initializes the
guest. Generated guest
bindings publish metadata, dispatch UI operations and pack frame inputs.
The removed C package parser and UI dispatcher have no independent admission
or binding path.

`tools/driver-contracts.ts` generates public C/Rust driver/runtime ABI records.
`tools/packaging/esp-idf/contracts.ts` generates bundle wire constants and
the Python host contract hash field names, `PROFILE_HASH_FIELDS`. Both
generators support `--check`. TS, Rust and Python readers consume
`tests/fixtures/bundles/corpus`.

## QuickJS source preparation

**The immutable package path checks an exact official source digest.**
The espressif/quickjs-ng 0.14.0 source used by the component is at
[Espressif commit 0d0b99456ce9112f4ac4838927ba837949359f9b](https://github.com/espressif/esp-iot-solution/tree/0d0b99456ce9112f4ac4838927ba837949359f9b/components/quickjs-ng).
Its `quickjs-ng/quickjs.c` SHA-256 is
`36128da188cb236ffd029dd3c672ff8f85e5a196a9211e267a515c8efc1ab52c`.
`pocket_guest_quickjs/tools/prepare_quickjs.py` checks this digest and adds
immutable checks for reverse and species-created write destinations in a
build-directory copy. Managed component sources remain untouched. Dependency
upgrades require reviewing the patch and passing immutable-buffer regressions.

The generated guest borrows PAK bytes for this verified immutable profile.
Package storage remains live until guest shutdown. The platform wrapper
supplies heap/stack limits, cancellation and promise rejection reporting.
Guest errors fail the runtime; renderer/display errors drain submitted work
before returning and invalidate presentation history.

## Presentation and task ownership

The SPI/I80 display adapter reserves one or two full-width RGB565 strips under
the configured pixel budget. Two buffers let the coordinator render a strip
while the previous DMA transfer reads the other buffer. Partial damage expands
to full-width rows, and the renderer repaints those rows and no other pixels.
Staged presentation with `column_alignment` flushes windows instead: damage
expands to that many columns, and a transfer carries one window's columns.
Per-panel identity retains damage history; invalidate its generation after
reset or external writes.

**Display wait is terminal on success and returned failure.** The adapter
counts the panel IO's `on_color_trans_done` callbacks and blocks until the
waited buffer's own transfers have completed, while the other buffer's
transfer keeps streaming. A wait longer than 1000 ms returns
`POCKET_STATUS_FAILED` and keeps the buffer reserved until its transfer lands.
Invalidation, destruction and submission errors use IDF's synchronous
parameter transaction to drain all color transfers; a failure to establish
that drain is fatal because DMA storage cannot be released. The driver does
not implement RGB/MIPI framebuffer output.

PPA preserves opaque fill, A8 glyph coverage, white-alpha batching and RGB565
SRM. Unsupported operations and transactions the IDF driver rejects fall back
to software before hardware writes. A strip whose address or byte length is
not a multiple of the DMA cache line (`esp_cache_get_alignment`, 64 bytes on
P4) renders in software. A8 payload storage has its own configured budget.

The optional runner uses `pocket_tick_schedule` for deadlines and skipped ticks.
Stop interrupts the guest, wakes the task and joins it. A timeout retains the
runner and its contexts. After a successful join, destroy runtime, guest,
renderer/device and display in that order.

## Validation

```sh
bun tools/driver-contracts.ts --check
bun tools/packaging/esp-idf/contracts.ts --check
bun tools/packaging/esp-idf/host-tests.ts
bun test tests/idf-embed.test.ts tests/idf-incremental.test.ts tests/idf-release.test.ts tests/idf-bundle-corpus.test.ts tests/idf-input.test.ts
cargo test --locked --manifest-path Cargo.toml -p pocket-render-esp-ppa --features cabi
```

`POCKETJS_QUICKJS_SOURCE` selects another copy of the exact pinned source.
Host regressions compile the generated guest, platform wrapper and single Rust
archive. Tests cover bundle admission, immutable writes, promise rejection,
allocator failure, two pending display buffers, per-buffer and reverse waits,
DMA drain after submission failure, the bounded wait timeout and old RGB565
pixel/strip parity.

The smoke and runner examples use a transfer-hash sink; they do not initialize
panel hardware. Real panel validation must supply board setup and compare pixels
against the software reference. Final device acceptance covers P4 acceleration,
S3 software output, strip budgets, panel resets, task cadence, stop/join and
steady-state heap use. Keep UART output, maps, hashes and receipts in ignored
`.pocket-build/validation/<task>/<run>/` or an artifact store. No device run is
implied by a host test or firmware link result.
