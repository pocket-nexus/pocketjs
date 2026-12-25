# @pocketjs/cli

The PocketJS CLI resolves a framework, compiles applications against host
contracts, runs program-owned native build recipes and installs pinned
toolchains. It also scaffolds applications and ESP-IDF products.

**The CLI requires Bun 1.2 or later.** It launches the framework's scripts
with its own Bun executable. Installing the package through npm still
requires Bun to run `pocket`.

```sh
bun add -g @pocketjs/cli
# npm install -g @pocketjs/cli
bunx @pocketjs/cli show
```

## Compile an application

```sh
pocket create my-app --target psp --framework solid
cd my-app
bun install
bun run check
bun run compile
```

Outside a framework checkout this creates a standalone project with
`pocket.host.config.ts`, `main.tsx`, `app.tsx`, `package.json`, `tsconfig.json`, a
README and `.gitignore`. Inside a checkout it creates the application files under
`apps/<name>/`. `pocket create` defaults to SolidJS (`solid`). Other frameworks
(Vue Vapor, Octane, Svelte, React, Effect UI, Angular) target
`@pocketjs/framework/adapter`.
Application scaffold targets are `psp`, `vita`, `web-app` and `esp-idf`.

**The application is the `app` section of `pocket.host.config.ts`.** `host`
names the host the application builds for, as a built-in host ID or the path of
a `pocket.host.json`; `hosts` names several.

```ts
// pocket.host.config.ts
import { defineHostConfig } from "@pocketjs/framework/host-config";

export default defineHostConfig({
  host: "psp",
  app: {
    id: "dev.example.my.app",
    title: "My App",
    version: "0.1.0",
    entry: "main.tsx",
    output: "my-app-main",
    framework: "solid",
    viewport: { logical: [480, 272], presentation: "integer-fit" },
    features: ["text.glyphs.baked", "input.buttons"],
  },
});
```

**`compile` produces one application bundle (`.pkb`) for one host contract.**
It reads the nearest `pocket.host.config.ts` (or `--config FILE`;
`--host-config` is an alias), validates the `app` section and TypeScript,
resolves the viewport and features against the selected host contract, and
records that host contract's hash in the bundle header. The identity section
carries the application's id, title and output name. An `--output` name ending
in `.pocket` is an error. The scaffold's
`build` package script is an alias for `pocket compile`.

```sh
pocket check
pocket compile --output dist/app.pkb
pocket compile --config apps/my-app/pocket.host.config.ts --target vita \
  --output dist/app.pkb --depfile dist/app.d
```

For an application with `app.aot: true`, `pocket compile --aot --out dist/aot`
generates MicroTS Rust modules, fonts, images, an include file and dependency
metadata. It runs no Cargo build and emits neither JavaScript nor a bundle.

## Preview an application

```sh
pocket dev
pocket dev --target vita --open
```

**`pocket dev` runs the application in a browser page at the selected host's
viewport.** It compiles the `app` section as `pocket compile` does, serves the
bundle from `127.0.0.1` (the first free port from 8130 to 8139, or `--port N`) and watches
the files the compile read. A saved change compiles the application again and
restarts it in a new iframe; a compile error or a guest exception shows in the
page and in the terminal. The scaffold's `dev` package script runs it.

## Host contracts and program builds

**`--target` means a host ID or the path of a `pocket.host.json` file.** A
host contract stamped with another binding generation is rejected. Selection
uses an explicit target, then `POCKET_TARGET`, then the single host contract in
the nearest `pocket.host.config.ts`. A host config with several host contracts
requires a host ID, and `check` and `compile` accept only a host the config
lists.

```ts
// pocket.host.config.ts
import { defineHostConfig, cargo } from "@pocketjs/framework/host-config";

export default defineHostConfig({
  host: "./pocket.host.json",
  build: {
    hosts: ["darwin-arm64", "linux-x64"],
    steps: cargo({ manifest: "native/Cargo.toml", package: "my-runtime" }),
  },
});
```

```sh
pocket build --config pocket.host.config.ts --out dist/profile
pocket host export --config pocket.host.config.ts --out dist/profile
```

