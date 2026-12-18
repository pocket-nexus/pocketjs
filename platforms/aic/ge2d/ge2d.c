/* ArtInChip D125 GE2D (mpp_ge) executor behind pocket_aic_ge2d_ops.
 *
 * Uses CMA PSRAM staging buffers with targeted 32-byte cache maintenance:
 * - 2x 64 KB A8 mask planes (CPU-written by pocket-render-aic-ge2d)
 * - 1x 512 KB ARGB8888 expansion ring (BlendA8 -> mpp_ge_bitblt in CMDQ, zero fences)
 * - 2x 128 KB RGB565 fallback tiles (TileOut / TileIn DMA round-trips)
 * - 4 MiB owned texture pool (BGR565, RGBA8->ABGR8888, ABGR4444, INDEXED8->ABGR8888)
 *
 * Because the CPU never reads or writes the bound framebuffers directly, no
 * framebuffer D-Cache maintenance is required during presentation. */
#include <aic_core.h>
#include <mpp_ge.h>
#include <rtthread.h>
#include <string.h>

#include "pocket/aic.h"

#define MAX_FRAMEBUFFERS 4u
#define PLANE_SLOTS 2u
#define MAX_TEXTURES 64u
/* Luban-Lite 1.3.3 cmdq_ops.c allocates AIC_GE_CMDQ_BUF_LENGTH bytes (16 KB)
 * but compares word write_offset against byte total_size in make_cmd_buf_valid().
 * Auto-emitting every 48 commands (~7-8 KB) keeps every batch safely below 16 KB
 * and overlaps GE2D execution with CPU command construction. */
#define CMDQ_AUTO_EMIT_OPS 48u

#ifndef POCKETJS_AIC_GE2D_MASK_KB
#define POCKETJS_AIC_GE2D_MASK_KB 64u
#endif
#ifndef POCKETJS_AIC_GE2D_TILE_KB
#define POCKETJS_AIC_GE2D_TILE_KB 128u
#endif
#ifndef POCKETJS_AIC_GE2D_A8_RING_KB
#define POCKETJS_AIC_GE2D_A8_RING_KB 512u
#endif
#ifndef POCKETJS_AIC_GE2D_TEX_POOL_KB
#define POCKETJS_AIC_GE2D_TEX_POOL_KB 4096u
#endif

#define MASK_BYTES ((size_t)POCKETJS_AIC_GE2D_MASK_KB * 1024u)
#define TILE_BYTES ((size_t)POCKETJS_AIC_GE2D_TILE_KB * 1024u)
#define TILE_PIXELS (TILE_BYTES / sizeof(uint16_t))
#define A8_RING_BYTES ((size_t)POCKETJS_AIC_GE2D_A8_RING_KB * 1024u)
#define TEX_POOL_BYTES ((size_t)POCKETJS_AIC_GE2D_TEX_POOL_KB * 1024u)
#define POOL_GRANULE 64u

#ifndef CACHE_LINE_SIZE
#define CACHE_LINE_SIZE 32u
#endif

typedef struct {
  uint32_t offset;
  uint32_t size;
} pool_span;

typedef struct {
  bool used;
  bool has_alpha;
  enum mpp_pixel_format fmt;
  uint32_t width, height;
  uint32_t stride;
  uint32_t pool_offset, pool_size;
} ge2d_texture;

struct pocket_aic_ge2d {
  struct mpp_ge *ge;
  bool cmdq_mode;
  pocket_aic_ge2d_policy policy;

  uint16_t *framebuffers[MAX_FRAMEBUFFERS];
  uint32_t framebuffer_count;
  uint32_t fb_width, fb_height;
  size_t fb_stride;

  /* Bound target for active frame. */
  bool bound;
  uint16_t *target_ptr;
  uint32_t target_w, target_h;
  uint32_t target_stride;

  /* Pending CMDQ tracking. */
  uint32_t queued;
  bool emitted;
  uint64_t frame_begin_us;

  /* CMA staging memory. */
  uint8_t *masks[PLANE_SLOTS];
  uint16_t *tiles[PLANE_SLOTS];
  uint8_t *a8_ring;
  uint32_t a8_cursor;
  uint8_t *tex_pool;
  uint32_t tex_pool_used;
  ge2d_texture textures[MAX_TEXTURES];

  pocket_aic_ge2d_profile profile;
  pocket_aic_ge2d_ops ops;
};

static inline uint32_t align_up_u32(uint32_t v, uint32_t a) {
  return (v + a - 1u) & ~(a - 1u);
}

static void dcache_clean(const void *ptr, size_t len) {
  if (ptr == NULL || len == 0u)
    return;
  const uintptr_t s = (uintptr_t)ptr & ~(uintptr_t)(CACHE_LINE_SIZE - 1u);
  const uintptr_t e = ((uintptr_t)ptr + len + CACHE_LINE_SIZE - 1u) &
                      ~(uintptr_t)(CACHE_LINE_SIZE - 1u);
  aicos_dcache_clean_range((void *)s, (u32)(e - s));
}

static void dcache_invalid(void *ptr, size_t len) {
  if (ptr == NULL || len == 0u)
    return;
  const uintptr_t s = (uintptr_t)ptr & ~(uintptr_t)(CACHE_LINE_SIZE - 1u);
  const uintptr_t e = ((uintptr_t)ptr + len + CACHE_LINE_SIZE - 1u) &
                      ~(uintptr_t)(CACHE_LINE_SIZE - 1u);
  aicos_dcache_invalid_range((void *)s, (u32)(e - s));
}

static inline uint32_t abgr_to_argb(uint32_t abgr) {
  const uint32_t r = abgr & 0xffu;
  const uint32_t g = (abgr >> 8) & 0xffu;
  const uint32_t b = (abgr >> 16) & 0xffu;
  const uint32_t a = (abgr >> 24) & 0xffu;
  return (a << 24) | (r << 16) | (g << 8) | b;
}

static inline uint32_t lerp_u8(uint32_t a, uint32_t b, float t) {
  if (t <= 0.0f)
    return a;
  if (t >= 1.0f)
    return b;
  const float v = (float)a + ((float)b - (float)a) * t + 0.5f;
  if (v <= 0.0f)
    return 0u;
  if (v >= 255.0f)
    return 255u;
  return (uint32_t)v;
}

