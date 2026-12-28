Over the past year, PocketJS ran a lot of hardware experiments we were genuinely proud of — and quietly frustrated by afterward.

We pushed the same UI engine onto a 2004 Sony PSP, bare-metal UEFI, a [Nokia E7 running Symbian Belle](/blog/pocketjs-on-symbian/), [Windows CE on a Meizu M8](/blog/pocketjs-on-windows-ce/), [the first iPhone](/blog/pocketjs-on-the-first-iphone/), and a [BlackBerry Classic](/blog/blackberry-classic/). Then we moved into the ESP32 development-board ecosystem. Then our collaboration with M5Stack brought a lineup of dedicated hardware products — Tab5, StickS3, CoreP4X, AtomS3, StopWatch — each with its own display bus, touch controller, power management IC, sensor set, and memory budget.

From retro handhelds and bare-metal boot environments to bare MCUs and commercial embedded hardware, the spectrum got wide fast. And once it got that wide, a structural problem stopped being theoretical: **far too much real hardware adaptation work never accumulated.**

## The graveyard of working forks

Whenever someone wanted to bring up a new board or a niche piece of hardware on PocketJS, the workflow looked roughly the same:

1. Fork `pocketjs`.
2. Patch a few lines of runtime glue to get the panel initialized, the touch coordinates oriented, and the framebuffer within RAM limits; drop a board-specific CMake tree and `sdkconfig` beside it; wire up a handful of one-off native callbacks for the demo.
3. Get pixels on glass, film a video — and watch the branch freeze in place.

Even when a community contributor wanted to upstream their port, we had no good way to accept it. Maintainers didn't own the board on their desk, CI couldn't run against private peripheral wiring, and the PR almost always mixed engine tweaks, vendor SDK build files, and demo-specific logic into one diff. Merging it risked turning the core repository into an unmaintainable pile of mutually incompatible board hacks; rejecting it left genuine engineering effort stranded in a fork.

The arrival of frontier coding agents made this waste even more visible. Modern agents are remarkably good at brute-forcing a one-off bring-up: hand an agent a schematic and a fork, and it can hack through CMake, display initialization, and driver glue until a firmware image boots on your exact board. Without a durable boundary underneath, though, all of that work is disposable. Upgrade the core engine, swap the screen, or move to a sibling board, and the fork is dead weight — you start over and burn the same effort again.

If PocketJS was going to keep spanning devices this far apart, we needed an architecture where hardware bring-up actually compounds instead of evaporating.

## Bridging the chasm: one app model, composable external targets

