# PlayStation 3 Runtime (`ps3-runtime`)

File-loaded PocketJS runtime for PlayStation 3 (`powerpc64-sony-ps3`, Cell PPU big-endian ELFv1) using an RSX hardware GPU backend, QuickJS, and a built-in TCP hot-reload debug shell.

## Architecture

- **Host contract**: `hosts/ps3-runtime/pocket.host.json` (`1920x1080` panel, `640x360` and `480x272` logical viewports, `rasterDensity: 3`, `60 Hz`, DualShock 3 buttons + dual analog sticks, baked 3x glyphs, physics).
- **RSX GPU driver**: `platforms/ps3/rsx_driver.{h,c}` + NV40 vertex/fragment shaders (`platforms/ps3/shaders/ui.{vp,fp}`) compiled with `cgcomp -a` and linked via `pocket_renderer_v1` / `pocket_display_output_v1` (`--features host-backend,host-hooks`).
  - Hardware-rasterized 2D triangles and quads with per-command `rsxSetScissor`, linear `A8R8G8B8` image textures, and 1-byte-per-texel `B8` remapped glyph coverage atlases (up to `2048x2048` pages) in a 48 MiB RSX VRAM LRU cache.
  - Renders natively at the TV's physical resolution (1080p / 720p) with aspect-preserving hardware scaling.
- **RSX 3D PBR engine & Three.js r187 adapter**: `platforms/ps3/rsx3d.{h,c}`, `platforms/ps3/rsx3d_js.{h,c}`, NV40 3D shaders (`platforms/ps3/shaders/{pbr3d,sky3d,unlit3d}.{vp,fp}`), and `platforms/ps3/three-rsx-renderer.ts`.
  - Renders 3D scenes into the active `1920x1080` RSX surface with `Z24S8` hardware depth/stencil before compositing the PocketJS 3x Retina UI overlay transparently on top.
  - Supports real `three@0.187.0` scenes (`Mesh`, `InstancedMesh`, `Points`, `Line`, `DataTexture`, PBR metallic/roughness + Schlick Fresnel + ACES filmic tone mapping + studio IBL reflection map, directional + 3 point + hemisphere lights, exponential fog, atmospheric sky dome, and hardware-stenciled planar mirror reflections).
  - Showcase app: `apps/ps3-three-showcase/` (4 interactive demos switchable with `L1`/`R1`).
- **Closed-loop DevShell**: `platforms/ps3/devshell.{h,c}` listens on non-blocking TCP port `8623` for in-place bundle hot-reload (`RELOAD <len> [save|ram]`), native RSX front-buffer screenshots (`SHOT`), synthetic input injection (`INPUT`), `STATUS`, `LOG`, and `EXIT`.

## Build

Requires local Rust nightly (`rustup toolchain install nightly-2026-07-02` + `rust-src`) and Docker (`docker pull hldtux/ps3dev:latest`).

```bash
bun tools/pocket.ts build --target ps3 --out .pocket-build/ps3-runtime
```

Outputs `EBOOT.BIN` (Fake NPDRM SELF via `fself -n`), `pocketjs-ps3.pkg` (`POCKETJS1`), and `runtime.json`.

## Closed-Loop Workflow (`tools/ps3-dev.ts`)

```bash
# Deploy updated EBOOT.BIN via webMAN MOD FTP + launch
bun tools/ps3-dev.ts deploy-eboot .pocket-build/ps3-runtime/runtime/EBOOT.BIN

# Compile & hot-reload in-place over TCP :8623 (no XMB exit)
bun tools/ps3-dev.ts push apps/ps3-three-showcase --persist
bun tools/ps3-dev.ts push apps/pocketui
bun tools/ps3-dev.ts watch apps/ps3-three-showcase

# Inspect live status, capture native 1080p PNG screenshot, inject DualShock 3 input
bun tools/ps3-dev.ts status
bun tools/ps3-dev.ts shot .pocket-build/validation/ps3/shot.png
bun tools/ps3-dev.ts input right --frames=2
```
