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
/* Device-specific translation seam between the EPIC renderer and the SiFli
 * executor. The renderer plans every command against pocket_epic_caps and
 * never submits one the capabilities exclude; an executor that rejects a
 * command anyway fails the frame. Rectangles and points are physical pixels
 * of the target bound by begin. Commands run in submission order; fence and
 * end return after every submitted command completed. */

/* pocket_epic_caps.flags */
#define POCKET_EPIC_FILL_OPAQUE (1u << 0)
#define POCKET_EPIC_FILL_ALPHA (1u << 1)
#define POCKET_EPIC_A8_BLEND (1u << 2)
#define POCKET_EPIC_GRADIENT (1u << 3)
/* Axis-aligned blits of registered textures. */
#define POCKET_EPIC_BLIT (1u << 4)
/* Four-point blits of registered textures. */
#define POCKET_EPIC_BLIT_QUAD (1u << 5)
/* Blits apply the RGB of the modulate color. */
#define POCKET_EPIC_BLIT_MODULATE (1u << 6)
/* register_texture accepts POCKET_EPIC_TEXTURE_PORTABLE layouts. */
#define POCKET_EPIC_PORTABLE_TEXTURES (1u << 7)
/* Axis-aligned blits honor POCKET_EPIC_MIRROR_Y. */
#define POCKET_EPIC_BLIT_MIRROR_Y (1u << 8)
/* Native rotated/scaled rectangles, subject to can_blit_rotate preflight. */
#define POCKET_EPIC_BLIT_ROTATE (1u << 9)
/* Four-point blits of solid colors; needs POCKET_EPIC_BLIT_QUAD. */
#define POCKET_EPIC_BLIT_QUAD_SOLID (1u << 10)
/* GRADIENT draws the part of dst inside `clip`, dst reaches past the target
 * and coordinate_limit, and the alpha of the corners blends. */
#define POCKET_EPIC_GRADIENT_CLIP (1u << 11)
/* BLEND_IMAGE. */
#define POCKET_EPIC_BLEND_IMAGE (1u << 12)
/* BLIT's dst reaches past the target and coordinate_limit. */
#define POCKET_EPIC_BLIT_OFFSCREEN (1u << 13)

typedef struct {
  size_t struct_size;
  uint32_t flags;
  /* Largest extent per axis one transaction addresses. */
  uint32_t coordinate_limit;
  /* Bytes of each of the two scratch planes; RGB565 pixels of each of the
   * two fallback tiles. */
  size_t mask_bytes, tile_pixels;
  /* Physical pixels below which an operation joins a CPU batch next to it. */
  uint32_t min_fill, min_gradient, min_blend, min_blit;
} pocket_epic_caps;

#define POCKET_EPIC_OP_FILL 1u
#define POCKET_EPIC_OP_FILL_ALPHA 2u
#define POCKET_EPIC_OP_BLEND_A8 3u
#define POCKET_EPIC_OP_GRADIENT 4u
#define POCKET_EPIC_OP_BLIT 5u
#define POCKET_EPIC_OP_BLIT_QUAD 6u
#define POCKET_EPIC_OP_TILE_OUT 7u
#define POCKET_EPIC_OP_TILE_IN 8u
#define POCKET_EPIC_OP_FENCE 9u
#define POCKET_EPIC_OP_BLIT_ROTATE 10u
#define POCKET_EPIC_OP_BLEND_IMAGE 11u

#define POCKET_EPIC_MIRROR_X (1u << 0)
#define POCKET_EPIC_MIRROR_Y (1u << 1)
#define POCKET_EPIC_LINEAR (1u << 2)
/* Every target pixel the command can write holds the RGB565 value in the
 * upper half of `flags`, or a later command of the frame covers it. Blending
 * over that color instead of the target gives the same finished frame. */
#define POCKET_EPIC_UNDER (1u << 3)
#define POCKET_EPIC_UNDER_SHIFT 16u

#define POCKET_EPIC_SOURCE_TEXTURE 1u
#define POCKET_EPIC_SOURCE_SOLID 2u

typedef struct {
  uint32_t x, y, w, h;
} pocket_epic_rect;

typedef struct {
  int32_t x, y;
} pocket_epic_point;

/* Colors are ABGR words as the DrawList stores them. FILL and FILL_ALPHA
 * write `color` over dst; BLEND_A8 blends `color` through the A8 window that
 * starts at byte `mask_offset` of plane `mask`, rows `mask_stride` bytes
 * apart, its alpha byte scaling every coverage byte; BLEND_IMAGE blends B, G,
 * R, A pixels with straight alpha from the same kind of window, offset and
 * stride multiples of four; GRADIENT interpolates `corners` (top left, top
 * right, bottom left, bottom right) over dst and writes only inside `clip`.
 * BLIT scales src texels onto dst and writes only inside `clip`. The x and y
 * of a dst that begins outside the target are two's complement. BLIT_QUAD maps
 * the edges of src onto `quad` (top left, bottom left, bottom right, top
 * right) inside `clip`; the alpha byte of `color` scales both, and its RGB
 * multiplies the texels when the capabilities include
 * POCKET_EPIC_BLIT_MODULATE. TILE_OUT copies target pixels of `clip`
 * into tile `tile`, packed; TILE_IN copies the packed tile back over dst.
 * BLIT_ROTATE uses the same fields as BLIT_QUAD, for native textures only.
 * Its quantized rotation/uniform scale must pass can_blit_rotate before
 * submission; it is not a general affine/projective quad capability. */