**`build` executes the program's native recipe and accepts compiled inputs.**
`--bundle` supplies a compiled bundle; `--aot-dir` supplies generated Rust
sources. `--pocket` was removed; `build` and `pack` answer it with one line
naming `--bundle`.
The executor verifies that the input was compiled for the selected host contract and
binding generation, and the input checksums, before invoking native tools. It copies the admitted inputs into the output
directory so a source edit cannot change an active build.

The command reads a host config; `--target` selects one of its host IDs.
Recipes use `cargo`, `cmake`, `make` or `compilerOnly` helpers. A host config
containing only `{ host }` exports the host contract and leaves native
compilation to the external build system. **An application's host config
without `build` builds a built-in host with that host's stock program**: from
the application's directory, `pocket build --target psp` compiles the `app`
section and passes the bundle (or the AOT sources) to `programs/psp`.

`host export` writes `pocket_profile.h` and `pocket_profile.rs`, holding the
facts the program admits bundles against and the host contract hash, and
`pocket.host.json`, the host contract with its `hostAbi` stamp. `host fetch
--target <id> --out <file>` downloads the host contract a PocketJS release
publishes for a runtime.
The C header exposes typed display geometry, logical viewport choices,
auxiliary and dynamic viewport data, cadences, and presentation and capability
names.
`--depfile` records imported host config, host contract and exporter inputs.

Application settings, including `app.framework` and `app.theme`, belong in the
`app` section of the host config. The host contract declares display geometry,
capabilities and tick rate. The host config also declares a program's build
recipe. An installable-application manifest belongs to `pocket-nexus/pocket-shell`.

## Native programs and repacking

**Each shipped program has a host config under `programs/`.** From the
checkout root, `--target` locates that program's host config. Inside a
product directory, the nearest host config owns the build. `--config`
selects a host config without consulting the catalog.

```sh
pocket compile --target psp --output dist/app.pkb
pocket build --target psp --bundle dist/app.pkb --out dist/psp

pocket compile --target psp-runtime --output dist/game.pkb
pocket build --target psp --generic --out dist/psp-runtime
pocket pack --target psp --bundle dist/game.pkb --runtime dist/psp-runtime \
  --author "Example Studio" --output dist/game.zip
```

**The generic PSP and 3DS programs use `psp-runtime` and `3ds-runtime`.**
The PSP program has no compiled offload worker; the 3DS program has no
application-specific offload or media worker. Those capabilities are absent
from these host contracts. Bundles compiled for the full `psp` host
contract, or for a product's own 3DS host contract, need the corresponding
native program build.

`build-receipt.json` records the selected host contract hash, binding generation,
input identity, toolchain digest, native commands and artifact checksums.
A failed command writes a failed receipt. `--deploy` invokes a host config's
deploy hook after the artifact check; an absent hook is an error.
`pack` uses `genericRuntime.repack` and checks the runtime's own
`runtime.json` before writing the installation package, then admits the bundle
by the runtime's `pocket.host.json`. When `--bundle` is omitted in an
application directory, `pack` compiles the `app` section into a `.pkb` bundle
before packing. The default runtime comes from the target's `genericRuntime.runtimeDirectory`,
its `genericRuntime.release` manifest, or the framework release; `--runtime`
supplies a local build. `--deploy` invokes `genericRuntime.deploy` after
packaging and forwards arguments after `--`. Identity defaults to the
compiled application's id, title and version and the bundle's icon section
(`app.icon`). The author is `--author`, the `app.author` of the application's host
config when `pack` runs in its directory, or `Unspecified`.

## External board and host targets

**An external board package exports a `defineHostTarget()` value that
applications import into `hosts` in `pocket.host.config.ts`.** PocketJS
retains no dependency on board repositories.

```ts
// External target package (e.g. @pocketjs/targets/m5stack-tab5)
import { defineHostTarget } from "@pocketjs/framework/host-config";

export const m5stackTab5 = defineHostTarget({
  host: "./pocket.host.json",
  root: import.meta.dir,
  title: "M5Stack Tab5 (ESP32-P4)",
  genericRuntime: {
    release: { manifestUrl: "https://example.invalid/pocket-runtime-release.json" },
    repack: repackTab5,
    extension: ".bin",
    deploy: flashTab5,
  },
});
```

```ts
// Application pocket.host.config.ts
import { defineHostConfig } from "@pocketjs/framework/host-config";
import { m5stackTab5 } from "@pocketjs/targets/m5stack-tab5";

export default defineHostConfig({
  hosts: ["psp", m5stackTab5],
  app: { /* ... */ },
});
```

