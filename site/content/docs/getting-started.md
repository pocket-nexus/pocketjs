# Getting started

For Vue templates with Rust application logic, use the
[MicroTS guide](/docs/microts/). This page covers the JavaScript
application workflow.

This is the fastest path from an empty checkout to JSX running on screen. You'll
write a component, mount it, build it, and see it in the browser dev host — the
same source and `pocket.host.config.ts` can also be compiled into target-specific bundles
for PSP, PS Vita, and the other registered targets. Your app states one
logical viewport in the `app` section of `pocket.host.config.ts` and the
target's host contract decides
whether that size is admissible: PSP and Vita are fixed at 480×272, while window and widget
targets carry a default size and resize the core live. Each target owns its
native renderer, raster density, and HostOps ABI.

If you only want to *try* PocketJS, skip the toolchain entirely and open the
online [Playground](https://workbench.pocketjs.dev/): eight boards on a 3D bench run the Rust core as
WebAssembly in your browser, and the laptop beside them edits an app's JSX, builds it, and
restarts the board with nothing installed. Everything below is the local workflow.

## Prerequisites

The JavaScript workflow needs one tool. The Rust toolchains are only required for
the targets that compile the core natively — you don't need them to write UI.

| You want to…                          | You need                                                        |
| ------------------------------------- | --------------------------------------------------------------- |
| Write components, build bundles       | [Bun](https://bun.sh) (drives the build, tests, and dev host)   |
| Preview an application in the browser | Bun; in a checkout, also Rust with the wasm target (`rustup target add wasm32-unknown-unknown`) |
| Ship a **PSP EBOOT** | rustup, then `bun run pocket target add psp` (pinned Rust, [`cargo-psp`](https://github.com/pocket-nexus/rust-psp), the verified SDK and a prebuilt QuickJS) |
| Ship a **PS Vita VPK** | [VitaSDK](https://vitasdk.org/), `cargo-vita` 0.2.2, and Rust nightly `2026-05-28` with `rust-src` |
| Embed PocketJS in **ESP-IDF** | ESP-IDF 6.0 or 6.1; Registry releases include the P4/S3 native core archives |
| Hot-reload on **real PSP hardware** | The build toolchain above + optional [PSPLINK](https://github.com/pspdev/psplinkusb) host tools |

The Rust core is `no_std` and gets built once per platform. For this guide we
stay on the JS side and let the dev host compile the wasm core for us.
Existing P4 and S3 firmware projects use the independent workflow in the
[ESP-IDF guide](/docs/esp-idf/).

## Install

```sh
git clone https://github.com/pocket-nexus/pocketjs
cd pocketjs
bun install
bun run pocket target add psp   # one-time PSP setup; omit for browser-only development
```

That pulls `solid-js` and the build-time tooling (the
Babel + Tailwind-subset compiler, the font baker, and the dev host). There is no
separate runtime to install — the framework is the `@pocketjs/framework` package
in this repo, exposed through subpath imports like
`@pocketjs/framework/components`.

This guide uses the `pocket` command from `@pocketjs/cli`, which runs on Bun:

```sh
bun add -g @pocketjs/cli   # or: npm install -g @pocketjs/cli
```

The [CLI reference](/docs/cli/) lists every command, the target toolchains
`pocket target add` installs, and the cache they live in.

Create an app and validate it against its host contract:

```sh
pocket create my-app
cd apps/my-app
pocket check
```

Outside a checkout, `pocket create` writes a standalone project with its own
`package.json`; see [create](/docs/cli/#create).

The generated `pocket.host.config.ts` names the host the application is built
for and holds the application in its `app` section; the
[Application config](/docs/app-config/) page lists every field:

```ts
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

To build for the Vita as well, list both hosts and select one per command:

```ts
hosts: ["psp", "vita"],
```

```sh
pocket check --target psp
pocket check --target vita
```

Keep `id` stable across releases: the Vita backend derives the installed Title
ID from it. A feature such as `input.touch` turns on where the host provides
it and compiles to `false` elsewhere, so keep a controller path behind
`hasFeature("input.touch")`.

## Write your first component

A component returns JSX. You lay out with `View`, draw text with `Text`, and
style with `class` — a **build-time subset of Tailwind**, not runtime CSS.
**SolidJS is the built-in default framework**, so reactive state comes from
`solid-js` (`createSignal`). Other frameworks (Vue Vapor, Octane, Svelte, React,
Effect UI, Angular) target the same native tree through
`@pocketjs/framework/adapter`; see [Frameworks](/docs/frameworks/).

`pocket create` writes an `app.tsx` that counts CROSS presses through
`onButtonPress` from `@pocketjs/framework/solid/lifecycle`. Replace it with
this focusable counter, which routes the same increment through d-pad focus and
`onPress`:

```tsx
import { createSignal, Show } from "solid-js";
import { Text, View } from "@pocketjs/framework/solid/components";

export default function App() {
  const [count, setCount] = createSignal(0);
  return (
    <View class="w-full h-full flex-col items-center gap-4 p-4 bg-slate-50">
      <Text class="text-xl text-slate-950 font-bold">Count: {count()}</Text>

      <View
        class="px-4 py-2 rounded-xl shadow-md bg-blue-600 focus:bg-blue-500 active:bg-blue-700 transition-colors duration-150"
        focusable
        onPress={() => setCount(count() + 1)}
      >
        <Text class="text-base text-white font-bold">Press Circle</Text>
      </View>

      <Show when={count() > 3}>
        <Text class="text-sm text-emerald-600">Reactive on real hardware.</Text>
      </Show>
    </View>
  );
}
```

What's happening:

- **Layout** is flexbox. `flex-col`, `items-center`, `gap-4`, `p-4` compile to a
  layout the Rust core runs through [taffy](/docs/architecture/). See
  [Components](/docs/components/) for the full element set.
- **Styling** is class literals only. Each utility (`bg-blue-600`,
  `rounded-xl`, `text-white`, …) is resolved at build time into a style table —
  there is no CSS at runtime. The `focus:` and `active:` variants swap styles
  based on input state. Details and the supported utilities are in
  [Styling](/docs/styling/).
- **`focusable`** opts the `View` into d-pad focus, and **`onPress`** fires when
  the focused node is confirmed (the Circle button on a PSP). Focus and input
  are covered in [Input & focus](/docs/input-focus/).
- **`{count()}`** is a reactive read. When the setter runs, only that `Text`
  updates — no re-render of the whole native tree. More in
  [Reactivity](/docs/reactivity/).

## The mount entry

`app.tsx` exports a component but doesn't put anything on screen. The **mount
entry** does that. Keep it small — this is app bootstrap. `pocket create`
writes this entry to `main.tsx`:

```tsx
// @title PocketJS: My App
import App from "./app.tsx";
import { mount } from "@pocketjs/framework/solid";

mount(() => <App />);
```

`mount` comes from the selected framework runtime subpath. It handles host
detection (native PSP/Vita vs. injected browser/headless hosts), wiring the generated style table,
uploading images from the packed asset file, and installing the per-frame host
callback — you don't manage any of that yourself. (`mount` builds on the
lower-level `render` export from the same module; `mount` is what you want for an
app.)

## Build it

**`compile` validates the application and produces one bundle (`.pkb`) for the selected host.**
The runtime program owns native linking and device packaging. The checkout
provides PSP and Vita commands for building a demo program:

```sh
pocket compile --target psp
pocket psp my-app --release
# programs/psp/target/mipsel-sony-psp/release/EBOOT.PBP

export VITASDK="$HOME/vitasdk"
export PATH="$VITASDK/bin:$HOME/.cargo/bin:$PATH"
pocket compile --target vita
pocket vita my-app --release
# dist/vita/my-app-main.vpk
```

Vita VPKs include PocketJS's default black 128x128 bubble icon and complete
LiveArea background/startup artwork, so a newly built application does not get
a blank bubble or generic launch gate. Custom native hosts call
`packageVitaVpk()` from `@pocketjs/framework/vita-package`; VPK-relative app
assets override matching defaults while missing artwork continues to inherit
PocketJS's complete set.

[check, compile, build](/docs/cli/#check-and-compile) lists the options of
the three commands and the `build` output of each target.

For framework work, the lower-level compiler remains available:

```sh
bun tools/build.ts hero
```

That density-1 development command writes the bundle and its packed assets to
`dist/`; the per-framework file names are in
[Build pipeline](/docs/build-pipeline/#output-naming). The dev host and the sim
are development paths rather than stock targets — see
[Transitional dev targets](/docs/platform-contracts/#transitional-dev-targets).

A few notes on the low-level command:

- The argument resolves against `apps/`. `hero` → `apps/hero/app.tsx`. To build
  the **mounted** entry instead, target `main.tsx` — either
  `bun tools/build.ts apps/hero/main.tsx` or the shorthand
  `bun tools/build.ts hero-main`, which emits `dist/hero-main.js`. The dev host
  runs the mounted `-main` bundle.
- `--extra-chars=<string>` forces extra codepoints into every font atlas — useful
  when text is data-driven and not present in the source:

  ```sh
  bun tools/build.ts hero --extra-chars="0123456789€"
  ```

## Run it

### In the browser preview

`pocket dev` compiles the application for its host and runs it in a browser
page at that host's viewport. A saved change to a file the application was
compiled from compiles it again and restarts it in the page:

```sh
pocket dev --target psp --open
```

Options, key bindings and the watch set are in
[dev](/docs/cli/#dev).

### In the browser dev host

In a checkout, the demo host builds the wasm core, builds the mounted demos
under `apps/` by name, and serves them with the DevTools panel:

```sh
bun tools/dev.ts          # builds the wasm core + hero-main, then serves
# or: bun run dev
```

Open the printed URL, **http://127.0.0.1:8130/**. Pass demo names to build
specific ones, or set `PORT`:

```sh
bun tools/dev.ts hero-main cards
PORT=9000 bun tools/dev.ts
```

The demo host does not watch files: after editing a component, re-run
`bun tools/build.ts <app>` (or the whole `dev` script) and reload the page.
The first run compiles the Rust core to wasm with cargo, so it takes a moment;
subsequent runs are fast.

### In Vita3K

For stock demos, one command builds a VPK from the demo's host config,
installs it under a stable per-demo Title ID, and launches it:

```sh
pocket play vita hero
pocket play vita gallery --fullscreen
```

Vita3K is interactive here; `--fullscreen` controls the emulator window. The
application still uses the `vita` host contract's 480×272 logical viewport
rendered at 960×544 density 2. See the [Vita host guide](https://github.com/pocket-nexus/pocketjs/blob/main/programs/vita/README.md)
for toolchain setup, key mappings, real-device installation, and the golden E2E.

## Next steps

- [Architecture](/docs/architecture/) — how one Rust core drives every host.
- [Frameworks](/docs/frameworks/) — SolidJS default and external adapters via `@pocketjs/framework/adapter`.
- [Components](/docs/components/) — `View`, `Text`, `Image`, control flow, and the app-shell primitives.
- [Styling](/docs/styling/) — the compile-time class rules and the utility tables.
- [Animation](/docs/animation/) — native tweens, baked timelines, and sprite atlases.
- [Input & focus](/docs/input-focus/) — d-pad traversal, buttons, and focus scopes.
