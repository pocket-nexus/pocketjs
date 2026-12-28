# Build pipeline

**The build accepts TypeScript application sources.** The pipeline below
emits JavaScript bundles and asset packs for guest applications. For Solid TSX
and Vue SFC generation into Rust, including compiled TypeScript models, see
[TypeScript and native code](/docs/microts-boundaries/). The
[TypeScript support reference](/docs/typescript-support/) compares ordinary
application code, AOT views and compiled model bodies; the rules for one mode
do not define the source subset for another.

This page describes the low-level bundle/style/font/pak compiler. Application
builds resolve the `app` section of `pocket.host.config.ts` against a host
contract `pocket.host.json` through `pocket check` or `pocket compile`
([CLI](/docs/cli/#check-and-compile)) before this pipeline runs. The resulting
build plan contains the selected viewport, features, `profileHash` and
application options, and is the compiler's input:
`tools/build.ts --plan=<plan.json> --project-root=<dir> --outdir=<dir>
[--config=<pocket.host.config.ts>]`. See
[Platform contracts](/docs/platform-contracts/) for the plan fields.

**A guest build compiles the model's TypeScript as written**, whatever
`app.aot` and `app.model` select for native builds. One rewrite precedes the
JSX transformation: the `async` functions of a module that imports a frame wait
become generators, and the frame loop resumes them
(`framework/compiler/task-transform.ts`), so Promise microtasks do not schedule
them.

In a Solid build, an extensionless relative import that matches `app.ts` and
`app.tsx` names `app.ts`, as in TypeScript's resolution.

**The AOT frontends read no file to find application settings.** Before a
compile, the build driver registers each application's `aot`, `model`,
`recursionLimit`, `framework`, entry, theme and tick rate with
`registerApplication` (`microts/compiler/aot-model-config.ts`), keyed by the
real path of the application directory; the frontends look up the nearest
registered directory above a source file. `tools/build.ts --plan
--config=<file>` registers the config's `app` section and **rejects a plan
whose model settings differ from it**; without `--config`, it registers the
plan's settings for the entry's directory. **A guest build analyzes a view only
to preview a model that exists as a `.d.ts` declaration**
(`microts/compiler/aot-previews.ts`); the preview supplies default values, and
its class literals bake with the theme and tick rate of the build's style table.
`pocket compile` produces a bundle (`.pkb`) by default.
`pocket compile --aot --out <directory>` generates Rust application code,
font/image data and a dependency manifest for the program to compile. It does
not invoke the native toolchain. See [TypeScript models to Rust](/docs/microts-model/).
Admission and generation commands for both paths are listed in
[Checking an application](/docs/typescript-support/#checking-an-application).

**Application compilation and program compilation have separate commands.**
`pocket compile --target <id|pocket.host.json> --output <file>` resolves the
`app` section of the nearest `pocket.host.config.ts` against that host
contract, writes `.pocket/<target>/plan.json`, then writes the plan, JS and
assets to one bundle. The target must be a host
the config lists; without `--target`, a config with one host selects it.
`--config <file>` selects another host config.

**`pocket build` consumes compiled application inputs and the program's host
config, `pocket.host.config.ts`.** `--bundle` provides a compiled bundle;
`--aot-dir` provides the generated source directory; run from an
application's directory without either, it compiles the application first.
The executor verifies
the host contract's `profileHash` and binding generation, snapshots the
admitted files, then runs Cargo, CMake, Make or the program's native hook.
`build-receipt.json` records the input and artifact hashes. A host config
without `build` exports `pocket_profile.h` and leaves native compilation to
its external build system.

The lower-level compiler can still turn one entry into two files directly:

```sh
bun tools/build.ts hero
```

produces `dist/hero.js` (the bundle) and `dist/hero.pak` (styles, font
atlases, and images packed into a single binary container). This direct command
uses the default density-1 development contract. **It reads the host config
nearest the entry for the application's framework, theme and worker**, and
registers its model settings. A build from a plan is target-specific: PSP and
Vita compile from the same source and logical layout,
but Vita receives density-2 atlases/assets plus an embedded target/HostOps-ABI
handshake. Do not copy one target's pair into another target's native package.

Solid is the default framework. Vue Vapor and Octane build beside the Solid
artifacts by adding a suffix:

```sh
bun tools/build.ts hero-main --framework=vue-vapor
# -> dist/hero-main.vue-vapor.js + dist/hero-main.vue-vapor.pak
bun tools/build.ts hero-main --framework=octane
# -> dist/hero-main.octane.js + dist/hero-main.octane.pak
```

The build is **two passes over the same module graph**. Pass 1 transforms every
reachable source file and, in the same traversal, *collects* the class strings
and text codepoints the app uses — so styles and fonts compile for that set
alone. Pass 2 bundles, reusing the cached pass‑1 output. This page walks
through both.

## Invoking the low-level compiler

The one required argument is the app to build. It can be a path or a bare name:

```sh
bun tools/build.ts apps/hero/app.tsx     # explicit path
bun tools/build.ts hero                    # bare name -> apps/hero/app.tsx
bun tools/build.ts hero-main               # the mounted entry (apps/hero/main.tsx)
```

A bare name resolves against `apps/`: `hero` finds `apps/hero/app.tsx`, and a
name ending in `-main` finds `apps/hero/main.tsx`.

An ESP-IDF product names its host contract and its application in the
firmware's host config, `pocket.host.config.ts`. Compile the application and
export the program's trusted host contract from that host config:

```sh
pocket compile --config pocket.host.config.ts --output dist/app.pkb
pocket host export --config pocket.host.config.ts --out profile-export
```

The bundle carries its `profileHash`, JSON plan and a fixed-width binary
`hostInputs` section. The Python embedding tool admits those inputs against
the facts in `profile-export/pocket.host.json`; the program compiles
`profile-export/pocket_profile.h`. **The bundle and program must have the
same binding generation, and the program's facts must satisfy the bundle's
plan.**

IDF's `pocketjs_compile_app` and `pocketjs_profile_header` invoke these CLI
operations and track imported modules in depfiles. Their `HOST_CONFIG`
parameter defaults to the firmware root's `pocket.host.config.ts`.
`pocketjs_embed_bundle(... PROFILE_EXPORT_DIR <directory>)` consumes an
existing bundle, header and exported `pocket.host.json` with Python; it
requires no Bun or CLI.
See [ESP-IDF](/docs/esp-idf/#embed-an-application).

| Flag | Effect |
|---|---|
| `--framework=solid\|vue-vapor\|octane` | Select the framework for this low-level build; the default is the nearest host config's `app.framework`, then Solid. A plan build uses the plan's framework. |
| `--extra-chars=<string>` | Force these codepoints into **every** baked atlas, on top of the collected charset and ASCII. |
| `--density=N` | Raster samples per logical pixel for this build — an integer 1 through 255, default 1. A resolved plan owns the density, so passing both is an error. |
| `--hz=N` | Bake this virtual tick rate into the bundle — an integer 1 through 240, default 60. The host must drive the surface at the same rate; a bundle whose baked rate differs from the host's `ui.__tickHz` throws before it mounts. |
| `--layer=<module>` | Add a system layer ([`@pocketjs/framework/system-layers`](/docs/api/#pocketjsframeworksystem-layers)). Pass 1 walks the module; pass 2 imports it ahead of the entry. The flag repeats, and the layers import in the order given. |
| `--font-regular=<path>` | Bake the regular slots from this TTF or OTF instead of Inter Regular. The flag serves an entry with no app config: a plan or the nearest host config names the faces with [`app.fonts`](/docs/app-config/#appfonts), and passing a flag with either is an error. |
| `--font-bold=<path>` | The same for the bold slots and Inter Bold. |
| `--font-mono=<path>` | The same for the `font-mono` slots and JetBrains Mono. |

```sh
bun tools/build.ts settings --extra-chars="←→↑↓✓✕"
```

### Output naming

The output name is derived from the entry path, and both artifacts share it:

| Entry | `dist/` outputs | Notes |
|---|---|---|
| `apps/hero/app.tsx` | `hero.js`, `hero.pak` | the app component |
| `apps/hero/main.tsx` | `hero-main.js`, `hero-main.pak` | the mounted entry — calls `mount()` |
| `foo/bar.tsx` | `bar.js`, `bar.pak` | non‑demo path: basename |
| `--framework=vue-vapor` | `<name>.vue-vapor.js`, `<name>.vue-vapor.pak` | Vue Vapor artifacts coexist with Solid artifacts |
| `--framework=octane` | `<name>.octane.js`, `<name>.octane.pak` | Octane artifacts coexist with the other two |

A demo has `app.tsx` (the exported UI) and `main.tsx` (a tiny file that
imports the app and mounts it). You build `hero-main` when you want a
runnable, self‑mounting bundle; you build `hero` to bundle the component on its
own. See [Components](/docs/components/) and [App shell](/docs/app-shell/) for
what those entries contain.

## Pass 1 — transform & collect

Pass 1 starts at the entry file and walks its import graph. For each `.tsx`/`.ts`
module it calls `transformFile(path, src)`, which runs Babel and, in the *same*
AST traversal, harvests two things the later stages need.

### The JSX transform

The selected framework owns the JSX transform:

```ts
// Solid
[solidPreset, { generate: "universal", moduleName: RENDERER_SOLID_PATH }]

// Vue Vapor
transformVueJsxVapor(source, path)

// Octane
octaneCompile(source, path, { mode: "client", renderer: OCTANE_RENDERER_DESCRIPTOR })
```

Solid compiles JSX into calls against `framework/src/renderer-solid.ts`. Vue Vapor
compiles JSX with `vue-jsx-vapor` and bundles against `framework/src/renderer-vue-vapor.ts`
plus the small DOM facade needed by Vue's Vapor helpers. Octane runs the
collector pass over the pristine source first, then hands the same source to
the Octane universal compiler, which lowers JSX and hooks to static host plans
plus dynamic slots against the "pocket" renderer descriptor — the compiled
output's runtime imports retarget to `@pocketjs/framework/octane/renderer`
(`framework/src/renderer-octane.ts`), whose driver maps host command batches
onto the native `ui.*` tree with no DOM shim. `@babel/preset-typescript`
still strips types in every case, and the same collector/lints run before JSX is
lowered.

Package imports are framework-aware during both pass 1 and pass 2. For example,
`@pocketjs/framework/components` resolves to `framework/src/components.ts` for Solid,
`framework/src/components-vue-vapor.ts` for Vue Vapor, and
`framework/src/components-octane.tsx` for Octane. **One row per public subpath in
`framework/compiler/subpaths.ts` owns that mapping**, and both the compiler's import
resolution and the npm `exports` map in `package.json` are derived from it
(`bun run gen` regenerates the latter). `jsx-plugin.ts` reads the derived table; it
does not hold its own. A row's per-framework availability also fixes what pass 1
walks, so widening one changes class collection and therefore `styles.bin` bytes.
See [Frameworks](/docs/frameworks/) for the public contract.

**A bare import that resolves to `.ts` or `.tsx` source outside `node_modules`
is walked like a relative import.** That is a package linked from its source
tree, for example a product's guest modules linked into `node_modules`: the
compiler follows the link to the real path, and the package's class strings
and glyphs compile with the app's. A package installed under `node_modules`
ships built JavaScript and stays outside pass 1; pass 2 bundles it unchanged.

### What it collects

While the pristine AST is still in the author's shape (before the framework JSX
lowerer rewrites subtrees), a collector visitor records:

- **Candidate class strings** — every `StringLiteral` value, every
  `TemplateLiteral` quasi (the static chunks), and every `JSXText` run. It never
  regexes over quotes; it reads real AST nodes. It does *not* decide what is a
  class here — `tailwind.ts` does that later. A string like `"Loading…"` is
  collected as a candidate, fails to parse as a utility, and is dropped.
- **Text codepoints** — every codepoint of those same literals. This is the
  charset input for the font baker: if a character appears anywhere in a string,
  template chunk, or JSX text, its glyph gets baked.

### Build‑time lints

Some patterns can't work on the PSP or don't fit the build‑time styling model,
so the transform **throws with a code frame** rather than miscompiling:

| Lint | Why |
|---|---|
| `classList={…}` attribute | Not supported (v1). Use ternaries of full class literals. |
| `class={`a ${b}`}` (interpolated class) | Styles compile at build time; an interpolated fragment can't be resolved to a styleId. |
| `import { createResource, useTransition, startTransition } from "solid-js"` | The PSP QuickJS host has no scheduler — these can't run there. Use signals + `createEffect`, or [`animate()`](/docs/animation/). |
| HTML entities in JSX text (`&eacute;`) | The universal codegen emits raw text, so the entity would render literally. Write the actual character or a string expression. |

### The transform cache

Each transform result is cached in `transforms/` under the PocketJS cache root
(`POCKET_NEXUS_CACHE_DIR`, else `$XDG_CACHE_HOME/pocket-nexus`, else
`~/.cache/pocket-nexus`), keyed by a SHA‑256 of the file path and contents
**plus** the toolchain identity — the selected framework, the versions of the
JSX/compiler packages and of the Solid runtime, the renderer path, the compiler
sources, and an internal cache version. Checkouts, forks and installed
frameworks share the cache; a build writes nothing into the framework
directory. Bumping any dependency invalidates
the cache automatically. Because pass 2 loads through the *same* `transformFile`,
the expensive Babel work runs once per file per build and pass 2 gets it for
free.

The walker skips one path: the one ending in `/styles.generated.ts`. Its
literals **are** the compiled class names, so collecting them would feed the
compiler its own output. Every other generated module, such as a generated
asset registry, is ordinary app source whose literals pass 1 must see.

A pass‑1 summary line looks like:

```
PocketJS build: hero (/…/apps/hero/app.tsx, framework=solid)
  pass 1: 33 module(s), 415 candidate literal(s), 88 codepoint(s)
```

## Compile styles

The collected class strings go to `compileClasses()`. Each candidate literal
compiles to a **style record** if and only if *every* whitespace‑separated token
parses as a supported utility; otherwise the literal is ignored (it was
ordinary text). See [Styling](/docs/styling/) for the utility set.

Two literals that produce byte‑identical records share a single styleId, so
`class="p-2 bg-slate-700"` and `class="bg-slate-700 p-2"` cost one record. The
compiler emits:

- **`styles.bin`** — the encoded style table, packed into the pak as
  `ui:styles`. Any `app.theme.keyframes` / `app.theme.animation` entries referenced by
  an `animate-<name>` class are baked into it too, as frame-precise
  per-property segment timelines (the ANIM TABLE) — see
  [Animation → baked keyframe timelines](/docs/animation/#baked-keyframe-timelines).
- **The style module** — the framework imports `framework/src/styles.generated.ts`;
  in a build, the JSX plugin serves this build's module for that path from
  memory, and `tools/build.ts` writes a copy to `<outdir>/<output>.styles.ts`.
  It maps each source class literal to its styleId, plus the font‑slot metadata
  and record count:

```ts
// AUTO-GENERATED by PocketJS framework/compiler/tailwind.ts — DO NOT EDIT.
export const STYLE_IDS: Record<string, number> = {
  "flex flex-col gap-2 p-4 bg-slate-800": 0,
  "text-lg font-bold text-slate-100": 1,
  // …
};
export const STYLE_COUNT = 18;
export const FONT_SLOTS: Record<number, { px: number; bold: boolean }> = {
  2: { px: 16, bold: false },
  9: { px: 16, bold: true },
  // …
};
export const DEFAULT_FONT_SLOT = 2;
```

Two class literals produce a **hard compile error** instead of being dropped, even
though they otherwise parse: `rounded-full` on a literal that doesn't also pin
both `w-N` and `h-N` (the radius must be build‑time bakeable), and any `hover:`
variant (the PSP has no pointer — use `focus:`/`active:`).

```
  tailwind: 48 style record(s), 0 baked timeline(s), 48 literal(s) -> dist/hero.styles.ts
```

## Bake fonts

`bakeAtlases()` bakes one atlas per font slot referenced by the compiled styles
(`styles.usedFontSlots`, which always includes the 16px‑regular default slot).
A slot is a pinned (size, weight, family) triple chosen by the `text-*`,
`font-bold`, and `font-mono` utilities. The table lives in
`framework/compiler/tailwind.ts` and holds up to `MAX_FONT_SLOTS` = 64 entries;
slots 24–63 are the ones `app.fonts.slots` binds.
The assigned slots:

| Slots | Face | Sizes |
|---|---|---|
| 0–6 | Inter Regular | 12/14/16/18/20/24/36 px |
| 7–13 | Inter Bold | the same seven sizes |
| 14, 15 | Inter Regular / Bold | 54 px |
| 16–18 | JetBrains Mono Regular | 12/14/16 px |

A bold request under `font-mono` still lands on the mono slot for its size —
there is no bold mono face. The table names the default faces;
[`app.fonts`](/docs/app-config/#appfonts) in the host config replaces the
regular, bold and mono faces for the guest and the AOT build.

The charset baked into every slot is the union of:

- **ASCII 32–126, always** — so basic text never depends on the scan;
- the **codepoints collected in pass 1** (printable, excluding DEL);
- anything passed via **`--extra-chars`**.

Codepoints the font does not map are left out of the atlas. **On a target whose
host contract carries only `text.glyphs.baked`, a codepoint missing from the atlas
resolves to glyph 0 — a drawn hollow "tofu" box, also mapped from U+FFFD so it
has an advance.** A target that also advertises `text.glyphs.runtime`
(`macos-widget`, and `web-app` and every page that runs an application through
`programs/web/app-instance.js`) rasterizes the missing glyph from a system font and
reloads the atlas through `loadFontAtlas`, so tofu is what an app that accepts
arbitrary text gets on a baked-only target.

In a browser, `platforms/web/runtime-glyphs.js` does this inside the application's
realm. It keeps a copy of each atlas the guest loads. Before the core reads a
string (`setText`, `replaceText`, `measureText`, `wrapText`) it draws each
codepoint no atlas maps on a 2D canvas, in the browser's Japanese, Chinese and
Korean faces and then `sans-serif`, and appends the cell to **every loaded
slot**. The new glyph's em is the slot's cap height (the ink of its `H`) over
0.72, so it stands as tall beside the slot's Latin as it does in a CJK UI face;
a bold slot draws at weight 700; a slot whose baked coverage is only 0 and 255
(a bitmap face) gets cells thresholded at 120; a glyph wider than the slot's
cells widens every cell of that atlas. The grown atlases reach the core before
`measureText` and `wrapText` measure and before each tick, and layout
re-measures on the reload. The pixels are the browser's: Hiragino on macOS,
Yu Gothic or Meiryo on Windows, Noto Sans CJK on Android and ChromeOS.
`create({ runtimeGlyphs: false })` keeps the baked atlases unchanged, and
`glyphFamilies` names other CSS families. `glyphStats()` on the instance
reports the codepoints and cells added, the reloads and the milliseconds. Each atlas is horizontally
supersampled 8‑bit coverage cells plus proportional advances and a cmap, and is
packed into the pak as `ui:font.<slot>`.

The resolved target owns raster density. PSP bakes one coverage sample per
logical pixel; Vita bakes two while preserving the same logical font metrics,
so layout remains 480×272 and glyph edges use the full 960×544 framebuffer.

```
  font: slot 2 (16px) 99 glyphs, cell 16x20, coverage 16x20 @1x, 32488 bytes
  font: slot 9 (16px bold) 99 glyphs, cell 17x20, coverage 17x20 @1x, 34468 bytes
```

## Gather images

Any collected literal that looks like a filename ending in `.png` or `.svg` is
treated as an image reference (this is how `<Image src="logo.png" />` pulls its
asset in). For each name the build looks, in order, next to the app entry, then
in `assets/images/`, then in `assets/`:

- a **PNG** is decoded (8‑bit RGB/RGBA/grayscale, non‑interlaced — palette,
  16‑bit, and interlaced PNGs are rejected with a clear error);
- an **SVG** is rasterized;
- if nothing is found, a **32×32 checkerboard placeholder** is baked so the
  build still succeeds (with a warning).

Each image is packed as `ui:img.<name>`, encoded `TEX_FORMAT.RGBA8` (`"rgba8"`,
32-bit RGBA) unless the app overrides it or the host declares `display.grayscale`. An optional `images.json` next to the
entry maps an asset name to `{ linear, format }`: **`format: "rgba4"` selects
`TEX_FORMAT.ABGR4444` and halves that texture's memory**, **`format: "rgb565"`
selects `TEX_FORMAT.RGB565` for opaque 16-bit art in native RGB565 bit order**,
**`format: "bgr565"` selects `TEX_FORMAT.BGR565` for opaque 16-bit art in PSP GE
bit order**, **`format: "indexed8"`
selects `TEX_FORMAT.INDEXED8`, one byte per pixel behind a 1024-byte palette
that the build computes**, and `linear` sets `IMG_FLAG_LINEAR` so the core
samples it with bilinear filtering (rotated or scaled art). A name listed in the
app's `sprites.json` becomes a `ui:sprite.<name>` atlas entry instead; its
`format` accepts `"rgba8"`, `"rgba4"`, `"rgb565"`, or `"bgr565"`. Texture dimensions must be
power-of-two and within the hardware limit.

A host with **`display.grayscale`** accepts luminance textures on every display.
The build records this requirement in `plan.features` even when the app omits it
from `app.features`. The package loader checks it at admission. For static images
and sprite atlases the compiler converts the source channels before color
quantization, using `Y = (54R + 183G + 19B + 128) >> 8`. A 565 declaration
still requires opaque input. Sampling and sprite frame metadata stay in the entry.

| Source | Texture on a grayscale host | Decoded bytes |
|---|---|---|
| Opaque | `GRAY8` | One per pixel |
| White with alpha | `A8` | One per pixel |
| Static image with at most 256 distinct (Y, alpha) pairs and more than 1024 pixels, after the cases above | `INDEXED8` with a grayscale palette | One per pixel plus 1024 for the palette |
| Other transparency | `GRAY_ALPHA8` | Two per pixel, luminance then straight alpha |

The compiler uses **PackBits** when the pixel stream of a grayscale IMG entry
shrinks. The palette stays outside the stream. The core validates the decoded
length at upload. For a shared package it decodes the pixels on first draw and
can release them under the texture budget. Sprite atlas pixels stay uncompressed.

A grayscale texture loses its source chroma. A subsequent color tint multiplies
the baked luminance in each channel. For art that needs a specific color mix,
apply the tint to the source before the build. The `Gray8Class` render surface
stores a class byte alongside luminance. A transformed glyph carries its text
classification through the sampler. Other masks retain their shape coverage.

For density-2 targets the compiler prefers a sibling `@2x` PNG and otherwise
falls back to the base bitmap. SVGs and rounded masks rasterize directly at the
resolved density; their logical dimensions do not change. Runtime texture
producers use `platform.pixelRatio` instead of branching on a target name.

```
  image: logo.png <- /…/assets/images/logo.png (64x64)
```

## Pack the pak

All the binary output is written to one container, `dist/<app>.pak`. It uses
the stable PocketJS pak layout (compatible with earlier DreamCart-era tooling).
PocketJS uses these entry families:

| Key | Contents |
|---|---|
| `ui:styles` | `styles.bin` — the compiled style table |
| `ui:font.<slot>` | one baked font atlas per used slot |
| `ui:img.<name>` | one texture per referenced image |
| `ui:sprite.<name>` | one native-ticked sprite atlas plus frame metadata |
| `ui:tile.<name>` | a prebaked TILESET pyramid entry supplied through the app's `pak.json` |

`pak.json` may append other explicitly named prebaked `u8` blobs as well; the
compiler copies those entries verbatim and prefers an `@<density>x` sibling
when the selected target provides one.

Entries are sorted by key and 16‑byte aligned. How a host reads these blobs —
and how the PSP feeds them straight into the Rust core from `include_bytes!`
without touching the JS heap — is covered in the [Native contract](/docs/native-contract/).

```
  pak: 20 entries, 986400 bytes -> /…/dist/hero.pak
```

## Pass 2 — bundle

With the style table compiled, `Bun.build` bundles the app:

```ts
Bun.build({
  entrypoints: [entry],
  root: process.cwd(),
  outdir: DIST,
  naming: `${outName}.js`,
  format: "iife",
  target: "browser",
  conditions: ["browser"],
  define: {
    "process.env.NODE_ENV": '"production"',
    __POCKET_TARGET__: JSON.stringify(buildPlan?.target.id ?? ""),
    __POCKET_HOST_ABI__: String(POCKET_BINDING_GENERATION),
    __POCKET_FEATURES__: JSON.stringify(buildPlan?.features ?? {}),
    __POCKET_PIXEL_RATIO__: String(rasterDensity),
    __POCKET_TICK_HZ__: String(tickHz),
    ...(framework === "vue-vapor" ? { document: "globalThis.__pocketDocument" } : {}),
  },
  minify: false,
  metafile: true,
  sourcemap: "none",
  plugins: [jsxPlugin(framework, { entry, features: buildPlan?.features, generatedStyles })],
});
```

The plugin's `onLoad` hook intercepts every project `.ts`/`.tsx` file and serves
the **cached pass‑1 transform** (`node_modules` and `.d.ts` fall through to
Bun). It also serves this build's generated style module from memory for the
framework's `styles.generated.ts` import. The committed file at that path holds
the empty table that code importing framework sources without a build receives;
`<outdir>/<output>.styles.ts` is a copy for inspection. Parallel target builds
therefore cannot consume one another's style table, and no build writes into
the framework directory. The bundle is built from *exactly* the code the class/charset scan
saw — the two passes agree on the module graph by construction, so a style can
never be shipped that the bundle doesn't use, or vice versa.

With a resolved plan, pass 1 also replaces literal
`hasFeature("capability.id")` calls with `true` or `false`; normal tree shaking
can then remove an unavailable enhancement branch. Pass 2 bakes five constants
the runtime contract reads: `__POCKET_TARGET__` (empty without a plan),
`__POCKET_HOST_ABI__` (the generated binding generation), `__POCKET_FEATURES__`, `__POCKET_PIXEL_RATIO__` (the resolved raster
density), and `__POCKET_TICK_HZ__` (the `--hz` rate, 60 by default). A Vue Vapor
build adds a sixth define, rewriting the bare `document` identifier to
`globalThis.__pocketDocument`.

A few settings are deliberate:

- **`format: "iife"`** — a single self‑contained script, the shape QuickJS
  evaluates on the PSP.
- **`conditions: ["browser"]`** — forces browser runtime exports for framework
  packages. For Solid, the `node` condition would pull the SSR build (where
  reactive updates no‑op); Bun's default `development` condition can also pull
  dev builds and duplicate runtimes.
- **`minify: false`** — the bundle ships unminified but tree‑shaken; base64 blobs
  in JS are the known QuickJS boot killer, which is why all binary assets live in
  the pak instead.

```
  pass 2: /…/dist/hero.js (73814 bytes)
PocketJS build: done
```

## The same pipeline in the browser — the Playground

The [Playground](https://workbench.pocketjs.dev/) runs the same compiler stages **live in the
browser**: it transforms and collects, compiles the Tailwind subset, bakes
atlases, packs a pak, and bundles — then starts the result in the board's worker,
where the WebAssembly core renders it. Each board builds at its own viewport and
density. **The output is JavaScript for the browser host**, not a firmware image:
a board's artifact is built from a build plan, which carries target-specific ABI
constants.

## Related

- [Styling](/docs/styling/) — what the class compiler accepts.
- [Native contract](/docs/native-contract/) — how a host consumes the pak and drives the core.
- [Architecture](/docs/architecture/) — where the renderer, core, and hosts fit together.
- [Getting started](/docs/getting-started/) — install, scaffold, and run your first build.