```sh
pocket +m5stack-tab5 check
pocket +m5stack-tab5 pack --deploy -- --app-only
```

External runtime releases use the `pocket-runtime-release/1` manifest format
produced by `prepareRuntimeRelease()` from `@pocketjs/framework/runtime-release`.
`pocket pack` and `pocket host fetch --manifest-url` check binding generation,
`profileHash`, archive SHA-256 and per-file hashes without coupling the board
repository's version to `@pocketjs/framework`. Pure repack modules import
`@pocketjs/framework/repack`, which uses Web-platform APIs with no Node or Bun
dependencies.

The toolchain definitions live under `tools/build/toolchains/`.
`pocket-toolchain/2` installs only declared components. Targets that require
an external SDK report that prerequisite through their native builder;
an empty install manifest does not prove the SDK is installed.

## ESP-IDF products

```sh
pocket create my-product --target esp-idf
cd my-product
bun install
bun run check
bun run compile
bun run host:export
```

The generated product contains:

```text
pocket.host.json        host contract, host ID product-my-product
pocket.host.config.ts   host config: that host contract and the app section;
                        native build belongs to ESP-IDF
app/main.tsx            mount entry
app/app.tsx             component
```

The starting host contract declares a 320×240 native viewport, cadences 60 and
30, buttons and baked glyphs. Standalone scripts compile
`dist/my-product.pkb`, and `bun run host:export` exports the host contract
to `dist/profile/`. The README contains `pocketjs_compile_app`
with `HOST_CONFIG`, and `pocketjs_embed_bundle` with
`PROFILE_EXPORT_DIR` for builds that consume a prebuilt bundle without Bun.

## Framework and toolchain resolution

`POCKETJS_FRAMEWORK_ROOT` selects a framework directory. Otherwise the CLI
walks up from the current directory and uses the nearest framework checkout
or `node_modules/@pocketjs/framework`. A framework is identified by its
`package.json` field `pocketjs.protocol`, so fork packages can use another
name. The CLI requires a matching protocol. `pocket show --json` reports
resolution and toolchain state; `pocket --version` prints both versions.

```sh
pocket show
pocket target list
pocket target add psp
pocket target remove psp
```

The framework owns built-in toolchain pins; a host config can own another
toolchain manifest under `build.toolchain`. `target add` without IDs installs
that declared toolchain. A host config without `build` needs no toolchain
installation through the CLI. `target list --check` checks the host config's
declared toolchain and requires a host config.

**Toolchain IDs are separate from host IDs.** For example,
the toolchain catalog uses `3ds`, while `pocket compile --target 3ds-runtime`
selects the host contract. The `3ds` catalog entry has no installable
toolchain manifest. The cache root is `POCKET_NEXUS_CACHE_DIR`,
`$XDG_CACHE_HOME/pocket-nexus` or `~/.cache/pocket-nexus`, in that order.

For an external C consumer, `pocket sdk export --triple <rust-target> --out
dist/sdk` downloads and verifies a release archive, generated headers and CMake metadata.
`--fast-raster` selects the archive with the software rasterizer's `POCKET_RASTER_FAST` kernels.
`pocket sdk build` compiles a candidate from a source checkout; `pocket sdk export --cargo` creates a Cargo program template.
`pocket sdk verify --dir dist/sdk` verifies the export. `pocket host export`
supplies the program-specific identity alongside this SDK.

## Host-development scripts

These commands require a source checkout or `POCKETJS_FRAMEWORK_ROOT` and run
from the resolved framework root:

```sh
pocket psp hero
pocket vita hero
pocket hw hero
pocket psplink
pocket devtools hero
pocket tape replay …
pocket play vita hero
```

Arguments go to the corresponding `tools/<command>.ts` script. See the
[CLI reference](https://pocketjs.pocket.nexus/docs/cli/) for command options,
host config examples and installation states, and the
[repository](https://github.com/pocket-nexus/pocketjs) for host scripts.

The old `tools/psp.ts` and `tools/vita.ts` application-building
CLI routes are deprecated compatibility entry points. New native builds use
`pocket build` with a compiled bundle; its recipes do not invoke the
application compiler.