static uint32_t lerp_abgr_to_argb(uint32_t from, uint32_t to, float t) {
  const uint32_t r = lerp_u8(from & 0xffu, to & 0xffu, t);
  const uint32_t g = lerp_u8((from >> 8) & 0xffu, (to >> 8) & 0xffu, t);
  const uint32_t b = lerp_u8((from >> 16) & 0xffu, (to >> 16) & 0xffu, t);
  const uint32_t a = lerp_u8((from >> 24) & 0xffu, (to >> 24) & 0xffu, t);
  return (a << 24) | (r << 16) | (g << 8) | b;
}

static int32_t ge_emit_internal(pocket_aic_ge2d *d) {
  if (d->queued == 0u)
    return POCKET_STATUS_OK;
  const uint64_t t0 = pocket_aic_now_us();
  const int ret = mpp_ge_emit(d->ge);
  d->profile.submit_us += pocket_aic_now_us() - t0;
  d->queued = 0u;
  if (ret < 0) {
    rt_kprintf("[PocketJS] ge2d: mpp_ge_emit failed (%d)\n", ret);
    return POCKET_STATUS_FAILED;
  }
  d->emitted = true;
  ++d->profile.emits;
  return POCKET_STATUS_OK;
}

static inline int32_t ge_note_queued(pocket_aic_ge2d *d) {
  ++d->queued;
  if (d->cmdq_mode && d->queued >= CMDQ_AUTO_EMIT_OPS)
    return ge_emit_internal(d);
  return POCKET_STATUS_OK;
}

static int32_t ge_sync_internal(pocket_aic_ge2d *d) {
  if (d->queued > 0u) {
    const int32_t st = ge_emit_internal(d);
    if (st != POCKET_STATUS_OK)
      return st;
  }
  if (!d->emitted) {
    d->a8_cursor = 0u;
    return POCKET_STATUS_OK;
  }
  const uint64_t t0 = pocket_aic_now_us();
  const int ret = mpp_ge_sync(d->ge);
  d->profile.sync_us += pocket_aic_now_us() - t0;
  d->emitted = false;
  d->a8_cursor = 0u;
  ++d->profile.fences;
  if (ret < 0) {
    rt_kprintf("[PocketJS] ge2d: mpp_ge_sync failed (%d)\n", ret);
    return POCKET_STATUS_FAILED;
  }
  return POCKET_STATUS_OK;
}

static void setup_target_buf(const pocket_aic_ge2d *d, struct mpp_buf *buf,
                             const pocket_aic_ge2d_rect *r) {
  memset(buf, 0, sizeof(*buf));
  buf->buf_type = MPP_PHY_ADDR;
  buf->phy_addr[0] = (unsigned int)(uintptr_t)d->target_ptr;
  buf->stride[0] = d->target_stride;
  buf->size.width = (int)d->target_w;
  buf->size.height = (int)d->target_h;
  buf->format = MPP_FMT_RGB_565;
  buf->crop_en = 1;
  buf->crop.x = (int)r->x;
  buf->crop.y = (int)r->y;
  buf->crop.width = (int)r->w;
  buf->crop.height = (int)r->h;
}

static bool rect_in_target(const pocket_aic_ge2d *d, const pocket_aic_ge2d_rect *r) {
  return r->w > 0u && r->h > 0u && r->x < d->target_w && r->y < d->target_h &&
         r->w <= d->target_w - r->x && r->h <= d->target_h - r->y;
}

/* ---- Texture pool allocator --------------------------------------------- */

static bool pool_alloc(pocket_aic_ge2d *d, uint32_t bytes, uint32_t *offset_out,
                       uint32_t *size_out) {
  const uint32_t need = align_up_u32(bytes, POOL_GRANULE);
  if (need == 0u || need > TEX_POOL_BYTES)
    return false;

  pool_span used[MAX_TEXTURES];
  uint32_t count = 0u;
  for (uint32_t i = 0; i < MAX_TEXTURES; ++i) {
    if (!d->textures[i].used || d->textures[i].pool_size == 0u)
      continue;
    pool_span s = {.offset = d->textures[i].pool_offset, .size = d->textures[i].pool_size};
    uint32_t pos = count;
    while (pos > 0u && used[pos - 1u].offset > s.offset) {
      used[pos] = used[pos - 1u];
      --pos;
    }
    used[pos] = s;
    ++count;
  }

  uint32_t cursor = 0u;
  for (uint32_t i = 0; i < count; ++i) {
    if (used[i].offset >= cursor && used[i].offset - cursor >= need) {
      *offset_out = cursor;
      *size_out = need;
      d->tex_pool_used += need;
      d->profile.tex_pool_used = d->tex_pool_used;
      return true;
    }
    const uint32_t end = used[i].offset + used[i].size;
    if (end > cursor)
      cursor = end;
  }
  if (cursor <= TEX_POOL_BYTES && TEX_POOL_BYTES - cursor >= need) {
    *offset_out = cursor;
    *size_out = need;
    d->tex_pool_used += need;
    d->profile.tex_pool_used = d->tex_pool_used;
    return true;
  }
  return false;
}

/* ---- Command handlers --------------------------------------------------- */

static int32_t exec_fill(pocket_aic_ge2d *d, const pocket_aic_ge2d_cmd *cmd, bool alpha) {
  if (!rect_in_target(d, &cmd->dst))
    return POCKET_STATUS_INVALID;
  struct ge_fillrect fill;
  memset(&fill, 0, sizeof(fill));
  fill.type = GE_NO_GRADIENT;
  fill.start_color = abgr_to_argb(cmd->color);
  fill.end_color = 0u;
  setup_target_buf(d, &fill.dst_buf, &cmd->dst);
  if (alpha) {
    fill.ctrl.alpha_en = 1;
    fill.ctrl.alpha_rules = GE_PD_NONE;
    fill.ctrl.src_alpha_mode = 0;
  } else {
    fill.ctrl.alpha_en = 0;
  }

  const uint64_t t0 = pocket_aic_now_us();
  const int ret = mpp_ge_fillrect(d->ge, &fill);
  d->profile.submit_us += pocket_aic_now_us() - t0;
  if (ret < 0) {
    rt_kprintf("[PocketJS] ge2d: fill failed (%d) %ux%u\n", ret, cmd->dst.w, cmd->dst.h);
    return POCKET_STATUS_FAILED;
  }
  if (alpha)
    ++d->profile.fill_alphas;
  else
    ++d->profile.fills;
  return ge_note_queued(d);
}

