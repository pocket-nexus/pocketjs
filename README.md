<h1><img src="./site/assets/favicon.svg" width="40" height="40" alt="" align="absmiddle" /> PocketJS</h1>

**Bringing modern JavaScript UI everywhere.** PocketJS is an open-source native
UI runtime that brings modern JavaScript frameworks to devices of all shapes,
sizes, and capabilities. Build with a compact native engine, then add adaptive
components and themes with PocketUI.

[![@pocketjs/framework](https://img.shields.io/npm/v/%40pocketjs%2Fframework?label=%40pocketjs%2Fframework)](https://www.npmjs.com/package/@pocketjs/framework)
[![@pocketjs/cli](https://img.shields.io/npm/v/%40pocketjs%2Fcli?label=%40pocketjs%2Fcli)](https://www.npmjs.com/package/@pocketjs/cli)
[![license: MIT](https://img.shields.io/badge/license-MIT-blue)](./LICENSE)
[![Discord](https://img.shields.io/badge/Discord-Join-5865F2?logo=discord&logoColor=white)](https://discord.gg/cTce4eXzSK)

[Website](https://pocketjs.pocket.nexus) ·
[Playground](https://pocketjs.pocket.nexus/playground/) ·
[AX333 Benchmark](https://ax333.pocketjs.dev/) ·
[Documentation](https://pocketjs.pocket.nexus/docs/overview/) ·
[Blog](https://pocketjs.pocket.nexus/blog/) ·
[Changelog](https://pocketjs.pocket.nexus/changelog/) ·
[Discord](https://discord.gg/cTce4eXzSK) ·
[X](https://x.com/pocket_js)

Applications default to TypeScript with **SolidJS**, while external framework
adapters (Vue Vapor, Octane, Svelte 5, React 19, Effect UI, Angular) target the
same native tree through `@pocketjs/framework/adapter`. A QuickJS guest runs the
application, and a Rust core performs flexbox layout and draws every pixel **in
one thread inside one process**. There is **no DOM, no CSS engine and no
WebView**. PocketJS is a [Pocket Nexus](https://pocket.nexus) project.

<img src="./assets/screenshots/pocketui-themes.webp" alt="The PocketUI gallery drawn four times from the same source: flat and dark in the Pocket theme; a navy title bar, a menu bar and bevelled buttons in Classic 98; a blue title bar and rounded buttons in XP; three lights, capsule buttons and a blue selection in Aqua. The text typed into its field is the same in all four." />

The PocketUI gallery ([`apps/pocketui`](./apps/pocketui/)) in its four themes,
switched while it ran: the text in the field was typed once. On a PSP the
gallery is a **213 KB** bundle and draws a frame in 16.7 ms.

## In this repository

Beside the PocketJS runtime, this repository holds the technology that Pocket
projects build on:

| | What it is | Entry point |
| --- | --- | --- |
| **PocketJS** | The application runtime: TypeScript components, a QuickJS guest and a Rust core that lays out and draws every pixel | This README · [pocketjs.pocket.nexus](https://pocketjs.pocket.nexus) |
| **PocketUI** | `@pocketjs/framework/ui`: adaptive components for Solid applications, and four themes (Pocket, Classic 98, XP, Aqua) that switch under a running application | [`docs/POCKETUI.md`](./docs/POCKETUI.md) · [`apps/pocketui`](./apps/pocketui/) |
| **MicroTS** | An ahead-of-time compiler from TypeScript views and models to Rust, in development | [`microts/`](./microts/README.md) · [microts.pocket.nexus](https://microts.pocket.nexus) |

## Contents

- [In this repository](#in-this-repository)
- [Familiar tools](#familiar-tools)
- [Smooth motion](#smooth-motion)
- [Small footprint](#small-footprint)
- [Replay every frame](#replay-every-frame)
- [Native modules](#native-modules)
- [Choose your screen](#choose-your-screen)
- [Made with PocketJS](#made-with-pocketjs)
- [Get started](#get-started)
- [Ahead-of-time compilation](#ahead-of-time-compilation)
- [Working on PocketJS](#working-on-pocketjs)
- [Documentation](#documentation)
- [Sponsors and Pocket Nexus](#sponsors-and-pocket-nexus)

## Familiar tools

**SolidJS** is the built-in default framework in this repository, compiling JSX
to `@pocketjs/framework/solid` over the native tree. Any other JavaScript
framework targets the same native tree and QuickJS guest through the external
adapter SDK (`@pocketjs/framework/adapter`). Reference adapters for **Vue Vapor**,
**Octane**, **Svelte 5**, **React 19**, **Effect UI**, **Angular**, and
**Vanilla** live in [`pocket-nexus/ax333/adapters/`](https://github.com/pocket-nexus/ax333/tree/main/adapters).

Framework primitives are imported from `solid-js` (or the external framework
package). PocketJS owns the runtime, host components, lifecycle wiring, input,
animation, assets and the native boundary.

```tsx
import { createSignal, Show } from "solid-js";
import { mount } from "@pocketjs/framework/solid";
import { Text, View } from "@pocketjs/framework/solid/components";

function Counter() {
  const [count, setCount] = createSignal(0);

  return (
    <View class="w-full h-full flex-col items-center gap-4 p-4 bg-slate-50">
      <Text class="text-xl text-slate-950 font-bold">Count: {count()}</Text>
      <View
        class="px-4 py-2 rounded-xl shadow-md bg-blue-600 focus:bg-blue-500"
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

mount(() => <Counter />);
```

### Styling

Class literals are compiled into a baked style table at build time. The runtime
resolves a class attribute by lookup, so there is no CSS parser, cascade,
specificity resolution or reflow on the device. The accepted vocabulary is a
fixed Tailwind subset, enumerated in
[Styling](https://pocketjs.pocket.nexus/docs/styling/).

### One bundle, many screens

One bundle serves machines of different densities. An application states the
hosts it is built for, its viewport and the features it turns on in the `app`
section of its `pocket.host.config.ts`, and each host contract must present
that viewport before compilation and packaging proceed. With
`hosts: ["psp", "vita"]`, run from the application directory:

```sh
pocket check --target psp     # ok  480x272 · text.glyphs.baked · input.buttons
pocket check --target vita    # ok  same bundle, density 2, no component edited
```

### From your component to a pixel

The guest emits tree mutations; the core owns layout, the style table and the
draw list; a per-target backend submits that draw list through GE, GXM, Metal,
wgpu, software rasterization, e-ink updates or another declared host.

```text
PocketJS · 1 thread, 1 process
  your component                        guest
  renderer adapter                      guest
  native tree                           core
  flexbox layout, baked style table     core
  drawlist                              core
  backend draw                          core
  → pixels

Browser or WebView · 4 threads, 2 processes
  your component                        main
  framework runtime, vdom diff          main
  dom mutation                          main
  cssom, cascade, specificity           main
  style recalculation                   main
  layout, reflow                        main
  paint records                         main
  commit the layer tree across threads
  layer tree, tiling                    compositor
  queue raster tasks, invalidations     compositor
  rasterization                         raster pool
  ipc to the gpu process, sync fences
  draw quads                            gpu
  present                               gpu
  → pixels
```

See also: [Architecture](https://pocketjs.pocket.nexus/docs/architecture/) ·
[Frameworks](https://pocketjs.pocket.nexus/docs/frameworks/)

## Smooth motion

Keyframe timelines and spring curves are baked into the same style table at
build time and advanced by the Rust core on its own clock, so a screen animates
**with no per-frame JavaScript**. Motion Lab ([`apps/motions`](./apps/motions/))
runs the yui540 studies on the handheld they were written for.

![Motion studies by yui540: menu, d-pad, share, hover, reload and keypad animations, with the (yui540) credit](./assets/screenshots/motions-53.gif)

## Small footprint

With no browser engine in the pipeline, the cost of a screen stays close to what
the hardware can do. A complete application drawing an animated interface
**occupies 8 MB on a single 333 MHz core**: a quarter of the PSP's 32 MB, one
part in 1536 of a 12 GB iPhone 17 Pro Max, on a core clocked 13 times slower
than an A19 Pro performance core at 4.26 GHz.

### On a Sony PSP

One MIPS core at 333 MHz, 32 MB of RAM, measured against the 16.67 ms budget for
60 fps:

| Measurement | Result |
| --- | --- |
| Hero demo, cost of a virtual DOM | Solid 15.15 ms · Vue Vapor 16.74 ms · **Vue with a virtual DOM 90.75 ms** |
| Hero demo, the three shipped frameworks | Solid 3.66 ms · Vue Vapor 3.61 ms · Octane 6.53 ms |

Seven samples per application. The two hero-demo rows come from separate runs
with different toolchain versions, so each row is comparable internally but not
against the other.

See also: [Twice the pixels, zero forks](https://pocketjs.pocket.nexus/blog/pocketjs-on-ps-vita/) ·
[The first iPhone](https://pocketjs.pocket.nexus/blog/pocketjs-on-the-first-iphone/)

## Replay every frame

PocketJS advances an application one `frame(buttons)` call at a time, and time
is the frame counter. A frame is a transaction that nothing outside it can
interrupt, and nothing waits on a wall clock, so tests replay the same sequence
as fast as the CPU allows without changing the timing they measure: a journey
that takes six seconds in front of a user is a few dozen frames in CI.

```text
state n+1 = F(state n, input n)
pixels n  = G(state n)
```

- **Effects land on frame boundaries.** A network reply that arrives partway
  through frame +3 is queued, not applied. It is delivered at the start of
  frame +4, in FIFO order, before any application hook runs. There are no
  microtask races and no mid-frame callbacks, and `after()` replaces
  `setTimeout` with a deadline measured in frames.
- **An async task lands on the same frame every run.** Driven by
  `requestAnimationFrame` against a wall clock, one awaited confirmation lands
  on **22 different frames** across 60 runs, and its timing assertion passes
  **9 times out of 60**. On the frame clock it lands on **frame 144 in every
  run**, 60 out of 60.
- **History is a data structure.** Tapes replay byte for byte, a session
  subsampled to 2 Hz is byte-identical to its 60 Hz counterpart, and forking a
  tape at frame 9 to splice in a different press produces the other outcome in
  **22 ms**.
- **Chaos mode checks the guarantee**, injecting sleeps, allocation churn and
  forced GC between frames without moving the trace by one bit.

See also: [The runtime that can't flake](https://pocketjs.pocket.nexus/blog/ui-runtime-that-cant-flake/) ·
[Time-travel DevTools](https://pocketjs.pocket.nexus/blog/time-travel-devtools/) ·
[Determinism](./docs/DETERMINISM.md)

## Native modules

Cores are **independent native modules, loaded the way a kernel loads
drivers**: an application takes the ones its content needs, such as networking
or audio, and the rest never enters the build. The JavaScript uses them beside
the same UI and input APIs.

```text
TypeScript application → guest bundle, one frame at a time
  ui       tree, layout, draw, input, focus
  net      poll batches
  audio    pcm mixer
```

See also: [Architecture](https://pocketjs.pocket.nexus/docs/architecture/) ·
[The runtime family](./docs/RUNTIMES.md)

## Choose your screen

PocketJS has booted on every operating system below, on the real machine. What
changes between them is one native host, never the application, and each row
links to the post or pull request that brought it up. Device programs, host
contracts and build tools are maintained in this repository; see
[Device native builds](./docs/DEVICE_BUILDS.md).

| Operating system | Native host | Receipt |
| --- | --- | --- |
| PSP system software | MIPS, 32 MB | [Introducing PocketJS](https://pocketjs.pocket.nexus/blog/introducing-pocketjs/) |
| PS Vita system software | ARM, GXM | [Twice the pixels, zero forks](https://pocketjs.pocket.nexus/blog/pocketjs-on-ps-vita/) |
| iOS 12.5.8 | arm64 | [#278](https://github.com/pocket-nexus/pocketjs/pull/278) |
| iOS, current | NativeScript host | [#256](https://github.com/pocket-nexus/pocketjs/pull/256) |
| macOS | Metal widgets | [`programs/macos-widget`](./programs/macos-widget/) |
| Symbian Belle | Qt, GLES2 | [Symbian wanted a frame function](https://pocketjs.pocket.nexus/blog/pocketjs-on-symbian/) |
| BlackBerry 10 | QNX, native | [A Square Screen and a Dead Signing Server](https://pocketjs.pocket.nexus/blog/blackberry-classic/) |
| iPhone OS 3.1.3 | ARMv6, UIKit host in C | [No Shaders, No Objective-C](https://pocketjs.pocket.nexus/blog/pocketjs-on-the-first-iphone/) |
| Windows CE 6 | Win32, GDI | [From Message Pump to Multitouch](https://pocketjs.pocket.nexus/blog/pocketjs-on-windows-ce/) |
| PocketBook e-ink | inkview, partial refresh | [#172](https://github.com/pocket-nexus/pocketjs/pull/172) |
| ESP-IDF 6.0/6.1 | P4 PPA or S3 software RGB565 | [ESP-IDF components](https://pocketjs.pocket.nexus/docs/esp-idf/) |
| The browser | WebAssembly core | [Playground](https://pocketjs.pocket.nexus/playground/) |

Devices it has booted on: **Sony PSP** (2004), **PS Vita** (2011),
**iPhone** (2007), **iPod touch 4** (2010), **iPod touch 6** (2015),
**Nokia E7** (2011), **Meizu M8** (2009), **BlackBerry Classic** (2014),
**PocketBook reader** (e-ink), **ESP32-P4 devkit** (microcontroller) and
**Mac** (Apple silicon). The Nintendo 3DS runs several of the applications in
the next section.

<table>
<tr>
<td align="center"><a href="https://pocketjs.pocket.nexus/blog/blackberry-classic/"><img src="./site/assets/blog/blackberry-classic-hero-720.png" height="300" alt="A real BlackBerry Classic on a desk, its square screen running the PocketJS Hero demo above the physical keyboard" /></a><br /><sub><b>BlackBerry Classic</b>, BlackBerry 10, 720×720. A photo of the phone.</sub></td>
<td align="center"><a href="https://pocketjs.pocket.nexus/blog/pocketjs-on-the-first-iphone/"><img src="./site/assets/blog/iphone2g-device-gl-frame.png" height="300" alt="The PocketJS Hero demo at 320 by 480, headline 'JSX on ARMv6.', read off an original iPhone's framebuffer" /></a><br /><sub><b>iPhone</b> (2007), 320×480. Read back off the phone's framebuffer.</sub></td>
<td align="center"><a href="https://pocketjs.pocket.nexus/blog/pocketjs-on-windows-ce/"><img src="./site/assets/blog/meizu-m8-native-frame-480.png" height="300" alt="PocketJS on a Meizu M8 at its native 480 by 720 resolution" /></a><br /><sub><b>Meizu M8</b>, Windows CE 6, 480×720.</sub></td>
</tr>
<tr>
<td align="center"><a href="https://pocketjs.pocket.nexus/blog/pocketjs-on-symbian/"><img src="./site/assets/blog/symbian-e7-hero-landscape.png" width="240" alt="The PocketJS Hero demo at the Nokia E7's native 640 by 360" /></a><br /><sub><b>Nokia E7</b>, Symbian Belle, 640×360.</sub></td>
<td align="center"><a href="https://pocketjs.pocket.nexus/blog/pocketjs-on-ps-vita/"><img src="./site/assets/blog/vita-gallery-960.png" width="240" alt="The Gallery demo on PS Vita at 960 by 544: six procedural texture tiles with a controller-hint status bar" /></a><br /><sub><b>PS Vita</b>, 960×544.</sub></td>
<td align="center"><a href="https://pocketjs.pocket.nexus/blog/introducing-pocketjs/"><img src="./assets/screenshots/settings.png" width="240" alt="A settings screen on a PSP: sound, vibration and brightness controls and a theme picker" /></a><br /><sub><b>Sony PSP</b>, 480×272.</sub></td>
</tr>
</table>

The authoritative host and target inventory is
[`contracts/spec/platforms.ts`](./contracts/spec/platforms.ts); each entry
records what has been verified and how. See
[Platform contracts](https://pocketjs.pocket.nexus/docs/platform-contracts/) and
the [Native contract](https://pocketjs.pocket.nexus/docs/native-contract/).

## Made with PocketJS

A desktop shell on a dual-screen handheld, applets for every screen, a music
player for a PSP. Each row links to the project, and some to the story of how it
was built.

<table>
<tr>
<td align="center"><a href="https://github.com/pocket-nexus/omarchy-pocket"><img src="./site/assets/home/omarchy-thor-tiles.webp" width="240" alt="Omarchy Pocket on an AYN Thor: a shell, an activity monitor, a clock and notes tiled on one screen" /></a><br /><sub><b>Omarchy Pocket</b>, tiled windows on an AYN Thor</sub></td>
<td align="center"><a href="https://github.com/pocket-nexus/applets"><img src="./site/assets/home/omarchy-applets-169.webp" width="240" alt="Weather, Hacker News, GitHub and other applets tiled in Omarchy Pocket" /></a><br /><sub><b>Pocket Applets</b> in Omarchy Pocket</sub></td>
<td align="center"><a href="https://github.com/pocket-nexus/pocket-lody"><img src="./site/assets/home/lody-pocket.webp" width="240" alt="Pocket Lody's session list and a coding-agent transcript in the Pocket theme" /></a><br /><sub><b>Pocket Lody</b>, a coding-agent client on PocketUI</sub></td>
</tr>
<tr>
<td align="center"><a href="https://github.com/pocket-nexus/pocket-youtube"><img src="./site/assets/blog/pocket-youtube-results.png" width="240" alt="Pocket YouTube on a PSP: search results for psp with thumbnails, durations, titles and view counts" /></a><br /><sub><b>Pocket YouTube</b>, search results on a PSP</sub></td>
<td align="center"><a href="https://github.com/pocket-nexus/pocket-figma"><img src="./site/assets/blog/figma-psp-fit.png" width="240" alt="Pocket Figma on a PSP: a design file's Welcome page fit to the screen at 8% zoom" /></a><br /><sub><b>Pocket Figma</b>, a 14,430-node file on a PSP</sub></td>
<td align="center"><a href="https://www.obsoletesony.com/pspman"><img src="./site/assets/home/pspman.webp" width="240" alt="PSPMAN playing a track on a PSP" /></a><br /><sub><b>PSPMAN</b> by ObsoleteSony, on a PSP</sub></td>
</tr>
<tr>
<td align="center"><a href="https://github.com/pocket-nexus/pocket-shell"><img src="./site/assets/home/tab5-home.webp" width="240" alt="Pocket Shell's home screen of app icons on an M5Stack Tab5" /></a><br /><sub><b>Pocket Shell</b> on an M5Stack Tab5</sub></td>
<td align="center"><a href="https://github.com/pocket-nexus/applets"><img src="./site/assets/home/tab5-hn.webp" width="240" alt="The Hacker News applet's front page on an M5Stack Tab5" /></a><br /><sub><b>Hacker News applet</b> on an M5Stack Tab5</sub></td>
<td align="center"><a href="https://pocketjs.pocket.nexus/blog/time-travel-devtools/"><img src="./site/assets/blog/devtools-panel-device.png" width="240" alt="The DevTools panel with the Header node pinned, next to the device screen with the same header highlighted" /></a><br /><sub><b>Pocket DevTools</b>, the inspector beside the device</sub></td>
</tr>
</table>

| Project | Devices | What it is |
| --- | --- | --- |
| [**Omarchy Pocket**](https://github.com/pocket-nexus/omarchy-pocket) | Anbernic RG DS Plus | Omarchy's CLI, config and services under a PocketJS shell on a dual-screen handheld: terminals, windows, an on-screen keyboard and applets |
| [**Pocket Applets**](https://github.com/pocket-nexus/applets) | Omarchy Pocket, M5Stack Tab5, 3DS | Weather, Hacker News, GitHub, Home Assistant and ten more from one source, and the store at [applets.pocket.nexus](https://applets.pocket.nexus/) |
| [**Pocket Lody**](https://github.com/pocket-nexus/pocket-lody) | AYN Thor, touch and button screens | A coding-agent workspace client built on PocketUI, in all four themes |
| [**M5Stack firmware**](https://github.com/pocket-nexus/m5stack-firmware) | M5Stack Tab5, StopWatch, StickS3, AtomS3 | Reference ESP-IDF firmware: factory demo recreations and board demos, each built as a QuickJS bundle or as MicroTS AOT Rust. [Notes](https://pocketjs.pocket.nexus/docs/esp-idf/#m5stack-firmware) |
| [**Pocket Tools**](https://github.com/pocket-nexus/pocket-zero-tools) | M5Stack CardputerZero | A launcher of hardware tools: level, IR remote, radio, metronome, calculator |
| [**Pocket Figma**](https://github.com/pocket-nexus/pocket-figma) | PSP, PS Vita | A 14,430-node design file, cooked into streamed tile pyramids and panned with the analog nub at 60 fps on a handheld with 32 MB of RAM. [Story](https://pocketjs.pocket.nexus/blog/pocket-figma/) |
| [**Pocket YouTube**](https://github.com/pocket-nexus/pocket-youtube) | 3DS, PSP, PS Vita | Watch on the upper screen while searching and browsing on the touch screen. A Mac companion streams video to the 3DS over Wi-Fi. [Story](https://pocketjs.pocket.nexus/blog/pocket-youtube/) |
| [**Pocket Shell**](https://github.com/pocket-nexus/pocket-shell) | 3DS, M5Stack Tab5, PSP | A launcher for Pocket Applets: it pairs with Pocket Hub on a Mac, installs the applets Pocket Hub offers and switches between them |
| [**Pocket Doc**](https://github.com/pocket-nexus/pocket-doc) | 3DS | A Markdown library on two screens: read above, edit and navigate below |
| [**Pocket Map**](https://github.com/pocket-nexus/pocket-map) | 3DS, PSP | OpenStreetMap or Hyrule on a handheld: pan with the touchpad, zoom, search and save places through a paired Mac |
| [**Pocket Term**](https://github.com/pocket-nexus/pocket-term) | 3DS | Mac shell sessions above a touch keyboard |
| [**PSPMAN**](https://www.obsoletesony.com/pspman) | PSP | A Walkman-inspired music player by ObsoleteSony: local FLAC and MP3, album art and cassette mode |
| [**Pocket DevTools**](https://pocketjs.pocket.nexus/blog/time-travel-devtools/) | every backend | Time-travel debugging over a USB cable at 2 bytes per frame. The inspector highlight is emitted by the core into the draw list, so it renders on the device |

## Get started

The zero-install path is the online
[Playground](https://pocketjs.pocket.nexus/playground/). Local browser
development requires [Bun](https://bun.sh/) and
[Rust via rustup](https://rustup.rs/):

```sh
git clone https://github.com/pocket-nexus/pocketjs
cd pocketjs
bun install
rustup target add wasm32-unknown-unknown
bun run dev                    # build WASM + the Hero app, then serve the browser host
```

The `pocket` CLI runs on Bun. The
[CLI reference](https://pocketjs.pocket.nexus/docs/cli/) lists its commands,
scaffolding options and target toolchains:

```sh
bun add -g @pocketjs/cli       # or: npm install -g @pocketjs/cli
pocket target add psp          # install the PSP toolchain the framework pins
pocket create my-app           # a standalone project; `bun run check` and `bun run build` wrap the CLI
cd my-app && bun install
bun run build                  # pocket compile: the application's .pkb bundle
```

**The native device program builds from a checkout:** `pocket build --target
psp --bundle <application.pkb> --out dist/psp` embeds a compiled bundle
in the PSP program; `pocket psp <app> --release` does the same for a demo
under `apps/`. Vita packaging additionally requires VitaSDK and the pinned
Rust toolchain documented in
[`programs/vita/README.md`](./programs/vita/README.md). A guest build is one
[bundle](./docs/PLATFORM.md) per host contract: a `.pkb` file holding the
plan, the scripts and the asset pack. The
[Getting started](https://pocketjs.pocket.nexus/docs/getting-started/) guide
walks through a first application.

## Ahead-of-time compilation

The [TypeScript support reference](./site/content/docs/typescript-support.md)
compares ordinary application code, AOT views and compiled model bodies,
including their restrictions and current implementation limits.

[MicroTS](./microts/README.md) compiles
Solid TSX and Vue SFC views to Rust through a shared typed View IR.
**`app.model: "compiled"` also compiles the supported TypeScript model subset
to Rust.** The default `"rust"` mode uses an application-provided Rust model
implementing the same generated trait. Native AOT calls the retained UI core
without a guest engine; the host still owns input, services and presentation.

```sh
bun microts/compiler/cli.ts build solid-aot-lab --strict
cargo check --locked --manifest-path apps/solid-aot-lab/Cargo.toml
```

The guest build lowers that compiled model's TypeScript source to a bundle
with the same frame-synchronous reaction and task semantics. JavaScript is an
execution format; the application source contract remains TypeScript. Rust
AOT uses `alloc`, with capacity tags for bounded strings and arrays. Demo
`gen/` directories are ignored and must be regenerated before Cargo builds.

The earlier [C/cartridge experiment](https://github.com/pocket-nexus/pocket-vapor)
lives in a separate repository with its own TypeScript subset, target profiles,
examples and toolchains. Those sources and scripts are not part of this
repository or the Rust AOT build.

## Working on PocketJS

### Repository layout

| Path | Responsibility |
| --- | --- |
| [`framework/`](./framework/) | Public framework APIs, renderers, components, input, lifecycle and build-time styling |
| [`engine/`](./engine/) | `no_std` UI core, render backends, native modules, Pocket3D and platform-native crates |
| [`devices/`](./devices/) | Pocket3D device kernels for GXM, GE and PICA200 |
| [`engine/pocket3d/`](./engine/pocket3d/) | The Pocket3D entry point: its design and a map of where its code lives |
| [`microts/`](./microts/) | The MicroTS ahead-of-time compiler |
| [`contracts/`](./contracts/) | Generated wire specs, capability registry, app and host contract schemas, build plans and the bundle format |
| [`programs/`](./programs/) | Runtime composition, entry points and native build recipes |
| [`hosts/`](./hosts/) | Built-in host contracts (`hosts/<id>/pocket.host.json`) identified by content hashes |
| [`platforms/`](./platforms/) | Operating-system, SDK and fixed-console drivers |
| [`platforms/esp-idf/`](./platforms/esp-idf/) | Runtime, QuickJS, display, PPA, input and runner components |
| [`platforms/sifli/`](./platforms/sifli/) | SiFli SF32LB5x hooks, EPIC/VG Lite executor and renderer, display, input, guest and runner |
| [`apps/`](./apps/) | Framework demos and system applications used by the acceptance suites |
| [`tools/`](./tools/) | Build, package, device, DevTools, benchmark and release commands |
| [`tests/`](./tests/) | Contract, compiler, simulation, emulator, package and golden verification |
| [`docs/`](./docs/) | Platform, runtime, determinism, DevTools, backend and benchmark records |
| [`site/`](./site/) | This website ([`site/nexus/`](./site/nexus/) holds the [pocket.nexus](https://pocket.nexus) homepage, [`site/pocket3d/`](./site/pocket3d/) the [3d.pocket.nexus](https://3d.pocket.nexus) homepage, [`site/microts/`](./site/microts/) the [microts.pocket.nexus](https://microts.pocket.nexus) docs and playground) |

### Building and testing

Emulator journeys require their external toolchains:

```sh
bun run test                  # contracts, compiler, packages, sims, and host suites
bun run golden                # deterministic WASM/web frame goldens
bun run e2e                   # PPSSPP journey
bun run e2e:vita              # Vita3K native-density journey
bun run site:build            # docs, playground, Stage, and landing build
bun run site:preview          # build, then serve the site at http://127.0.0.1:4173/
```

## Documentation

| Topic | Reference |
| --- | --- |
| First application | [Getting started](https://pocketjs.pocket.nexus/docs/getting-started/) |
| Frameworks, components, styling | [Frameworks](https://pocketjs.pocket.nexus/docs/frameworks/) · [Components](https://pocketjs.pocket.nexus/docs/components/) · [Styling](https://pocketjs.pocket.nexus/docs/styling/) |
| Runtime internals | [Architecture](https://pocketjs.pocket.nexus/docs/architecture/) · [Native contract](https://pocketjs.pocket.nexus/docs/native-contract/) |
| Targets and packaging | [Platform contracts](https://pocketjs.pocket.nexus/docs/platform-contracts/) · [Bundles and the app platform](./docs/PLATFORM.md) |
| Debugging and verification | [DevTools](./docs/DEVTOOLS.md) · [Determinism](./docs/DETERMINISM.md) |
| Components and themes | [PocketUI](./docs/POCKETUI.md) · [The runtime family](./docs/RUNTIMES.md) |
| Ahead-of-time compilation | [MicroTS](./microts/README.md) · [TypeScript support](./site/content/docs/typescript-support.md) |
| Complete examples | [`apps/`](./apps/) · [Blog](https://pocketjs.pocket.nexus/blog/) |

## Sponsors and Pocket Nexus

PocketJS is developed full-time with the support of its
[sponsors](https://github.com/sponsors/doodlewind), who are listed on
[the website](https://pocketjs.pocket.nexus/#sponsors).

PocketJS is built by [Pocket Nexus](https://pocket.nexus), an independent,
non-VC-backed lab that starts from this runtime to explore new possibilities in
computing, interaction and creation, so that the joy of creating belongs to
everyone. Its other projects are listed on the
[GitHub organization](https://github.com/pocket-nexus).

## Attribution

The original motion studies are by [yui540](https://yui540.com/). PocketJS
accepts yui540's two stated conditions for continued use: Motion Lab carries the
requested `(yui540)` on-screen credit, and any other yui540 animation requires
separate permission before it is ported. The accepted scope and
capture-maintenance rules are recorded in
[`apps/motions/ATTRIBUTION.md`](./apps/motions/ATTRIBUTION.md).

## License

PocketJS and MicroTS are [MIT licensed](./LICENSE). Inter is vendored under the
OFL in [`assets/fonts/`](./assets/fonts/).

Pocket3D, the files under [`devices/`](./devices/) and
[`engine/pocket3d/`](./engine/pocket3d/), is under the
[Pocket3D License](./engine/pocket3d/LICENSE). It grants what the MIT License grants,
with one more condition: **a distributed product that draws 3D scenes with
Pocket3D shows the Pocket3D title card when it starts**. PocketJS's own hosts
and the applications built on them are exempt. A separate written license
removes the condition: write to support@pocket.nexus.