typedef struct {
  uint32_t op, flags;
  pocket_epic_rect dst, clip, src;
  pocket_epic_point quad[4];
  uint32_t color;
  uint32_t corners[4];
  uint32_t source;  /* POCKET_EPIC_SOURCE_* */
  uint32_t texture; /* registered texture id, or the solid ABGR color */
  uint32_t mask, mask_offset, mask_stride;
  uint32_t tile;
} pocket_epic_cmd;

#define POCKET_EPIC_TEXTURE_NATIVE 0u
#define POCKET_EPIC_TEXTURE_PORTABLE 1u
/* Native formats, EPIC channel order. L8 carries a 1024-byte BGRA palette.
 * RGB565 and RGB888 are opaque. EZIP is a compressed stream whose header names
 * its size and color type; BLIT draws it without POCKET_EPIC_MIRROR_Y. */
#define POCKET_EPIC_RGB565 0u
#define POCKET_EPIC_BGRA8888 1u
#define POCKET_EPIC_L8 2u
#define POCKET_EPIC_RGB888 3u
#define POCKET_EPIC_EZIP 4u

/* Portable textures keep the PocketJS `POCKET_TEX_FORMAT_*` code in `format`;
 * `POCKET_TEX_FORMAT_INDEXED8` carries a 1024-byte RGBA palette. Registration cleans the storage from the CPU
 * cache and reads nothing after it returns; a command that references the
 * id reads the storage when it executes, and the renderer keeps it valid and
 * unchanged until that command completed. */
typedef struct {
  size_t struct_size;
  uint32_t kind, format;
  uint32_t width, height;
  const uint8_t *pixels;
  size_t pixel_bytes;
  const uint8_t *palette;
} pocket_epic_texture;

/* Every callback returns POCKET_STATUS_*. begin waits for earlier work, then
 * binds the framebuffer a display named with its device handle and checks
 * its size. Submitted commands may stay in flight after submit returns;
 * fence, begin and end return after they completed, and end releases the
 * target. mask and tile return CPU-writable SRAM; the renderer writes bytes of
 * it that no command in flight reads.
 * register_texture returns UNSUPPORTED for a layout or alignment the engines
 * cannot read, and the renderer draws that texture on the CPU. */
typedef struct {
  size_t struct_size;
  void *context;
  int32_t (*caps)(void *, pocket_epic_caps *);
  int32_t (*begin)(void *, uint64_t target, uint32_t width, uint32_t height);
  int32_t (*submit)(void *, const pocket_epic_cmd *, size_t);
  int32_t (*fence)(void *);
  int32_t (*end)(void *);
  uint8_t *(*mask)(void *, uint32_t plane, size_t *length);
  uint16_t *(*tile)(void *, uint32_t tile, size_t *length);
  int32_t (*register_texture)(void *, const pocket_epic_texture *, uint32_t *id);
  void (*release_texture)(void *, uint32_t id);
  /* Read-only preflight for BLIT_ROTATE. OK means this exact command can
   * run; UNSUPPORTED means the renderer must replay it on the CPU. */
  int32_t (*can_blit_rotate)(void *, const pocket_epic_cmd *);
  /* Return when the first `commands` commands submitted since begin have
   * completed. Later ones may stay in flight. NULL: the renderer fences. */
  int32_t (*wait)(void *, uint32_t commands);
} pocket_epic_ops;

typedef struct {
  size_t struct_size;
  /* Physical pixels per logical pixel, 1 through 4. */
  uint32_t scale;
  /* Optional native texture table baked by tools/build/sifli/epic.ts, 64-byte
   * aligned. The renderer matches its entries to package textures by source
   * digest; the storage outlives the renderer. */
  const uint8_t *native_textures;
  size_t native_texture_bytes;
  /* Textures the renderer keeps registered. The executor needs room for one
   * more: a new texture is registered before the evicted one is released. */
  uint32_t max_textures;
} pocket_epic_config;

typedef struct pocket_render_sifli_epic pocket_render_sifli_epic;
/* Config/ops are copied. The ops context must outlive this renderer. Call
 * destroy only after runtime destruction/unregistration. A renderer serves one
 * runtime: its texture and glyph caches know images and fonts by that
 * runtime's handles and revisions. Create another one, with the same ops, for
 * a runtime that takes its place. */
pocket_render_sifli_epic *pocket_render_sifli_epic_create(const pocket_epic_config *,
                                                          const pocket_epic_ops *);
const pocket_renderer_v1 *pocket_render_sifli_epic_vtable(void);
void pocket_render_sifli_epic_destroy(pocket_render_sifli_epic *);
#ifdef __cplusplus
}
#endif