static int32_t exec_gradient(pocket_aic_ge2d *d, const pocket_aic_ge2d_cmd *cmd) {
  if (!rect_in_target(d, &cmd->clip))
    return POCKET_STATUS_INVALID;
  const bool horiz = (cmd->grad_dir == POCKET_AIC_GE2D_GRAD_TO_RIGHT ||
                      cmd->grad_dir == POCKET_AIC_GE2D_GRAD_TO_LEFT);
  const bool rev = (cmd->grad_dir == POCKET_AIC_GE2D_GRAD_TO_TOP ||
                    cmd->grad_dir == POCKET_AIC_GE2D_GRAD_TO_LEFT);
  const uint32_t a = rev ? cmd->grad_to : cmd->grad_from;
  const uint32_t b = rev ? cmd->grad_from : cmd->grad_to;

  const int32_t b0 = horiz ? cmd->grad_bounds.x0 : cmd->grad_bounds.y0;
  const int32_t b1 = horiz ? cmd->grad_bounds.x1 : cmd->grad_bounds.y1;
  if (b1 <= b0)
    return POCKET_STATUS_INVALID;
  const float inv = 1.0f / (float)(b1 - b0);
  const int32_t c0 = (int32_t)(horiz ? cmd->clip.x : cmd->clip.y);
  const uint32_t clen = horiz ? cmd->clip.w : cmd->clip.h;
  const float f0 = ((float)(c0 - b0) + 0.5f) * inv;
  const float f1 = ((float)(c0 + (int32_t)clen - 1 - b0) + 0.5f) * inv;

  const uint32_t start_argb = lerp_abgr_to_argb(a, b, f0);
  const uint32_t end_argb = lerp_abgr_to_argb(a, b, f1);
  const bool translucent = ((start_argb >> 24) < 255u) || ((end_argb >> 24) < 255u);

  /* Work around an upstream Luban-Lite 1.3.3 CMDQ driver bug in
   * packages/artinchip/mpp/ge/cmdq_ops.c (update_gradient_cmd writes g_step to
   * cmd[3] instead of cmd[2]): synthesize a compact ARGB8888 ramp in a8_ring
   * and copy/stretch via hardware BitBLT.
   *
   * Respect GE2D scaler rules strictly before calling mpp_ge_bitblt (because
   * cmdq_ops.c writes partial commands before update_scaler_cmd checks):
   * - If clip.w < 4 or clip.h < 4, emit 1:1 (scaler disabled).
   * - Otherwise keep input >= 4 and upscale ratio <= 16x. */
  if (d->cmdq_mode && clen > 1u) {
    uint32_t rw, rh;
    if (cmd->clip.w < 4u || cmd->clip.h < 4u) {
      rw = cmd->clip.w;
      rh = cmd->clip.h;
    } else if (horiz) {
      rw = cmd->clip.w;
      rh = (cmd->clip.h + 15u) / 16u;
      if (rh < 4u)
        rh = 4u;
      if (rh > cmd->clip.h)
        rh = cmd->clip.h;
    } else {
      rh = cmd->clip.h;
      rw = (cmd->clip.w + 15u) / 16u;
      if (rw < 4u)
        rw = 4u;
      if (rw > cmd->clip.w)
        rw = cmd->clip.w;
    }
    const uint32_t row_bytes = align_up_u32(rw * 4u, 8u);
    const uint32_t need_bytes = align_up_u32(row_bytes * rh, 64u);
    if (need_bytes > A8_RING_BYTES)
      return POCKET_STATUS_UNSUPPORTED;

    if (d->a8_cursor + need_bytes > A8_RING_BYTES) {
      const int32_t st = ge_sync_internal(d);
      if (st != POCKET_STATUS_OK)
        return st;
    }
    uint8_t *ring_base = d->a8_ring + d->a8_cursor;
    d->a8_cursor += need_bytes;
    if (horiz) {
      uint32_t *row0 = (uint32_t *)ring_base;
      for (uint32_t x = 0; x < rw; ++x) {
        const float t = ((float)(c0 + (int32_t)x - b0) + 0.5f) * inv;
        row0[x] = lerp_abgr_to_argb(a, b, t);
      }
      for (uint32_t y = 1; y < rh; ++y)
        memcpy(ring_base + (size_t)y * row_bytes, row0, rw * 4u);
    } else {
      for (uint32_t y = 0; y < rh; ++y) {
        const float t = ((float)(c0 + (int32_t)y - b0) + 0.5f) * inv;
        const uint32_t col = lerp_abgr_to_argb(a, b, t);
        uint32_t *drow = (uint32_t *)(ring_base + (size_t)y * row_bytes);
        for (uint32_t x = 0; x < rw; ++x)
          drow[x] = col;
      }
    }
    dcache_clean(ring_base, (size_t)row_bytes * rh);

    struct ge_bitblt blt;
    memset(&blt, 0, sizeof(blt));
    blt.src_buf.buf_type = MPP_PHY_ADDR;
    blt.src_buf.phy_addr[0] = (unsigned int)(uintptr_t)ring_base;
    blt.src_buf.stride[0] = row_bytes;
    blt.src_buf.size.width = (int)rw;
    blt.src_buf.size.height = (int)rh;
    blt.src_buf.format = MPP_FMT_ARGB_8888;
    blt.src_buf.crop_en = 0;
    setup_target_buf(d, &blt.dst_buf, &cmd->clip);
    if (translucent) {
      blt.ctrl.alpha_en = 1;
      blt.ctrl.alpha_rules = GE_PD_NONE;
      blt.ctrl.src_alpha_mode = 0;
    }
    const uint64_t t0 = pocket_aic_now_us();
    const int ret = mpp_ge_bitblt(d->ge, &blt);
    d->profile.submit_us += pocket_aic_now_us() - t0;
    if (ret < 0) {
      rt_kprintf("[PocketJS] ge2d: grad blt failed (%d) %ux%u->%ux%u\n", ret, rw, rh, cmd->clip.w,
                 cmd->clip.h);
      return POCKET_STATUS_FAILED;
    }
    ++d->profile.gradients;
    return ge_note_queued(d);
  }

  struct ge_fillrect fill;
  memset(&fill, 0, sizeof(fill));
  if (clen <= 1u) {
    fill.type = GE_NO_GRADIENT;
    fill.start_color = start_argb;
  } else {
    fill.type = horiz ? GE_H_LINEAR_GRADIENT : GE_V_LINEAR_GRADIENT;
    fill.start_color = start_argb;
    fill.end_color = end_argb;
  }
  setup_target_buf(d, &fill.dst_buf, &cmd->clip);
  if (translucent) {
    fill.ctrl.alpha_en = 1;
    fill.ctrl.alpha_rules = GE_PD_NONE;
    fill.ctrl.src_alpha_mode = 0;
  }

  const uint64_t t0 = pocket_aic_now_us();
  const int ret = mpp_ge_fillrect(d->ge, &fill);
  d->profile.submit_us += pocket_aic_now_us() - t0;
  if (ret < 0) {
    rt_kprintf("[PocketJS] ge2d: grad fill failed (%d) %ux%u\n", ret, cmd->clip.w, cmd->clip.h);
    return POCKET_STATUS_FAILED;
  }
  ++d->profile.gradients;
  return ge_note_queued(d);
}