The change we just landed in [`pocketjs`](https://github.com/pocket-nexus/pocketjs) and [`@pocketjs/targets`](https://github.com/pocket-nexus/pocket-targets) draws a hard line between **stable application infrastructure** and **open-ended hardware assembly**, connected by two narrow contracts.

<svg viewBox="0 0 760 330" width="100%" role="img" aria-label="Architecture diagram showing a single PocketJS application model at the top, connected through pocket.host.json capability contracts to the PocketJS core engine and CLI, which connects through defineHostTarget and PocketNativeModule build contracts to two families of targets below: fixed platforms such as PSP, UEFI, Symbian and Desktop, and composable hardware packages in @pocketjs/targets such as ESP-IDF and M5Stack boards, Sifli boards, and community targets." font-family="ui-monospace,SFMono-Regular,Menlo,monospace">
  <rect x="0" y="0" width="760" height="330" rx="12" fill="#0b0f1a"/>
  <rect x="130" y="20" width="500" height="52" rx="10" fill="#111827" stroke="#34d399" stroke-width="1.5"/>
  <text x="380" y="42" fill="#f1f5f9" font-size="13" font-weight="700" text-anchor="middle">Unified Application Model</text>
  <text x="380" y="60" fill="#94a3b8" font-size="11" text-anchor="middle">Solid / Vue Vapor / Octane + @pocketjs/framework/*  ·  write once</text>

  <path d="M380 72 L380 106" stroke="#475569" stroke-width="1.5"/>
  <path d="M380 106 l-5 -8 M380 106 l5 -8" stroke="#475569" stroke-width="1.5" fill="none"/>
  <text x="394" y="93" fill="#34d399" font-size="11">pocket.host.json (what the machine is)</text>

  <rect x="90" y="108" width="580" height="62" rx="10" fill="#111827" stroke="#38bdf8" stroke-width="1.5"/>
  <text x="380" y="132" fill="#f1f5f9" font-size="13" font-weight="700" text-anchor="middle">pocketjs core  ·  UI infrastructure</text>
  <text x="380" y="152" fill="#94a3b8" font-size="11" text-anchor="middle">no_std Rust engine · layout · Tailwind compiler · MicroTS AOT · pocket CLI</text>

  <path d="M235 170 L205 212" stroke="#475569" stroke-width="1.5"/>
  <path d="M205 212 l9 -4 M205 212 l1 -10" stroke="#475569" stroke-width="1.5" fill="none"/>
  <path d="M525 170 L555 212" stroke="#475569" stroke-width="1.5"/>
  <path d="M555 212 l-9 -4 M555 212 l-1 -10" stroke="#475569" stroke-width="1.5" fill="none"/>
  <text x="380" y="198" fill="#a78bfa" font-size="11" text-anchor="middle">defineHostTarget() + PocketNativeModule (how the firmware is built)</text>

  <rect x="24" y="214" width="336" height="94" rx="10" fill="#111827" stroke="#64748b" stroke-width="1.5"/>
  <text x="192" y="238" fill="#f1f5f9" font-size="12" font-weight="700" text-anchor="middle">Fixed-Hardware Platforms</text>
  <text x="192" y="258" fill="#94a3b8" font-size="11" text-anchor="middle">PSP · Vita · UEFI · Symbian · Desktop</text>
  <text x="192" y="278" fill="#64748b" font-size="10.5" text-anchor="middle">one known machine profile per platform</text>
  <text x="192" y="294" fill="#64748b" font-size="10.5" text-anchor="middle">same host contract, zero board-matrix churn</text>

  <rect x="400" y="214" width="336" height="94" rx="10" fill="#111827" stroke="#a78bfa" stroke-width="1.5"/>
  <text x="568" y="238" fill="#f1f5f9" font-size="12" font-weight="700" text-anchor="middle">@pocketjs/targets &amp; Community Packages</text>
  <text x="568" y="258" fill="#94a3b8" font-size="11" text-anchor="middle">kits/ (esp-idf, sifli, …) + targets/ + modules/</text>
  <text x="568" y="278" fill="#64748b" font-size="10.5" text-anchor="middle">M5Stack Tab5 · StickS3 · CoreP4X · AtomS3 · StopWatch</text>
  <text x="568" y="294" fill="#64748b" font-size="10.5" text-anchor="middle">versioned npm packages · managed or bare native build</text>
</svg>

### 1. `pocketjs` stays UI infrastructure

The main repository no longer tries to hold every board support package in the world inside one tree. It owns the [core runtime architecture](/docs/architecture/) — the `#![no_std]` Rust engine, framework adapters (`solid-js`, Vue Vapor, Octane), compile-time Tailwind and font pipelines, MicroTS AOT compiler, and the [`pocket` CLI](/docs/cli/) — plus two tight extension surfaces:

- **`pocket.host.json` (what a machine *is*)**: A declarative contract describing a device's physical reality — viewport geometry, pixel format, input capabilities, memory profile, and host bridge fields. The compiler checks an application against the host contract before anything touches flash.
- **`defineHostTarget()` (how external targets plug in)**: Any external package that implements the host target interface hooks straight into `pocket build` and `pocket dev` on equal footing with built-in targets.

### 2. `@pocketjs/targets` turns hardware bring-up into composable packages

To handle the open-ended combinatorics of embedded boards and peripherals, we created [`@pocketjs/targets`](https://github.com/pocket-nexus/pocket-targets) as a separate repository and npm package with three layers:

- **`PocketNativeModule`**: A display driver, touch controller, IMU, power monitor, or board BSP is defined as a self-contained native module carrying its dependency graph, native lifecycle hooks, build-system mount points (ESP-IDF CMake/Kconfig, Sifli SCons, Cargo, CMake, Zephyr), and typed bridge fields.
- **`kits/`**: Each SDK family shares one build, AOT workspace generation, and flashing mold — `kits/esp-idf` and `kits/sifli` are already in the tree — so individual boards don't copy-paste hundreds of lines of build plumbing.
- **`targets/`**: A specific development board becomes a small declarative target that composes its base BSP with optional peripheral modules.

For an app targeting an M5Stack Tab5, you no longer maintain a forked ESP-IDF project tree just to wire up the display, touch panel, and peripherals. Your entire target configuration looks like this:

```ts
// pocket.host.config.ts
import { defineHostConfig } from "@pocketjs/framework/host-config";
import {
  m5stackTab5,
  m5stackTab5Peripherals,
} from "@pocketjs/targets/m5stack-tab5";

export default defineHostConfig({
  host: m5stackTab5.compose({
    modules: [m5stackTab5Peripherals],
  }),
  app: {
    id: "dev.pocketjs.tab5.hello",
    title: "Tab5 Hello",
    version: "0.1.0",
    entry: "main.tsx",
    output: "tab5-hello",
    framework: "solid",
    viewport: { fixed: { logical: [640, 360], presentation: "native" } },
    features: ["input.touch", "text.glyphs.baked"],
    tickHz: 60,
  },
});
```

From there, `pocket build --deploy` resolves the module DAG, generates the native glue, builds either a QuickJS bundle or a MicroTS Rust AOT firmware image, and flashes the device over USB. And if you already own a bare native C/C++ firmware project and want to keep full control of your build tree, `pocket-targets-sync` emits a generated autolink file you pull into `CMakeLists.txt` with a single `include`.

This is already running on real silicon across a wide hardware spread. We migrated the BSPs for all five M5Stack boards — from the dual-core ESP32-P4 Tab5 with a 1280×720 MIPI-DSI touch screen, to StickS3, CoreP4X, StopWatch, and the **no-PSRAM** AtomS3 — out of our product firmware repo and into `@pocketjs/targets`:

- `tab5-hello` (3 application files on ESP32-P4, JS mode): **60.0 fps** on hardware, **4.57 ms** worst-case frame time.
- Decoupled pure-UI `tab5-factory` (MicroTS AOT): **36 s** build, **30.0 fps** on hardware with zero skipped frames, zero errors, and **27.7 MB** free PSRAM.
- `sticks3-demos` (AOT): **22 s** build; `atoms3-factory` (AOT, no PSRAM): **23 s** build.

Whether the silicon underneath is a 2004 PSP, bare-metal UEFI, a Symbian phone, a Sifli wearable SoC, or a no-PSRAM ESP32-S3 cube, **the application layer sees one consistent PocketJS application model** — and every board adaptation finally lands as a versioned, reviewable artifact instead of a one-off fork.

## Why this matters even more in the era of coding agents

There is an obvious question to ask right now: if frontier coding agents can already write low-level C drivers and embedded apps on demand, why bother building a unified application model and target package layer at all?

Because **watching an agent burn tokens on embedded projects reveals where the real cost actually lives.**

Agents rarely struggle with product logic — a timer state machine, a telemetry dashboard, a menu flow. What drains context windows and turns sessions into loops are two completely different things:

1. **Redoing hardware bring-up from scratch**: Every new project forces the agent to rediscover pin mappings, display init sequences, BGR565 vs RGB565 byte order, partition tables, Kconfig flags, and stack/heap ceilings.
2. **Redundant per-device porting and verification**: Without a unified application model and machine-checked capability contract, moving an app from one board to another means burning another wave of tokens rewriting UI glue and re-running manual device verification on every target.

Splitting hardware targets out under a unified application model flips both economics:

- **Zero wasted tokens on solved bring-up**: Once a board target or peripheral module is packaged and verified on silicon, an agent stops spending context on low-level plumbing and goes straight to building software.
- **Write once, travel across the spectrum without redundant verification**: Because an app targets the PocketJS application model and is checked against `pocket.host.json`, a single creation naturally carries across the broad range of devices PocketJS supports — without burning tokens re-porting and re-testing the same app for every piece of hardware.

Instead of disappearing inside a throwaway fork, every session's output now compounds — either as portable software at the top, or as a reusable hardware target at the bottom.

## Build for your hardware — and share it with everyone else

This architecture unlocks two things we've wanted from the beginning of PocketJS, and we'd love for you to try both.

**First, try creating software for whatever hardware you want to hack on — especially with the companion PocketJS agent skill we are shipping alongside this workflow.**
The best part of building on shared infrastructure is that your software is no longer trapped on the exact board sitting on your desk. When you build a tool, instrument panel, or mini-game for *your* hardware and share the repo, **it is immediately useful even to people who do not own the exact same device** — they can point it at another supported board, a handheld, or the desktop preview and run it straight away.

**Second, we can now actually welcome and retain community hardware contributions.**
If you bring up a board on your bench, you don't need to open a massive PR touching core engine internals:

- **Adding a board?** Contribute a thin declarative target to [`@pocketjs/targets`](https://github.com/pocket-nexus/pocket-targets) — or publish it directly under your own npm scope.
- **Wrapping a sensor, display, or bus driver?** Package it as a `PocketNativeModule` so anyone can pull it in with `.compose()`.
- **Bringing in a new chip SDK or retro platform?** Implement `defineHostTarget()` as a standalone kit or target package.

The core stays small, deterministic, and verifiable. The hardware ecosystem around it can finally grow as wide as the devices people actually care about.

Check out [pocketjs](https://github.com/pocket-nexus/pocketjs) and [pocket-targets](https://github.com/pocket-nexus/pocket-targets), dig into the [architecture docs](/docs/architecture/) and [ESP-IDF guide](/docs/esp-idf/), and keep an eye out for the companion agent skill — we'd love to see what you build for the hardware on your desk, and see it run on everyone else's too.
