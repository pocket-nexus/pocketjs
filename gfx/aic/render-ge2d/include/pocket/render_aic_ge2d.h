#pragma once
#include <stdbool.h>
#include "pocket_drivers.h"
#ifdef __cplusplus
extern "C" {
#endif

/* Device-specific translation seam between the ArtInChip D125 GE2D renderer
 * and the C mpp_ge executor. The renderer plans every command against
 * pocket_aic_ge2d_caps and never submits one the capabilities exclude.
 * Rectangles are physical pixels of the RGB565 target bound by begin.
 * Commands run in submission order; fence and end return after every submitted
 * command completed. */

/* pocket_aic_ge2d_caps.flags */
#define POCKET_AIC_GE2D_FILL_OPAQUE (1u << 0)
#define POCKET_AIC_GE2D_FILL_ALPHA (1u << 1)
#define POCKET_AIC_GE2D_A8_BLEND (1u << 2)
#define POCKET_AIC_GE2D_GRADIENT (1u << 3)
#define POCKET_AIC_GE2D_GRADIENT_ALPHA (1u << 4)
#define POCKET_AIC_GE2D_GRADIENT_CLIP (1u << 5)
#define POCKET_AIC_GE2D_BLIT (1u << 6)
#define POCKET_AIC_GE2D_BLIT_MIRROR_Y (1u << 7)
#define POCKET_AIC_GE2D_BLIT_SUBTEXEL (1u << 8)
#define POCKET_AIC_GE2D_PORTABLE_TEXTURES (1u << 9)
#define POCKET_AIC_GE2D_OWNED_TEXTURES (1u << 10)

typedef struct {
  size_t struct_size;
  uint32_t flags;
  /* Largest extent per axis one GE2D transaction addresses (4096 on D125). */
  uint32_t coordinate_limit;
  /* Minimum source and destination extent when GE2D scaler is active (4 on D125). */
  uint32_t min_scale_extent;
  /* Required row stride alignment in bytes for A8 mask planes. */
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
} pocket_aic_ge2d_caps;

#define POCKET_AIC_GE2D_OP_FILL 1u
#define POCKET_AIC_GE2D_OP_FILL_ALPHA 2u
#define POCKET_AIC_GE2D_OP_BLEND_A8 3u
#define POCKET_AIC_GE2D_OP_GRADIENT 4u
#define POCKET_AIC_GE2D_OP_BLIT 5u
#define POCKET_AIC_GE2D_OP_TILE_OUT 6u
#define POCKET_AIC_GE2D_OP_TILE_IN 7u
#define POCKET_AIC_GE2D_OP_FENCE 8u

#define POCKET_AIC_GE2D_MIRROR_X (1u << 0)
#define POCKET_AIC_GE2D_MIRROR_Y (1u << 1)
#define POCKET_AIC_GE2D_LINEAR (1u << 2)
#define POCKET_AIC_GE2D_SUBTEXEL_UV (1u << 3)

/* Matches pocket_spec::GradDir. */
#define POCKET_AIC_GE2D_GRAD_TO_BOTTOM 0u
#define POCKET_AIC_GE2D_GRAD_TO_RIGHT 1u
#define POCKET_AIC_GE2D_GRAD_TO_TOP 2u
#define POCKET_AIC_GE2D_GRAD_TO_LEFT 3u

typedef struct {
  uint32_t x, y, w, h;
} pocket_aic_ge2d_rect;

typedef struct {
  int32_t x0, y0, x1, y1;
} pocket_aic_ge2d_bounds;

/* Colors are packed ABGR words (0xAABBGGRR), matching PocketJS DrawList.
 * - FILL / FILL_ALPHA write `color` over `dst`.
 * - BLEND_A8 blends `color` through the A8 window at `mask_offset` in plane
 *   `mask` with row stride `mask_stride` bytes.
 * - GRADIENT renders a two-stop linear gradient (`grad_from` -> `grad_to` along
 *   `grad_dir`) over `grad_bounds`, clipped to `clip`.
 * - BLIT maps `src` texels (or `src_uv` texel coordinates `[u0, v0, u1, v1]`
 *   when `POCKET_AIC_GE2D_SUBTEXEL_UV` is set) from registered `texture` onto
 *   `dst` (`dst == clip` for GE2D); `color` carries ABGR modulate alpha.
 * - TILE_OUT copies `clip` from target into packed RGB565 tile `tile`.
 * - TILE_IN copies packed RGB565 tile `tile` back over `dst`. */
typedef struct {
  uint32_t op, flags;
  pocket_aic_ge2d_rect dst, clip, src;
  float src_uv[4];
  pocket_aic_ge2d_bounds grad_bounds;
  uint32_t color;
  uint32_t grad_from, grad_to, grad_dir;
  uint32_t texture;
  uint32_t mask, mask_offset, mask_stride;
  uint32_t tile;
} pocket_aic_ge2d_cmd;

/* Portable texture descriptor: `format` is a `POCKET_TEX_FORMAT_*` code;
 * `POCKET_TEX_FORMAT_INDEXED8` carries a 1024-byte RGBA palette. */
typedef struct {
  size_t struct_size;
  uint32_t format;
  uint32_t width, height;
  const uint8_t *pixels;
  size_t pixel_bytes;
  const uint8_t *palette;
} pocket_aic_ge2d_texture;

typedef struct {
  size_t struct_size;
  void *context;
  int32_t (*caps)(void *, pocket_aic_ge2d_caps *);
  int32_t (*begin)(void *, uint64_t target, uint32_t width, uint32_t height);
  int32_t (*submit)(void *, const pocket_aic_ge2d_cmd *, size_t);
  int32_t (*fence)(void *);
  int32_t (*end)(void *);
  uint8_t *(*mask)(void *, uint32_t plane, size_t *length);
  uint16_t *(*tile)(void *, uint32_t tile, size_t *length);
  int32_t (*register_texture)(void *, const pocket_aic_ge2d_texture *, uint32_t *id);
  void (*release_texture)(void *, uint32_t id);
  /* Optional: kick queued CMDQ commands to hardware asynchronously. */
  int32_t (*flush)(void *);
} pocket_aic_ge2d_ops;

typedef struct {
  size_t struct_size;
  /* Physical pixels per logical pixel: 0 for auto (target / viewport), or 1..4. */
  uint32_t scale;
  /* Textures registered with the executor at once. */
  uint32_t max_textures;
} pocket_render_aic_ge2d_config;

typedef struct {
  size_t struct_size;
  uint32_t gpu_fills;
  uint32_t gpu_gradients;
  uint32_t gpu_blends;
  uint32_t gpu_copies;
  uint32_t software_ops;
  uint32_t fences;
  uint32_t cpu_tiles;
  uint32_t cpu_tile_pixels;
  uint32_t damage_regions;
  uint32_t damage_pixels;
} pocket_render_aic_ge2d_stats;

typedef struct pocket_render_aic_ge2d pocket_render_aic_ge2d;
pocket_render_aic_ge2d *pocket_render_aic_ge2d_create(const pocket_render_aic_ge2d_config *,
                                                      const pocket_aic_ge2d_ops *);
const pocket_renderer_v1 *pocket_render_aic_ge2d_vtable(void);
int32_t pocket_render_aic_ge2d_stats_get(const pocket_render_aic_ge2d *,
                                         pocket_render_aic_ge2d_stats *);
void pocket_render_aic_ge2d_destroy(pocket_render_aic_ge2d *);

#ifdef __cplusplus
}
#endif