static int32_t exec_blend_a8(pocket_aic_ge2d *d, const pocket_aic_ge2d_cmd *cmd) {
  if (!rect_in_target(d, &cmd->dst) || cmd->mask >= PLANE_SLOTS)
    return POCKET_STATUS_INVALID;
  const uint32_t w = cmd->dst.w;
  const uint32_t h = cmd->dst.h;
  const size_t mask_end = (size_t)cmd->mask_offset + (size_t)h * (size_t)cmd->mask_stride;
  if (mask_end > MASK_BYTES)
    return POCKET_STATUS_INVALID;

  /* Expand A8 coverage into 32-bit ARGB8888 inside the CMA ring buffer so
   * GE2D executes straight-alpha SRC_OVER directly in CMDQ with zero fences. */
  const uint32_t row_bytes = align_up_u32(w * 4u, 8u);
  const uint32_t need_bytes = align_up_u32(row_bytes * h, 64u);
  if (need_bytes > A8_RING_BYTES)
    return POCKET_STATUS_UNSUPPORTED;

  if (d->a8_cursor + need_bytes > A8_RING_BYTES) {
    const int32_t st = ge_sync_internal(d);
    if (st != POCKET_STATUS_OK)
      return st;
  }

  uint8_t *ring_base = d->a8_ring + d->a8_cursor;
  d->a8_cursor += need_bytes;

  const uint64_t te0 = pocket_aic_now_us();
  const uint32_t r = cmd->color & 0xffu;
  const uint32_t g = (cmd->color >> 8) & 0xffu;
  const uint32_t b = (cmd->color >> 16) & 0xffu;
  const uint32_t ga = (cmd->color >> 24) & 0xffu;
  const uint32_t rgb = (r << 16) | (g << 8) | b;
  const uint8_t *src = d->masks[cmd->mask] + cmd->mask_offset;

  if (ga == 255u) {
    const uint32_t w4 = w & ~3u;
    for (uint32_t y = 0; y < h; ++y) {
      const uint8_t *srow = src + (size_t)y * cmd->mask_stride;
      uint32_t *drow = (uint32_t *)(ring_base + (size_t)y * row_bytes);
      uint32_t x = 0u;
      for (; x < w4; x += 4u) {
        drow[x + 0u] = ((uint32_t)srow[x + 0u] << 24) | rgb;
        drow[x + 1u] = ((uint32_t)srow[x + 1u] << 24) | rgb;
        drow[x + 2u] = ((uint32_t)srow[x + 2u] << 24) | rgb;
        drow[x + 3u] = ((uint32_t)srow[x + 3u] << 24) | rgb;
      }
      for (; x < w; ++x)
        drow[x] = ((uint32_t)srow[x] << 24) | rgb;
    }
  } else {
    for (uint32_t y = 0; y < h; ++y) {
      const uint8_t *srow = src + (size_t)y * cmd->mask_stride;
      uint32_t *drow = (uint32_t *)(ring_base + (size_t)y * row_bytes);
      for (uint32_t x = 0; x < w; ++x) {
        const uint32_t t = (uint32_t)srow[x] * ga + 128u;
        const uint32_t a = (t + (t >> 8)) >> 8;
        drow[x] = (a << 24) | rgb;
      }
    }
  }
  dcache_clean(ring_base, (size_t)row_bytes * h);
  d->profile.a8_expand_us += pocket_aic_now_us() - te0;

  struct ge_bitblt blt;
  memset(&blt, 0, sizeof(blt));
  blt.src_buf.buf_type = MPP_PHY_ADDR;
  blt.src_buf.phy_addr[0] = (unsigned int)(uintptr_t)ring_base;
  blt.src_buf.stride[0] = row_bytes;
  blt.src_buf.size.width = (int)w;
  blt.src_buf.size.height = (int)h;
  blt.src_buf.format = MPP_FMT_ARGB_8888;
  blt.src_buf.crop_en = 0;

  setup_target_buf(d, &blt.dst_buf, &cmd->dst);
  blt.ctrl.alpha_en = 1;
  blt.ctrl.alpha_rules = GE_PD_NONE;
  blt.ctrl.src_alpha_mode = 0;

  const uint64_t t0 = pocket_aic_now_us();
  const int ret = mpp_ge_bitblt(d->ge, &blt);
  d->profile.submit_us += pocket_aic_now_us() - t0;
  if (ret < 0) {
    rt_kprintf("[PocketJS] ge2d: a8 blt failed (%d) %ux%u\n", ret, w, h);
    return POCKET_STATUS_FAILED;
  }
  ++d->profile.a8_blends;
  return ge_note_queued(d);
}

