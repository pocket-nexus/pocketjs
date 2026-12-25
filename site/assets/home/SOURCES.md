# Homepage captures

Screen captures and clips used by `site/home.html`. Each file is a resized or
re-encoded copy of an existing capture; the source path names where the
original lives.

| File | Source |
| --- | --- |
| `tab5-home.webp`, `tab5-hn.webp`, `tab5-youtube.webp` | pocket-nexus/pocket-shell `shells/3ds/media/hw/tab5/` (M5Stack Tab5) |
| `touch-home.webp`, `touch-home2.webp` | pocket-nexus/pocket-shell `shells/touch/media/` |
| `settings.webp`, `gallery.webp` | this repository, `assets/screenshots/` (PSP) |
| `pspman.webp` | `site/assets/showcase/pspman.png` before the redesign; PSPMAN by ObsoleteSony |
| `octane-music-leaf-state.webp`, `octane-stats-mission-control.webp` | `site/assets/blog/` |
| `ui-pocket.webp`, `ui-classic.webp`, `ui-xp.webp`, `ui-aqua.webp` | the gallery (`apps/pocketui`) on the simulation host: `bun tools/pocketui-sim.ts --target ps3-runtime` at 640×360, drawn at 3× and resized to 1280×720; the four quadrants of `assets/screenshots/pocketui-themes.webp` |
| `lody-pocket.webp` | the Pocket quadrant of pocket-nexus/pocket-lody `docs/pocket-lody-themes.webp` |
| `omarchy-thor-tiles.webp` | pocket-nexus/omarchy-pocket `site/public/shots/thor/tile4-top.webp` (AYN Thor, upper screen) |
| `omarchy-applets-169.webp` | the top 16:9 of pocket-nexus/omarchy-pocket `docs/media/applets.webp` |
| `zero-*.mp4` | pocket-nexus/pocket-zero-tools `docs/media/*.gif`, re-encoded as H.264 |
| `screens/*.webp` | drawn, not captured: `site/screens/hello.tsx` rendered by the WebAssembly core at each screen's pixels (`bun site/screens/render.ts`); the facts each frame prints and their sources are in `site/screens/devices.ts` |
| `motions-53.gif` | `assets/screenshots/motions-53.gif`: yui540's studies, with the `(yui540)` credit on every frame (`apps/motions/ATTRIBUTION.md`) |
