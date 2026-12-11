# Diorama bake

Offline pipeline that renders the 3D look of a 2D game into images. A game
recipe builds procedural geometry and materials in Blender, renders each piece
with Cycles under one light rig, and writes PNGs plus a kit manifest. The
runtime never rasterizes triangles: it composites the images at load time and
per frame.

| File | Role |
|---|---|
| `blender/diorama_bake.py` | Python module for recipe scripts: scene, Cycles, light rig, cameras, piece/shadow/pass renders, PNG output, geometry helpers |
| `pack.ts` | Bun script: checks the images of a kit, writes `images.json` entries, the normalised `kit.json` and a TypeScript constants module |

Requirements: **Blender 4.2 or later** (tested with **5.1.2**); its bundled
Python provides numpy, OpenImageIO and PyOpenColorIO. Bun for `pack.ts`.

## Commands

```sh
# Render: a recipe imports blender/diorama_bake.py and writes PNGs, kit.json, camera.json
Blender -b --factory-startup --python <recipe.py> -- <recipe args>

# Check and package (from the directory that holds tools/, or with its path)
bun tools/diorama/pack.ts <app>/kit/kit.json [--app <app>] [--ts <file.ts>] [--quantize]
```

`--app` defaults to the parent of the manifest's directory; `--ts` to
`kit.ts` next to the manifest. `--quantize` rewrites each psm 5 image that has
more than 256 RGBA colours with a 256-colour median cut (`tools/median-cut.ts`).

A recipe adds the module directory to `sys.path`:

```python
sys.path.insert(0, "<pocketjs>/tools/diorama/blender")
import diorama_bake as db
db.reset_scene()
db.setup_cycles(samples=256)
rig = db.light_rig(key_direction=(-0.5, -0.5, 0.71), key_strength=0.8)
db.render_piece("kit/post_top.png", [post], (16, 16), anchor=(8, 8), context=[floor])
db.render_shadow("kit/post_shadow.png", [post], (64, 64), anchor=(24, 24))
db.export_camera("kit/camera.json", db.ortho_camera((466, 466)), (466, 466))
```

## Kit space

**1 unit = 1 output pixel. x right, y down (screen order), z up from the floor
toward a top-down viewer.** Every function of the module takes and returns kit
coordinates; Blender world space is `(x, -y, z)`. A piece is modelled around
its own world position; `anchor` is the canvas point (px from the canvas's
top-left corner, pixel `(i, j)` covers `[i, i+1) x [j, j+1)`) that the
position maps to. The runtime draws the canvas with its top-left corner at
`position - anchor`.

`ortho_camera(size, anchor, at)` is a straight top-down orthographic camera
with `ortho_scale = max(w, h)`, so the kit point `at` lands on `anchor` and
one unit covers one pixel. `perspective_camera(size, eye, target, fov_y, up)`
places a perspective camera; `up` is the kit direction that appears toward
the image top (default `(0, -1, 0)`).

## Rendering

`setup_cycles` fixes the sample count (adaptive sampling off), the seed, a
1 px box pixel filter, OpenImageDenoise on the combined pass (albedo and
normal guides) and a transparent film. The device is the first GPU backend
Blender reports (Metal, OptiX, CUDA, HIP, oneAPI) or the CPU.

Each render runs at `supersample` times the canvas, is written as a 32-bit
multilayer OpenEXR and read back with OpenImageIO. **Downsampling is a box
filter over premultiplied values**; colour outputs are then divided by the
coverage (straight alpha). Before every render the view layer is updated and
persistent data is off, so object and light changes between renders take
effect.

`_Visibility` rules for one render: the listed `objects` are seen by the
camera; `context` objects stay in the scene for shadows, reflections and
bounce light but are invisible to camera rays; every other object leaves the
render.

### Light rig

`light_rig` creates two sun lamps and a world light and returns their values
for `kit.json`. Directions point toward the light, in kit space.