static int32_t exec_blit(pocket_aic_ge2d *d, const pocket_aic_ge2d_cmd *cmd) {
  if (cmd->texture == 0u || cmd->texture > MAX_TEXTURES || !d->textures[cmd->texture - 1u].used ||
      !rect_in_target(d, &cmd->dst))
    return POCKET_STATUS_INVALID;
  const ge2d_texture *tex = &d->textures[cmd->texture - 1u];
  const bool subtexel = (cmd->flags & POCKET_AIC_GE2D_SUBTEXEL_UV) != 0u;

  struct ge_bitblt blt;
  memset(&blt, 0, sizeof(blt));
  blt.src_buf.buf_type = MPP_PHY_ADDR;
  blt.src_buf.phy_addr[0] = (unsigned int)(uintptr_t)(d->tex_pool + tex->pool_offset);
  blt.src_buf.stride[0] = tex->stride;
  blt.src_buf.size.width = (int)tex->width;
  blt.src_buf.size.height = (int)tex->height;
  blt.src_buf.format = tex->fmt;
  blt.src_buf.crop_en = 1;

  if (subtexel) {
    if ((cmd->flags & (POCKET_AIC_GE2D_MIRROR_X | POCKET_AIC_GE2D_MIRROR_Y)) != 0u ||
        cmd->dst.w < 4u || cmd->dst.h < 4u || tex->width < 4u || tex->height < 4u)
      return POCKET_STATUS_UNSUPPORTED;
    const float su0 = cmd->src_uv[0];
    const float sv0 = cmd->src_uv[1];
    const float su1 = cmd->src_uv[2];
    const float sv1 = cmd->src_uv[3];
    if (!(su1 > su0) || !(sv1 > sv0) || su0 < 0.0f || sv0 < 0.0f || su1 > (float)tex->width ||
        sv1 > (float)tex->height)
      return POCKET_STATUS_UNSUPPORTED;

    const float span_u = su1 - su0;
    const float span_v = sv1 - sv0;
    const float dx_f = (span_u * 65536.0f) / (float)cmd->dst.w;
    const float dy_f = (span_v * 65536.0f) / (float)cmd->dst.h;
    /* Hardware scaler supports 1/16x .. 16x ratio. */
    if (dx_f < 4096.0f || dx_f > 1048576.0f || dy_f < 4096.0f || dy_f > 1048576.0f)
      return POCKET_STATUS_UNSUPPORTED;

    uint32_t cx0 = (uint32_t)su0;
    uint32_t cy0 = (uint32_t)sv0;
    uint32_t cx1 = (uint32_t)su1 + ((float)(uint32_t)su1 < su1 ? 1u : 0u);
    uint32_t cy1 = (uint32_t)sv1 + ((float)(uint32_t)sv1 < sv1 ? 1u : 0u);
    if (cx1 > tex->width)
      cx1 = tex->width;
    if (cy1 > tex->height)
      cy1 = tex->height;
    if (cx1 - cx0 < 4u) {
      if (cx0 + 4u <= tex->width)
        cx1 = cx0 + 4u;
      else {
        cx1 = tex->width;
        cx0 = cx1 - 4u;
      }
    }
    if (cy1 - cy0 < 4u) {
      if (cy0 + 4u <= tex->height)
        cy1 = cy0 + 4u;
      else {
        cy1 = tex->height;
        cy0 = cy1 - 4u;
      }
    }
    const int dx = (int)(dx_f + 0.5f);
    const int dy = (int)(dy_f + 0.5f);
    const int base_hp = dx >= 65536 ? ((dx >> 1) - 32768) : (dx >> 1);
    const int base_vp = dy >= 65536 ? ((dy >> 1) - 32768) : (dy >> 1);
    const int hp = (int)((su0 - (float)cx0) * 65536.0f + 0.5f) + base_hp;
    const int vp = (int)((sv0 - (float)cy0) * 65536.0f + 0.5f) + base_vp;
    if (hp < 0 || hp > 0xfffff || vp < 0 || vp > 0xfffff)
      return POCKET_STATUS_UNSUPPORTED;

    blt.src_buf.crop.x = (int)cx0;
    blt.src_buf.crop.y = (int)cy0;
    blt.src_buf.crop.width = (int)(cx1 - cx0);
    blt.src_buf.crop.height = (int)(cy1 - cy0);
    blt.scale_phase.scale_phase_en = 1;
    blt.scale_phase.channel_num = 1;
    blt.scale_phase.scaler_en = 1;
    blt.scale_phase.dx_16[0] = dx;
    blt.scale_phase.dy_16[0] = dy;
    blt.scale_phase.h_phase_16[0] = hp;
    blt.scale_phase.v_phase_16[0] = vp;
  } else {
    if (cmd->src.w == 0u || cmd->src.h == 0u || cmd->src.x >= tex->width ||
        cmd->src.y >= tex->height || cmd->src.w > tex->width - cmd->src.x ||
        cmd->src.h > tex->height - cmd->src.y)
      return POCKET_STATUS_INVALID;

    /* Validate GE2D scaler constraints before calling mpp_ge_bitblt so cmdq_ops.c
     * never aborts mid-command and leaves an unterminated batch. */
    const bool scaled = (cmd->src.w != cmd->dst.w) || (cmd->src.h != cmd->dst.h);
    if (scaled && (cmd->src.w < 4u || cmd->src.h < 4u || cmd->dst.w < 4u || cmd->dst.h < 4u ||
                   cmd->src.w * 16u < cmd->dst.w || cmd->dst.w * 16u < cmd->src.w ||
                   cmd->src.h * 16u < cmd->dst.h || cmd->dst.h * 16u < cmd->src.h))
      return POCKET_STATUS_UNSUPPORTED;

    blt.src_buf.crop.x = (int)cmd->src.x;
    blt.src_buf.crop.y = (int)cmd->src.y;
    blt.src_buf.crop.width = (int)cmd->src.w;
    blt.src_buf.crop.height = (int)cmd->src.h;
  }

  setup_target_buf(d, &blt.dst_buf, &cmd->dst);
  if ((cmd->flags & POCKET_AIC_GE2D_MIRROR_X) != 0u)
    blt.ctrl.flags |= MPP_FLIP_H;
  if ((cmd->flags & POCKET_AIC_GE2D_MIRROR_Y) != 0u)
    blt.ctrl.flags |= MPP_FLIP_V;

  const uint32_t ga = (cmd->color >> 24) & 0xffu;
  if (tex->has_alpha) {
    blt.ctrl.alpha_en = 1;
    blt.ctrl.alpha_rules = GE_PD_NONE;
    if (ga == 255u) {
      blt.ctrl.src_alpha_mode = 0;
    } else {
      blt.ctrl.src_alpha_mode = 2;
      blt.ctrl.src_global_alpha = ga;
    }
  } else if (ga < 255u) {
    blt.ctrl.alpha_en = 1;
    blt.ctrl.alpha_rules = GE_PD_NONE;
    blt.ctrl.src_alpha_mode = 1;
    blt.ctrl.src_global_alpha = ga;
  } else {
    blt.ctrl.alpha_en = 0;
  }

  const uint64_t t0 = pocket_aic_now_us();
  const int ret = mpp_ge_bitblt(d->ge, &blt);
  d->profile.submit_us += pocket_aic_now_us() - t0;
  if (ret < 0) {
    rt_kprintf("[PocketJS] ge2d: blit failed (%d) %ux%u->%ux%u\n", ret, cmd->src.w, cmd->src.h,
               cmd->dst.w, cmd->dst.h);
    return POCKET_STATUS_FAILED;
  }
  ++d->profile.blits;
  return ge_note_queued(d);
}

