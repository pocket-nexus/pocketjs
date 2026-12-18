# Graphics kernels and DrawList renderers

`gfx/` holds the repository's hardware graphics code in two layers:

- **DrawList renderers** that implement `pocket-drivers` (or the C driver ABI)
  over `pocket-render` to render PocketJS 2D user interfaces.
- **Pocket3D device kernels** — reusable hardware-native GPU mechanisms shared
  by PocketJS hosts and Pocket3D engines, with no dependency on scene formats,
  PlaceIR, BSP, materials or game policy.

## DrawList renderers

| Path | Crate / C driver | Backend |
| --- | --- | --- |
| [`gles/`](gles/README.md) | `pocket-gles`, `pocket-gles1`, `pocket-gles2` | OpenGL ES 1.1 and ES 2 DrawList traversal and pipelines |
| [`wgpu/pocket-wgpu-render`](wgpu/pocket-wgpu-render/README.md) | `pocket-wgpu-render` | Native wgpu DrawList renderer (no dependency on `Ui`, `pocketjs-core` or `pocket3d`) |
| [`psp/pocket-psp-render`](psp/pocket-psp-render/README.md) | `pocket-psp-render` | PSP GE DrawList renderer with deferred submission and optional zero-copy uploads |
| [`vita/pocket-vita-render`](vita/pocket-vita-render/README.md) | `pocket-vita-render` | PS Vita GXM / vita2d DrawList renderer with bounded revision caches |
| [`3ds/pocket-3ds-pica`](3ds/pocket-3ds-pica/README.md) | `pocket_pica_driver.h`, `src/driver.c` | Nintendo 3DS citro3d / PICA200 C ABI renderer and display output |
| `esp-idf/render-ppa` | `pocket-render-esp-ppa` | ESP32-P4 PPA hardware-accelerated DrawList renderer |
| `sifli/render-epic` | `pocket-render-sifli-epic` | SiFli SF32LB5x EPIC DrawList renderer |
| `hpm/render-gpu` | `pocket-render-hpm-gpu` | HPM6880 VG-Lite (GC555) and PDMA hybrid DrawList renderer |
| `aic/render-ge2d` | `pocket-render-aic-ge2d` | ArtInChip D12x/D13x GE2D DrawList renderer |

## Pocket3D device kernels

Pocket3D is a family of mechanisms for building purpose-built 3D compilers and
runtimes. PocketJS hosts the reusable hardware substrate and toolchain pins.
These kernels have no dependency on PlaceIR, BSP, materials or game policy.

| Kernel | Shared mechanism | Actual callers |
| --- | --- | --- |
| [`vita/pocket-vita-gxm`](vita/pocket-vita-gxm/README.md) | GXM memory, patching, targets, descriptors | `pocket-vita-render`, Atlas, OpenStrike |
| [`psp/pocket-psp-ge`](psp/pocket-psp-ge/README.md) | GE frame storage, byte swizzle, cache publication | PocketJS host (`pocket-psp-render`), Atlas cooker/runtime, OpenStrike |
| [`3ds/pocket-3ds-pica`](3ds/pocket-3ds-pica/README.md) (`include/pocket_pica.h`) | PICA200 texture storage and complete mip publication | PocketJS host, OpenStrike, Atlas |

The browser WebGPU kernel (`pocket-web-wgpu`), desktop 3D libraries, examples
and engine ownership map live under [`engine/pocket3d/`](../engine/pocket3d/README.md).

Do not normalize GE, PICA and GXM into one GPU API. Compilers must be able to
see their costs and constraints. Extract another mechanism only after concrete
callers establish its contract. The caller owns GPU completion and retirement;
no implicit waits hide these obligations.

## License

All files under `gfx/` are under the [MIT License](../LICENSE).
