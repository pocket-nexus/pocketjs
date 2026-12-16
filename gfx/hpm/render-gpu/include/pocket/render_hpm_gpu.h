#pragma once
#include <stdbool.h>
#include "pocket_drivers.h"
/* newlib may expose a legacy `quad` macro before this header. */
#ifdef quad
#undef quad
#endif
#ifdef __cplusplus
extern "C" {
#endif

/* Device-specific translation seam between the HPM6880 renderer and the
 * VG-Lite (GC555) + PDMA executor. The renderer plans every command against
 * pocket_hpm_gpu_caps and never submits one the capabilities exclude.
 * Rectangles and points are physical pixels of the target bound by begin.
 * Commands run in submission order; fence and end return after every submitted
 * command completed. */

/* pocket_hpm_gpu_caps.flags */
#define POCKET_HPM_GPU_FILL_OPAQUE (1u << 0)
#define POCKET_HPM_GPU_FILL_ALPHA (1u << 1)
#define POCKET_HPM_GPU_A8_BLEND (1u << 2)
#define POCKET_HPM_GPU_GRADIENT (1u << 3)
#define POCKET_HPM_GPU_GRADIENT_ALPHA (1u << 4)
#define POCKET_HPM_GPU_GRADIENT_CLIP (1u << 5)
/* Axis-aligned blits of registered textures. */
#define POCKET_HPM_GPU_BLIT (1u << 6)
/* Axis-aligned blits honor POCKET_HPM_GPU_MIRROR_Y. */
#define POCKET_HPM_GPU_BLIT_MIRROR_Y (1u << 7)
/* Four-point affine/projective blits of registered textures. */
#define POCKET_HPM_GPU_BLIT_QUAD (1u << 8)
/* Four-point solid vector fills (arbitrary convex quads). */
#define POCKET_HPM_GPU_FILL_QUAD (1u << 9)
/* Blits apply the RGB of the modulate color. */
#define POCKET_HPM_GPU_BLIT_MODULATE (1u << 10)
/* register_texture accepts PocketJS portable `POCKET_TEX_FORMAT_*` layouts. */
#define POCKET_HPM_GPU_PORTABLE_TEXTURES (1u << 11)
/* Executor copies/owns registered texture storage, so portable textures stay
 * valid for deferred frames after render() returns. */
#define POCKET_HPM_GPU_OWNED_TEXTURES (1u << 12)
/* Axis-aligned blits accept fractional sub-texel source UV windows (src_uv). */
#define POCKET_HPM_GPU_BLIT_SUBTEXEL (1u << 13)

typedef struct {
  size_t struct_size;
  uint32_t flags;
  /* Largest extent per axis one transaction addresses. */
  uint32_t coordinate_limit;
  /* Required row stride alignment in bytes for A8 mask planes (16 on GC555). */
  uint32_t mask_row_align;
  /* Bytes of each of the two A8 planes; RGB565 pixels of each of the two
   * fallback tiles. */
  size_t mask_bytes;
  size_t tile_pixels;
  /* Physical pixels below which an operation stays on the CPU. */
  uint32_t min_fill;
  uint32_t min_gradient;
  uint32_t min_blend;
  uint32_t min_blit;
} pocket_hpm_gpu_caps;

#define POCKET_HPM_GPU_OP_FILL 1u
#define POCKET_HPM_GPU_OP_FILL_ALPHA 2u
#define POCKET_HPM_GPU_OP_FILL_QUAD 3u
#define POCKET_HPM_GPU_OP_BLEND_A8 4u
#define POCKET_HPM_GPU_OP_GRADIENT 5u
#define POCKET_HPM_GPU_OP_BLIT 6u
#define POCKET_HPM_GPU_OP_BLIT_QUAD 7u
#define POCKET_HPM_GPU_OP_TILE_OUT 8u
#define POCKET_HPM_GPU_OP_TILE_IN 9u
#define POCKET_HPM_GPU_OP_FENCE 10u

#define POCKET_HPM_GPU_MIRROR_X (1u << 0)
#define POCKET_HPM_GPU_MIRROR_Y (1u << 1)
#define POCKET_HPM_GPU_LINEAR (1u << 2)
#define POCKET_HPM_GPU_SUBTEXEL_UV (1u << 3)

/* Matches pocket_spec::GradDir. */
#define POCKET_HPM_GPU_GRAD_TO_BOTTOM 0u
#define POCKET_HPM_GPU_GRAD_TO_RIGHT 1u
#define POCKET_HPM_GPU_GRAD_TO_TOP 2u
#define POCKET_HPM_GPU_GRAD_TO_LEFT 3u

typedef struct {
  uint32_t x, y, w, h;
} pocket_hpm_gpu_rect;

typedef struct {
  int32_t x0, y0, x1, y1;
} pocket_hpm_gpu_bounds;

typedef struct {
  int32_t x, y;
} pocket_hpm_gpu_point;

/* Colors are packed ABGR words (0xAABBGGRR), matching PocketJS DrawList and
 * VG-Lite vg_lite_color_t.
 * - FILL / FILL_ALPHA write `color` over `dst`.
 * - FILL_QUAD fills the convex quad `quad[0..4]` with `color`, clipped to `clip`.
 * - BLEND_A8 blends `color` through the A8 window starting at `mask_offset` in
 *   plane `mask` with row stride `mask_stride` bytes (aligned to mask_row_align).
 * - GRADIENT renders a two-stop linear gradient (`grad_from` -> `grad_to` along
 *   `grad_dir`) over `grad_bounds` (signed physical coordinates of the full
 *   unclipped gradient box), clipped to `clip`.
 * - BLIT scales `src` texels (or `src_uv` texel coordinates `[u0, v0, u1, v1]`
 *   when `POCKET_HPM_GPU_SUBTEXEL_UV` is set in `flags`) from registered
 *   `texture` onto `dst`, clipped to `clip`; `color` is ABGR modulate.
 * - BLIT_QUAD maps `src` edges onto `quad` (TL, BL, BR, TR), clipped to `clip`.
 * - TILE_OUT copies `clip` from target into packed RGB565 tile `tile`.
 * - TILE_IN copies packed RGB565 tile `tile` back over `dst`. */
typedef struct {
  uint32_t op, flags;
  pocket_hpm_gpu_rect dst, clip, src;
  float src_uv[4];
  pocket_hpm_gpu_bounds grad_bounds;
  pocket_hpm_gpu_point quad[4];
  uint32_t color;
  uint32_t grad_from, grad_to, grad_dir;
  uint32_t texture;
  uint32_t mask, mask_offset, mask_stride;
  uint32_t tile;
} pocket_hpm_gpu_cmd;

/* Portable texture descriptor: `format` is a `POCKET_TEX_FORMAT_*` code; `POCKET_TEX_FORMAT_INDEXED8` carries
 * a 1024-byte RGBA palette. */
typedef struct {
  size_t struct_size;
  uint32_t format;
  uint32_t width, height;
  const uint8_t *pixels;
  size_t pixel_bytes;
  const uint8_t *palette;
} pocket_hpm_gpu_texture;

typedef struct {
  size_t struct_size;
  void *context;
  int32_t (*caps)(void *, pocket_hpm_gpu_caps *);
  int32_t (*begin)(void *, uint64_t target, uint32_t width, uint32_t height);
  int32_t (*submit)(void *, const pocket_hpm_gpu_cmd *, size_t);
  int32_t (*fence)(void *);
  int32_t (*end)(void *);
  uint8_t *(*mask)(void *, uint32_t plane, size_t *length);
  uint16_t *(*tile)(void *, uint32_t tile, size_t *length);
  int32_t (*register_texture)(void *, const pocket_hpm_gpu_texture *, uint32_t *id);
  void (*release_texture)(void *, uint32_t id);
  /* Optional: kick queued commands to hardware asynchronously without waiting. */
  int32_t (*flush)(void *);
} pocket_hpm_gpu_ops;

typedef struct {
  size_t struct_size;
  /* Physical pixels per logical pixel: 0 for auto (target / viewport), or 1..4. */
  uint32_t scale;
  /* Textures registered with the executor at once. */
  uint32_t max_textures;
} pocket_render_hpm_gpu_config;

typedef struct pocket_render_hpm_gpu pocket_render_hpm_gpu;
/* Config and ops are copied. The ops context must outlive this renderer. Call
 * destroy only after runtime destruction/unregistration. */
pocket_render_hpm_gpu *pocket_render_hpm_gpu_create(const pocket_render_hpm_gpu_config *,
                                                    const pocket_hpm_gpu_ops *);
const pocket_renderer_v1 *pocket_render_hpm_gpu_vtable(void);
void pocket_render_hpm_gpu_destroy(pocket_render_hpm_gpu *);

#ifdef __cplusplus
}
#endif