static int32_t exec_tile_out(pocket_aic_ge2d *d, const pocket_aic_ge2d_cmd *cmd) {
  if (cmd->tile >= PLANE_SLOTS || !rect_in_target(d, &cmd->clip))
    return POCKET_STATUS_INVALID;
  const size_t pixels = (size_t)cmd->clip.w * (size_t)cmd->clip.h;
  if (pixels > TILE_PIXELS)
    return POCKET_STATUS_INVALID;

  /* Sync pending GE2D commands so the target framebuffer holds up-to-date
   * pixels in PSRAM, then copy rows directly on CPU after invalidating the
   * read window. This avoids unaligned GE2D output strides (e.g. w % 4 != 0)
   * which lock up the D125 GE2D DMA engine. */
  const int32_t st = ge_sync_internal(d);
  if (st != POCKET_STATUS_OK)
    return st;

  uint8_t *fb_rows = (uint8_t *)d->target_ptr + (size_t)cmd->clip.y * d->target_stride;
  dcache_invalid(fb_rows, (size_t)cmd->clip.h * d->target_stride);

  uint16_t *tile = d->tiles[cmd->tile];
  const size_t row_bytes = (size_t)cmd->clip.w * sizeof(uint16_t);
  for (uint32_t y = 0u; y < cmd->clip.h; ++y) {
    const uint8_t *src = fb_rows + (size_t)y * d->target_stride + (size_t)cmd->clip.x * 2u;
    memcpy(tile + (size_t)y * cmd->clip.w, src, row_bytes);
  }
  ++d->profile.tiles;
  return POCKET_STATUS_OK;
}

static int32_t exec_tile_in(pocket_aic_ge2d *d, const pocket_aic_ge2d_cmd *cmd) {
  if (cmd->tile >= PLANE_SLOTS || !rect_in_target(d, &cmd->dst))
    return POCKET_STATUS_INVALID;
  const size_t pixels = (size_t)cmd->dst.w * (size_t)cmd->dst.h;
  if (pixels > TILE_PIXELS)
    return POCKET_STATUS_INVALID;

  const uint16_t *tile = d->tiles[cmd->tile];
  const uint32_t row_bytes = cmd->dst.w * 2u;
  const uint32_t aligned_stride = align_up_u32(row_bytes, 8u);
  const void *dma_src = tile;
  if (aligned_stride == row_bytes) {
    dcache_clean(tile, pixels * sizeof(uint16_t));
  } else {
    /* GE2D DMA requires 8-byte-aligned source strides; repack rows into CMA
     * a8_ring when w % 4 != 0 so CPU never dirties the device-owned fb. */
    const uint32_t need_bytes = align_up_u32(aligned_stride * cmd->dst.h, 64u);
    if (need_bytes > A8_RING_BYTES)
      return POCKET_STATUS_UNSUPPORTED;
    if (d->a8_cursor + need_bytes > A8_RING_BYTES) {
      const int32_t st = ge_sync_internal(d);
      if (st != POCKET_STATUS_OK)
        return st;
    }
    uint8_t *ring_base = d->a8_ring + d->a8_cursor;
    d->a8_cursor += need_bytes;
    for (uint32_t y = 0u; y < cmd->dst.h; ++y)
      memcpy(ring_base + (size_t)y * aligned_stride, tile + (size_t)y * cmd->dst.w, row_bytes);
    dcache_clean(ring_base, (size_t)aligned_stride * cmd->dst.h);
    dma_src = ring_base;
  }

  struct ge_bitblt blt;
  memset(&blt, 0, sizeof(blt));
  blt.src_buf.buf_type = MPP_PHY_ADDR;
  blt.src_buf.phy_addr[0] = (unsigned int)(uintptr_t)dma_src;
  blt.src_buf.stride[0] = aligned_stride;
  blt.src_buf.size.width = (int)cmd->dst.w;
  blt.src_buf.size.height = (int)cmd->dst.h;
  blt.src_buf.format = MPP_FMT_RGB_565;
  blt.src_buf.crop_en = 0;

  setup_target_buf(d, &blt.dst_buf, &cmd->dst);
  blt.ctrl.alpha_en = 0;

  const uint64_t t0 = pocket_aic_now_us();
  const int ret = mpp_ge_bitblt(d->ge, &blt);
  d->profile.submit_us += pocket_aic_now_us() - t0;
  if (ret < 0) {
    rt_kprintf("[PocketJS] ge2d: tile_in failed (%d) %ux%u\n", ret, cmd->dst.w, cmd->dst.h);
    return POCKET_STATUS_FAILED;
  }
  return ge_note_queued(d);
}

/* ---- pocket_aic_ge2d_ops callbacks -------------------------------------- */

static int32_t op_caps(void *ctx, pocket_aic_ge2d_caps *out) {
  pocket_aic_ge2d *d = ctx;
  if (d == NULL || out == NULL || out->struct_size < sizeof(*out))
    return POCKET_STATUS_INVALID;
  uint32_t flags = 0u;
  if (d->policy == POCKET_AIC_GE2D_POLICY_HW) {
    flags = POCKET_AIC_GE2D_FILL_OPAQUE | POCKET_AIC_GE2D_FILL_ALPHA | POCKET_AIC_GE2D_A8_BLEND |
            POCKET_AIC_GE2D_GRADIENT | POCKET_AIC_GE2D_GRADIENT_ALPHA |
            POCKET_AIC_GE2D_GRADIENT_CLIP | POCKET_AIC_GE2D_BLIT | POCKET_AIC_GE2D_BLIT_MIRROR_Y |
            POCKET_AIC_GE2D_BLIT_SUBTEXEL | POCKET_AIC_GE2D_PORTABLE_TEXTURES |
            POCKET_AIC_GE2D_OWNED_TEXTURES;
  }
  *out = (pocket_aic_ge2d_caps){
      .struct_size = sizeof(*out),
      .flags = flags,
      .coordinate_limit = 4096u,
      .min_scale_extent = 4u,
      .mask_row_align = 4u,
      .mask_bytes = MASK_BYTES,
      .tile_pixels = TILE_PIXELS,
      /* Avoid CPU tile fallback fences (~2 ms each) for small borders, bevels,
       * and 2-3 px rounded corners: CMDQ submission costs ~3 us with zero sync. */
      .min_fill = 1u,
      .min_gradient = 1u,
      .min_blend = 1u,
      .min_blit = 1u,
  };
  return POCKET_STATUS_OK;
}

static int32_t op_begin(void *ctx, uint64_t target, uint32_t width, uint32_t height) {
  pocket_aic_ge2d *d = ctx;
  if (d == NULL || target == 0u || target > d->framebuffer_count || width != d->fb_width ||
      height != d->fb_height)
    return POCKET_STATUS_UNSUPPORTED;
  const int32_t st = ge_sync_internal(d);
  if (st != POCKET_STATUS_OK)
    return st;
  d->target_ptr = d->framebuffers[target - 1u];
  d->target_w = width;
  d->target_h = height;
  d->target_stride = (uint32_t)d->fb_stride;
  d->bound = true;
  d->frame_begin_us = pocket_aic_now_us();
  return POCKET_STATUS_OK;
}