| Part | Parameters | Value on a white diffuse surface |
|---|---|---|
| Key sun | `key_direction`, `key_strength` S, `key_color`, `key_angle` (angular diameter, degrees) | S x cos(angle to the light); the Blender energy is S x pi |
| Fill sun | same, plus `fill_shadow` (default off) | as the key |
| World | `ambient_strength` A, `ambient_color`, `ambient_horizon` h, `ambient_ground` g | radiance A at the zenith, A x h at the horizon (linear in the direction's z), A x g below; a floor facing up receives A x (h + (1 - h) x 2/3) |

### View transform

`setup_cycles(view=...)` selects the transform from scene-linear colour to
the 8-bit display values of colour outputs, through Blender's OCIO config
(`sRGB` display). **`Standard` (default) is the sRGB curve on the value
clipped to 0..1**: one linear value maps to one display value, so a runtime
that multiplies or adds light reproduces the bake. `AgX` and `Filmic` compress
highlights and desaturate bright colours; use them only for pieces that are
alpha-composited and never relit. Data outputs (normals, irradiance,
shadows) bypass the transform.

### Outputs and encodings

All PNGs are 8-bit, written by the module (adaptive row filters, no colour or
text chunks), straight (not premultiplied) alpha.

| Function | PNG | Encoding |
|---|---|---|
| `render_piece` | RGBA (RGB when `opaque`) | RGB = display colour, A = coverage x `mask`. An opaque piece is composited over black. |
| `render_shadow` | RGBA | RGB = 0, A = darkness d. Drawn alpha-over, it multiplies the floor by (1 - d). |
| `render_passes` `normal` | RGBA | RGB = n x 0.5 + 0.5, n = unit camera-space normal, **x right, y down, z toward the viewer**; A = coverage |
| `render_passes` `diffuse` | RGBA | RGB = (Diffuse Direct + Diffuse Indirect) / `diffuse_scale`, linear (default scale 2: 255 means irradiance 2.0); A = coverage |
| `render_passes` `glossy` | RGBA | RGB = view transform of (Glossy Direct + Glossy Indirect) x Glossy Color; A = coverage |
| `render_passes` `alpha` | RGB | grey = coverage |

Pass values are averages over the covered part of each pixel. Cycles divides
its light passes by the material colour, so the diffuse output is the
irradiance a white-albedo surface receives. Pixels covered less than half
are clamped to the largest diffuse value of the other pixels (sample noise
divided by a small coverage).

**Shadow.** `render_shadow` hides the casters from the camera and puts a
shadow-catcher plane at `floor_z`. Its Shadow Catcher pass is
q = light with casters / light without casters, which contains the cast
shadow of every shadow-casting lamp and the occlusion of the world light.
Options:

- `ao`, `ao_distance`: adds a contact term from the Ambient Occlusion pass,
  q x (1 - ao x (1 - AO)) with rays of `ao_distance` px.
- `mask`: multiplies the darkness.
- `weight`: darkness = 1 - (1 - d)^weight. Pieces that tile along a line (a
  wall in a run of walls) render the shadow of the whole run and take
  weights that sum to 1 between neighbours; the product of their (1 - d)
  equals the run's own shadow.
- `feather`: fades the darkness to 0 over that many px at the canvas edges.
  A message names any shadow whose darkness reaches the canvas edge.

Bounce light that brightens the floor (q > 1) is dropped.

**Camera.** `export_camera(path, camera, size)` writes
`pocket-diorama-camera/1`:

| Field | Value |
|---|---|
| `projection` | `"orthographic"` or `"perspective"` |
| `viewport` | `[w, h]` px |
| `view` | 4x4 world (kit) to camera, camera space as Blender's: x right, y up, looking along -z |
| `projectionMatrix` | 4x4 camera to clip, OpenGL clip volume (-1..1) |
| `viewProjection` | `projectionMatrix x view` |
| `screenFromWorld` | viewport transform x `viewProjection`: `(sx, sy, sz, sw)` gives the pixel `(sx / sw, sy / sw)`, origin top-left, y down |
| `position`, `near`, `far`, `orthoScale` or `fovY` | camera parameters |

Matrices are row-major (16 numbers, row by row) and act on column vectors
`(x, y, z, 1)` in kit space.

## kit.json

```json
{
  "format": "pocket-diorama-kit/1",
  "unit": "px",
  "light": { "direction": [-0.499, -0.499, 0.709], "key": {}, "fill": {}, "ambient": {} },
  "camera": "kit/camera.json",
  "pieces": {
    "wall_h_top": { "image": "kit/wall_h_top.png", "size": [64, 16], "anchor": [32, 8], "role": "over", "psm": 3 },
    "gem": { "image": "kit/gem_00.png", "size": [32, 32], "anchor": [16, 16], "role": "frames", "frames": ["kit/gem_00.png"], "psm": 3 }
  }
}
```

Image and camera paths are relative to the app directory: they are the
names the app source uses and the keys of `images.json`.

| Field | Meaning |
|---|---|
| `light.direction` | unit vector toward the key light, kit space; the other `light` fields are the `light_rig` values |
| `size` | canvas `[w, h]` px; every frame of a piece has this size |
| `anchor` | canvas point drawn at the piece's position |
| `role` | `base` opaque background; `over` alpha-over sprite; `shadow` darkness in A, multiplies what is under it; `frames` a sprite whose `frames` list the images by index; `lut` data for runtime shading (see `encoding`); `overlay` alpha-over layer above everything; `particle` sprite for particles |
| `psm` (optional) | pixel format of the image in the app bundle, default 3 |
| `encoding` (optional) | text describing a `lut` image's channels |

## Pixel formats and images.json

`pack.ts` writes one `images.json` entry `{ "psm": N }` per image and keeps
the other entries and fields of the file.

| psm | Format | Notes |
|---|---|---|
| 0 | RGB565 (stored B5:G6:R5) | the image must be opaque; channels are truncated to 5/6/5 bits |
| 2 | RGBA4444 | |
| 3 | RGBA8888 | exact bytes; use for LUTs |
| 5 | 8-bit palette (PSM_T8), 256 RGBA entries | the build quantizes images with more than 256 colours; `--quantize` does it beforehand |

Every image side is a power of two **no larger than `TEX_MAX_DIM` (512)**;
`pack.ts` rejects other sizes before the build does.

## kit.ts

`pack.ts` writes `export const` values only, inside the MicroTS model
subset, typed with `i32`, `f64`, `string` and their arrays from
`@pocketjs/framework/solid/std`:

- `KIT_LIGHT_DIRECTION: f64[]`; with a camera, `KIT_CAMERA_PROJECTION`,
  `KIT_CAMERA_VIEWPORT: i32[]`, `KIT_CAMERA_SCREEN_FROM_WORLD: f64[]`.
- Per piece `<NAME>`: `<NAME>_IMAGE`, `<NAME>_ROLE`, `<NAME>_SIZE: i32[]`,
  `<NAME>_ANCHOR` (`i32[]` when integral, else `f64[]`), and for frame sets
  `<NAME>_FRAMES: string[]`, `<NAME>_FRAME_COUNT: i32`.

The build collects image names from string literals of every imported
module, so importing the constants bundles the images.