static int32_t op_submit(void *ctx, const pocket_aic_ge2d_cmd *cmds, size_t count) {
  pocket_aic_ge2d *d = ctx;
  if (d == NULL || !d->bound || (count > 0u && cmds == NULL))
    return POCKET_STATUS_INVALID;
  for (size_t i = 0; i < count; ++i) {
    const pocket_aic_ge2d_cmd *c = &cmds[i];
    int32_t st = POCKET_STATUS_UNSUPPORTED;
    switch (c->op) {
    case POCKET_AIC_GE2D_OP_FILL:
      st = exec_fill(d, c, false);
      break;
    case POCKET_AIC_GE2D_OP_FILL_ALPHA:
      st = exec_fill(d, c, true);
      break;
    case POCKET_AIC_GE2D_OP_GRADIENT:
      st = exec_gradient(d, c);
      break;
    case POCKET_AIC_GE2D_OP_BLEND_A8:
      st = exec_blend_a8(d, c);
      break;
    case POCKET_AIC_GE2D_OP_BLIT:
      st = exec_blit(d, c);
      break;
    case POCKET_AIC_GE2D_OP_TILE_OUT:
      st = exec_tile_out(d, c);
      break;
    case POCKET_AIC_GE2D_OP_TILE_IN:
      st = exec_tile_in(d, c);
      break;
    case POCKET_AIC_GE2D_OP_FENCE:
      st = ge_sync_internal(d);
      break;
    default:
      st = POCKET_STATUS_UNSUPPORTED;
      break;
    }
    if (st != POCKET_STATUS_OK)
      return st;
  }
  return POCKET_STATUS_OK;
}

static int32_t op_flush(void *ctx) {
  pocket_aic_ge2d *d = ctx;
  if (d == NULL)
    return POCKET_STATUS_INVALID;
  const int32_t st = ge_emit_internal(d);
  if (d->frame_begin_us != 0u) {
    d->profile.render_us += pocket_aic_now_us() - d->frame_begin_us;
    ++d->profile.frames;
    d->frame_begin_us = 0u;
  }
  return st;
}

static int32_t op_fence(void *ctx) {
  pocket_aic_ge2d *d = ctx;
  return d != NULL ? ge_sync_internal(d) : POCKET_STATUS_INVALID;
}

static int32_t op_end(void *ctx) {
  pocket_aic_ge2d *d = ctx;
  if (d == NULL)
    return POCKET_STATUS_INVALID;
  const int32_t st = ge_sync_internal(d);
  if (d->frame_begin_us != 0u) {
    d->profile.render_us += pocket_aic_now_us() - d->frame_begin_us;
    ++d->profile.frames;
    d->frame_begin_us = 0u;
  }
  d->bound = false;
  return st;
}

static uint8_t *op_mask(void *ctx, uint32_t plane, size_t *length) {
  pocket_aic_ge2d *d = ctx;
  if (d == NULL || plane >= PLANE_SLOTS)
    return NULL;
  if (length != NULL)
    *length = MASK_BYTES;
  return d->masks[plane];
}

static uint16_t *op_tile(void *ctx, uint32_t tile, size_t *length) {
  pocket_aic_ge2d *d = ctx;
  if (d == NULL || tile >= PLANE_SLOTS)
    return NULL;
  if (length != NULL)
    *length = TILE_PIXELS;
  return d->tiles[tile];
}

static int32_t op_register_texture(void *ctx, const pocket_aic_ge2d_texture *tex, uint32_t *id) {
  pocket_aic_ge2d *d = ctx;
  if (d == NULL || tex == NULL || tex->struct_size < sizeof(*tex) || id == NULL ||
      tex->width == 0u || tex->height == 0u || tex->pixels == NULL || tex->width > 4096u ||
      tex->height > 4096u)
    return POCKET_STATUS_UNSUPPORTED;

  uint32_t slot = MAX_TEXTURES;
  for (uint32_t i = 0; i < MAX_TEXTURES; ++i) {
    if (!d->textures[i].used) {
      slot = i;
      break;
    }
  }
  if (slot == MAX_TEXTURES)
    return POCKET_STATUS_UNSUPPORTED;

  enum mpp_pixel_format fmt;
  uint32_t dst_bpp = 0u;
  uint32_t src_bpp = 0u;
  bool has_alpha = false;
  switch (tex->format) {
  case POCKET_TEX_FORMAT_BGR565:
    fmt = MPP_FMT_BGR_565;
    src_bpp = 2u;
    dst_bpp = 2u;
    has_alpha = false;
    break;
  case POCKET_TEX_FORMAT_ABGR4444:
    fmt = MPP_FMT_ABGR_4444;
    src_bpp = 2u;
    dst_bpp = 2u;
    has_alpha = true;
    break;
  case POCKET_TEX_FORMAT_RGBA8:
    fmt = MPP_FMT_ABGR_8888; /* [R,G,B,A] in LE memory = 0xAABBGGRR */
    src_bpp = 4u;
    dst_bpp = 4u;
    has_alpha = true;
    break;
  case POCKET_TEX_FORMAT_INDEXED8:
    if (tex->palette == NULL)
      return POCKET_STATUS_UNSUPPORTED;
    fmt = MPP_FMT_ABGR_8888;
    src_bpp = 1u;
    dst_bpp = 4u;
    has_alpha = true;
    break;
  default:
    return POCKET_STATUS_UNSUPPORTED;
  }

  const size_t min_src = (size_t)tex->width * (size_t)tex->height * src_bpp;
  if (tex->pixel_bytes < min_src)
    return POCKET_STATUS_UNSUPPORTED;

  const uint32_t stride = align_up_u32(tex->width * dst_bpp, 8u);
  const uint32_t total = stride * tex->height;
  uint32_t offset = 0u, alloc_size = 0u;
  if (!pool_alloc(d, total, &offset, &alloc_size))
    return POCKET_STATUS_UNSUPPORTED;

  uint8_t *dst = d->tex_pool + offset;
  if (tex->format == POCKET_TEX_FORMAT_INDEXED8) {
    for (uint32_t y = 0; y < tex->height; ++y) {
      const uint8_t *srow = tex->pixels + (size_t)y * tex->width;
      uint8_t *drow = dst + (size_t)y * stride;
      for (uint32_t x = 0; x < tex->width; ++x) {
        const uint8_t *p = tex->palette + (size_t)srow[x] * 4u;
        drow[x * 4u + 0u] = p[0];
        drow[x * 4u + 1u] = p[1];
        drow[x * 4u + 2u] = p[2];
        drow[x * 4u + 3u] = p[3];
      }
    }
  } else {
    const uint32_t row_copy = tex->width * src_bpp;
    for (uint32_t y = 0; y < tex->height; ++y)
      memcpy(dst + (size_t)y * stride, tex->pixels + (size_t)y * row_copy, row_copy);
  }
  dcache_clean(dst, total);

  d->textures[slot] = (ge2d_texture){
      .used = true,
      .has_alpha = has_alpha,
      .fmt = fmt,
      .width = tex->width,
      .height = tex->height,
      .stride = stride,
      .pool_offset = offset,
      .pool_size = alloc_size,
  };
  *id = slot + 1u;
  return POCKET_STATUS_OK;
}

static void op_release_texture(void *ctx, uint32_t id) {
  pocket_aic_ge2d *d = ctx;
  if (d == NULL || id == 0u || id > MAX_TEXTURES || !d->textures[id - 1u].used)
    return;
  d->tex_pool_used -= d->textures[id - 1u].pool_size;
  d->profile.tex_pool_used = d->tex_pool_used;
  memset(&d->textures[id - 1u], 0, sizeof(d->textures[id - 1u]));
}

/* ---- Public API --------------------------------------------------------- */

pocket_aic_ge2d *pocket_aic_ge2d_create(const pocket_aic_ge2d_config *c) {
  if (c == NULL || c->struct_size < sizeof(*c) || c->framebuffers == NULL ||
      c->framebuffer_count == 0u || c->framebuffer_count > MAX_FRAMEBUFFERS || c->width == 0u ||
      c->height == 0u || c->stride_bytes < (size_t)c->width * 2u)
    return NULL;

  pocket_aic_ge2d *d = rt_calloc(1, sizeof(*d));
  if (d == NULL)
    return NULL;

  d->ge = mpp_ge_open();
  if (d->ge == NULL) {
    rt_kprintf("[PocketJS] ge2d: mpp_ge_open failed\n");
    rt_free(d);
    return NULL;
  }
  d->cmdq_mode = (mpp_ge_get_mode(d->ge) == GE_MODE_CMDQ);
  d->policy = c->policy;
  d->framebuffer_count = c->framebuffer_count;
  for (uint32_t i = 0; i < c->framebuffer_count; ++i)
    d->framebuffers[i] = c->framebuffers[i];
  d->fb_width = c->width;
  d->fb_height = c->height;
  d->fb_stride = c->stride_bytes;

  for (uint32_t i = 0; i < PLANE_SLOTS; ++i) {
    d->masks[i] = aicos_malloc_align(MEM_CMA, MASK_BYTES, 64u);
    d->tiles[i] = aicos_malloc_align(MEM_CMA, TILE_BYTES, 64u);
    if (d->masks[i] == NULL || d->tiles[i] == NULL)
      goto fail;
  }
  d->a8_ring = aicos_malloc_align(MEM_CMA, A8_RING_BYTES, 64u);
  d->tex_pool = aicos_malloc_align(MEM_CMA, TEX_POOL_BYTES, 64u);
  if (d->a8_ring == NULL || d->tex_pool == NULL)
    goto fail;

  d->profile.struct_size = sizeof(d->profile);
  d->profile.tex_pool_total = (uint32_t)TEX_POOL_BYTES;
  d->profile.cmdq_mode = d->cmdq_mode;

  d->ops = (pocket_aic_ge2d_ops){
      .struct_size = sizeof(d->ops),
      .context = d,
      .caps = op_caps,
      .begin = op_begin,
      .submit = op_submit,
      .fence = op_fence,
      .end = op_end,
      .mask = op_mask,
      .tile = op_tile,
      .register_texture = op_register_texture,
      .release_texture = op_release_texture,
      .flush = op_flush,
  };

  rt_kprintf("[PocketJS] ge2d: ready (%s mode, %ux%u, a8_ring=%uKB, tex_pool=%uKB)\n",
             d->cmdq_mode ? "CMDQ" : "NORMAL", d->fb_width, d->fb_height,
             (unsigned)POCKETJS_AIC_GE2D_A8_RING_KB, (unsigned)POCKETJS_AIC_GE2D_TEX_POOL_KB);
  return d;

fail:
  rt_kprintf("[PocketJS] ge2d: CMA staging allocation failed\n");
  pocket_aic_ge2d_destroy(d);
  return NULL;
}

const pocket_aic_ge2d_ops *pocket_aic_ge2d_get_ops(pocket_aic_ge2d *ge) {
  return ge != NULL ? &ge->ops : NULL;
}

void pocket_aic_ge2d_set_policy(pocket_aic_ge2d *ge, pocket_aic_ge2d_policy policy) {
  if (ge != NULL)
    ge->policy = policy;
}

pocket_aic_ge2d_policy pocket_aic_ge2d_get_policy(const pocket_aic_ge2d *ge) {
  return ge != NULL ? ge->policy : POCKET_AIC_GE2D_POLICY_HW;
}

void pocket_aic_ge2d_profile_get(const pocket_aic_ge2d *ge, pocket_aic_ge2d_profile *out) {
  if (ge == NULL || out == NULL || out->struct_size < sizeof(*out))
    return;
  const size_t sz = out->struct_size;
  *out = ge->profile;
  out->struct_size = sz;
}

void pocket_aic_ge2d_profile_reset(pocket_aic_ge2d *ge) {
  if (ge == NULL)
    return;
  const uint32_t used = ge->tex_pool_used;
  const bool cmdq = ge->cmdq_mode;
  memset(&ge->profile, 0, sizeof(ge->profile));
  ge->profile.struct_size = sizeof(ge->profile);
  ge->profile.tex_pool_used = used;
  ge->profile.tex_pool_total = (uint32_t)TEX_POOL_BYTES;
  ge->profile.cmdq_mode = cmdq;
}

void pocket_aic_ge2d_destroy(pocket_aic_ge2d *d) {
  if (d == NULL)
    return;
  if (d->ge != NULL) {
    (void)ge_sync_internal(d);
    mpp_ge_close(d->ge);
  }
  for (uint32_t i = 0; i < PLANE_SLOTS; ++i) {
    if (d->masks[i] != NULL)
      aicos_free_align(MEM_CMA, d->masks[i]);
    if (d->tiles[i] != NULL)
      aicos_free_align(MEM_CMA, d->tiles[i]);
  }
  if (d->a8_ring != NULL)
    aicos_free_align(MEM_CMA, d->a8_ring);
  if (d->tex_pool != NULL)
    aicos_free_align(MEM_CMA, d->tex_pool);
  rt_free(d);
}
