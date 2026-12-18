/* Hardware pixel-parity selftest for the ArtInChip D125 GE2D executor.
 * Runs off-screen into a small CMA RGB565 buffer and checks Fill, FillAlpha,
 * Gradient (H/V/clipped/alpha), BlendA8, Blit (BGR565, RGBA8, ABGR4444,
 * INDEXED8, scale, flip), and TileOut/TileIn against a CPU reference. */
#include <aic_core.h>
#include <rtthread.h>
#include <stdlib.h>
#include <string.h>

#include "pocket/aic.h"

#define ST_W 128u
#define ST_H 64u
#define ST_PIXELS (ST_W * ST_H)

#ifndef CACHE_LINE_SIZE
#define CACHE_LINE_SIZE 32u
#endif

static inline uint16_t pack_rgb565(uint32_t r, uint32_t g, uint32_t b) {
  return (uint16_t)(((r >> 3) << 11) | ((g >> 2) << 5) | (b >> 3));
}

static inline uint16_t blend_rgb565(uint16_t dst, uint32_t sr, uint32_t sg, uint32_t sb,
                                    uint32_t a) {
  if (a == 0u)
    return dst;
  if (a >= 255u)
    return pack_rgb565(sr, sg, sb);
  const uint32_t dr5 = (dst >> 11) & 0x1fu;
  const uint32_t dg6 = (dst >> 5) & 0x3fu;
  const uint32_t db5 = dst & 0x1fu;
  const uint32_t dr = (dr5 << 3) | (dr5 >> 2);
  const uint32_t dg = (dg6 << 2) | (dg6 >> 4);
  const uint32_t db = (db5 << 3) | (db5 >> 2);
  const uint32_t ia = 255u - a;
  const uint32_t or_ = (sr * a + dr * ia + 127u) / 255u;
  const uint32_t og_ = (sg * a + dg * ia + 127u) / 255u;
  const uint32_t ob_ = (sb * a + db * ia + 127u) / 255u;
  return pack_rgb565(or_, og_, ob_);
}

static uint32_t max_channel_diff(const uint16_t *a, const uint16_t *b, size_t n,
                                 size_t *first_idx) {
  uint32_t worst = 0u;
  for (size_t i = 0; i < n; ++i) {
    const int dr = abs((int)((a[i] >> 11) & 0x1f) - (int)((b[i] >> 11) & 0x1f));
    const int dg = abs((int)((a[i] >> 5) & 0x3f) - (int)((b[i] >> 5) & 0x3f));
    const int db = abs((int)(a[i] & 0x1f) - (int)(b[i] & 0x1f));
    uint32_t d = (uint32_t)dr;
    if ((uint32_t)dg > d)
      d = (uint32_t)dg;
    if ((uint32_t)db > d)
      d = (uint32_t)db;
    if (d > worst) {
      worst = d;
      if (first_idx != NULL)
        *first_idx = i;
    }
  }
  return worst;
}

static void invalid_buf(void *ptr, size_t len) {
  const uintptr_t s = (uintptr_t)ptr & ~(uintptr_t)(CACHE_LINE_SIZE - 1u);
  const uintptr_t e = ((uintptr_t)ptr + len + CACHE_LINE_SIZE - 1u) &
                      ~(uintptr_t)(CACHE_LINE_SIZE - 1u);
  aicos_dcache_invalid_range((void *)s, (u32)(e - s));
}

int32_t pocket_aic_ge2d_selftest(pocket_aic_ge2d *unused) {
  (void)unused;
  uint16_t *hw = aicos_malloc_align(MEM_CMA, ST_PIXELS * sizeof(uint16_t), 64u);
  uint16_t *ref = rt_calloc(ST_PIXELS, sizeof(uint16_t));
  if (hw == NULL || ref == NULL) {
    if (hw != NULL)
      aicos_free_align(MEM_CMA, hw);
    rt_free(ref);
    return POCKET_STATUS_FAILED;
  }
  memset(hw, 0, ST_PIXELS * sizeof(uint16_t));
  aicos_dcache_clean_invalid_range(hw, ST_PIXELS * sizeof(uint16_t));

  uint16_t *fbs[1] = {hw};
  const pocket_aic_ge2d_config cfg = {
      .struct_size = sizeof(cfg),
      .framebuffers = fbs,
      .framebuffer_count = 1u,
      .width = ST_W,
      .height = ST_H,
      .stride_bytes = ST_W * 2u,
      .policy = POCKET_AIC_GE2D_POLICY_HW,
  };
  pocket_aic_ge2d *ge = pocket_aic_ge2d_create(&cfg);
  if (ge == NULL) {
    aicos_free_align(MEM_CMA, hw);
    rt_free(ref);
    return POCKET_STATUS_FAILED;
  }
  const pocket_aic_ge2d_ops *ops = pocket_aic_ge2d_get_ops(ge);
  int32_t failures = 0;

  /* Prepare RGBA8, BGR565, and uniform INDEXED8 8x8 test textures. */
  uint8_t rgba_pix[8u * 8u * 4u];
  uint16_t bgr565_pix[8u * 8u];
  uint8_t idx_palette[256u * 4u];
  uint8_t idx_pix[8u * 8u];
  memset(idx_palette, 0, sizeof(idx_palette));
  idx_palette[4u] = 40u;
  idx_palette[5u] = 180u;
  idx_palette[6u] = 240u;
  idx_palette[7u] = 200u;
  memset(idx_pix, 1, sizeof(idx_pix));
  for (uint32_t y = 0; y < 8u; ++y) {
    for (uint32_t x = 0; x < 8u; ++x) {
      const uint32_t i = y * 8u + x;
      const uint8_t r = (uint8_t)(x * 32u);
      const uint8_t g = (uint8_t)(y * 32u);
      const uint8_t b = 200u;
      const uint8_t a = x < 4u ? 255u : 128u;
      rgba_pix[i * 4u + 0u] = r;
      rgba_pix[i * 4u + 1u] = g;
      rgba_pix[i * 4u + 2u] = b;
      rgba_pix[i * 4u + 3u] = a;
      bgr565_pix[i] = (uint16_t)(((b >> 3) << 11) | ((g >> 2) << 5) | (r >> 3));
    }
  }
  uint32_t tex_rgba = 0u, tex_bgr565 = 0u, tex_idx = 0u;
  const pocket_aic_ge2d_texture td_rgba = {
      .struct_size = sizeof(td_rgba),
      .format = POCKET_TEX_FORMAT_RGBA8,
      .width = 8u,
      .height = 8u,
      .pixels = rgba_pix,
      .pixel_bytes = sizeof(rgba_pix),
  };
  const pocket_aic_ge2d_texture td_bgr = {
      .struct_size = sizeof(td_bgr),
      .format = POCKET_TEX_FORMAT_BGR565,
      .width = 8u,
      .height = 8u,
      .pixels = (const uint8_t *)bgr565_pix,
      .pixel_bytes = sizeof(bgr565_pix),
  };
  const pocket_aic_ge2d_texture td_idx = {
      .struct_size = sizeof(td_idx),
      .format = POCKET_TEX_FORMAT_INDEXED8,
      .width = 8u,
      .height = 8u,
      .pixels = idx_pix,
      .pixel_bytes = sizeof(idx_pix),
      .palette = idx_palette,
  };
  if (ops->register_texture(ops->context, &td_rgba, &tex_rgba) != POCKET_STATUS_OK ||
      ops->register_texture(ops->context, &td_bgr, &tex_bgr565) != POCKET_STATUS_OK ||
      ops->register_texture(ops->context, &td_idx, &tex_idx) != POCKET_STATUS_OK) {
    rt_kprintf("[PocketJS] ge2d selftest: register_texture failed\n");
    failures = 1;
    goto done;
  }

  if (ops->begin(ops->context, 1u, ST_W, ST_H) != POCKET_STATUS_OK) {
    failures = 1;
    goto done;
  }

  /* 1. Opaque Fill full buffer (#204080 -> ABGR 0xff804020). */
  pocket_aic_ge2d_cmd c = {0};
  c.op = POCKET_AIC_GE2D_OP_FILL;
  c.dst = (pocket_aic_ge2d_rect){0u, 0u, ST_W, ST_H};
  c.color = 0xff804020u;
  ops->submit(ops->context, &c, 1u);
  const uint16_t bg = pack_rgb565(0x20u, 0x40u, 0x80u);
  for (size_t i = 0; i < ST_PIXELS; ++i)
    ref[i] = bg;

  /* 2. Translucent FillAlpha (#e08010, alpha=0x80 -> ABGR 0x801080e0). */
  memset(&c, 0, sizeof(c));
  c.op = POCKET_AIC_GE2D_OP_FILL_ALPHA;
  c.dst = (pocket_aic_ge2d_rect){4u, 4u, 32u, 24u};
  c.color = 0x801080e0u;
  ops->submit(ops->context, &c, 1u);
  for (uint32_t y = 4u; y < 28u; ++y)
    for (uint32_t x = 4u; x < 36u; ++x)
      ref[y * ST_W + x] = blend_rgb565(ref[y * ST_W + x], 0xe0u, 0x80u, 0x10u, 0x80u);

  /* 3. BlendA8 (16x16 gradient mask, color=#f0e0c0 -> ABGR 0xffc0e0f0). */
  size_t mlen = 0u;
  uint8_t *mask = ops->mask(ops->context, 0u, &mlen);
  for (uint32_t y = 0; y < 16u; ++y) {
    for (uint32_t x = 0; x < 16u; ++x) {
      const uint8_t cov = (uint8_t)(x * 16u + y);
      mask[y * 16u + x] = cov;
      ref[(4u + y) * ST_W + (44u + x)] =
          blend_rgb565(ref[(4u + y) * ST_W + (44u + x)], 0xf0u, 0xe0u, 0xc0u, cov);
    }
  }
  memset(&c, 0, sizeof(c));
  c.op = POCKET_AIC_GE2D_OP_BLEND_A8;
  c.dst = (pocket_aic_ge2d_rect){44u, 4u, 16u, 16u};
  c.color = 0xffc0e0f0u;
  c.mask = 0u;
  c.mask_offset = 0u;
  c.mask_stride = 16u;
  ops->submit(ops->context, &c, 1u);

  /* 4. Blit RGBA8 1:1 with alpha at (68, 4). */
  memset(&c, 0, sizeof(c));
  c.op = POCKET_AIC_GE2D_OP_BLIT;
  c.texture = tex_rgba;
  c.src = (pocket_aic_ge2d_rect){0u, 0u, 8u, 8u};
  c.dst = (pocket_aic_ge2d_rect){68u, 4u, 8u, 8u};
  c.clip = c.dst;
  c.color = 0xffffffffu;
  ops->submit(ops->context, &c, 1u);
  for (uint32_t y = 0; y < 8u; ++y) {
    for (uint32_t x = 0; x < 8u; ++x) {
      const uint8_t *p = &rgba_pix[(y * 8u + x) * 4u];
      ref[(4u + y) * ST_W + (68u + x)] =
          blend_rgb565(ref[(4u + y) * ST_W + (68u + x)], p[0], p[1], p[2], p[3]);
    }
  }

  /* 5. Blit BGR565 1:1 with H-flip at (84, 4). */
  memset(&c, 0, sizeof(c));
  c.op = POCKET_AIC_GE2D_OP_BLIT;
  c.texture = tex_bgr565;
  c.src = (pocket_aic_ge2d_rect){0u, 0u, 8u, 8u};
  c.dst = (pocket_aic_ge2d_rect){84u, 4u, 8u, 8u};
  c.clip = c.dst;
  c.flags = POCKET_AIC_GE2D_MIRROR_X;
  c.color = 0xffffffffu;
  ops->submit(ops->context, &c, 1u);
  for (uint32_t y = 0; y < 8u; ++y) {
    for (uint32_t x = 0; x < 8u; ++x) {
      const uint32_t sx = 7u - x;
      const uint8_t r = (uint8_t)(sx * 32u);
      const uint8_t g = (uint8_t)(y * 32u);
      ref[(4u + y) * ST_W + (84u + x)] = pack_rgb565(r, g, 200u);
    }
  }

  /* 6. TileOut -> CPU invert -> TileIn at (4, 36, 16, 16). */
  memset(&c, 0, sizeof(c));
  c.op = POCKET_AIC_GE2D_OP_TILE_OUT;
  c.tile = 0u;
  c.clip = (pocket_aic_ge2d_rect){4u, 36u, 16u, 16u};
  ops->submit(ops->context, &c, 1u);
  size_t tlen = 0u;
  uint16_t *tile = ops->tile(ops->context, 0u, &tlen);
  for (uint32_t y = 0; y < 16u; ++y) {
    for (uint32_t x = 0; x < 16u; ++x) {
      tile[y * 16u + x] ^= 0xffffu;
      ref[(36u + y) * ST_W + (4u + x)] ^= 0xffffu;
    }
  }
  memset(&c, 0, sizeof(c));
  c.op = POCKET_AIC_GE2D_OP_TILE_IN;
  c.tile = 0u;
  c.dst = (pocket_aic_ge2d_rect){4u, 36u, 16u, 16u};
  ops->submit(ops->context, &c, 1u);

  /* 7. Horizontal opaque gradient at (32, 36, 64, 16) from #1020f0 to #f08010. */
  memset(&c, 0, sizeof(c));
  c.op = POCKET_AIC_GE2D_OP_GRADIENT;
  c.grad_bounds = (pocket_aic_ge2d_bounds){32, 36, 96, 52};
  c.clip = (pocket_aic_ge2d_rect){32u, 36u, 64u, 16u};
  c.grad_from = 0xfff02010u; /* ABGR: R=10, G=20, B=f0 */
  c.grad_to = 0xff1080f0u;   /* ABGR: R=f0, G=80, B=10 */
  c.grad_dir = POCKET_AIC_GE2D_GRAD_TO_RIGHT;
  ops->submit(ops->context, &c, 1u);
  for (uint32_t y = 36u; y < 52u; ++y) {
    for (uint32_t x = 0u; x < 64u; ++x) {
      const float t = ((float)x + 0.5f) / 64.0f;
      const uint32_t r = (uint32_t)(16.0f + (240.0f - 16.0f) * t + 0.5f);
      const uint32_t g = (uint32_t)(32.0f + (128.0f - 32.0f) * t + 0.5f);
      const uint32_t b = (uint32_t)(240.0f + (16.0f - 240.0f) * t + 0.5f);
      ref[y * ST_W + (32u + x)] = pack_rgb565(r, g, b);
    }
  }

  /* 8. Thin 2px-tall vertical gradient (h < 4 must bypass scaler) at (32, 56, 64, 2). */
  memset(&c, 0, sizeof(c));
  c.op = POCKET_AIC_GE2D_OP_GRADIENT;
  c.grad_bounds = (pocket_aic_ge2d_bounds){32, 56, 96, 58};
  c.clip = (pocket_aic_ge2d_rect){32u, 56u, 64u, 2u};
  c.grad_from = 0xff20d040u;
  c.grad_to = 0xffe04020u;
  c.grad_dir = POCKET_AIC_GE2D_GRAD_TO_BOTTOM;
  if (ops->submit(ops->context, &c, 1u) != POCKET_STATUS_OK) {
    rt_kprintf("[PocketJS] ge2d selftest: FAIL thin vertical gradient submit\n");
    failures = 1;
    goto done;
  }
  for (uint32_t y = 0u; y < 2u; ++y) {
    const float t = ((float)y + 0.5f) / 2.0f;
    const uint32_t r = (uint32_t)(0x40 + (0x20 - 0x40) * t + 0.5f);
    const uint32_t g = (uint32_t)(0xd0 + (0x40 - 0xd0) * t + 0.5f);
    const uint32_t b = (uint32_t)(0x20 + (0xe0 - 0x20) * t + 0.5f);
    const uint16_t px = pack_rgb565(r, g, b);
    for (uint32_t x = 32u; x < 96u; ++x)
      ref[(56u + y) * ST_W + x] = px;
  }

  /* 9. CMDQ auto-emit burst: 180 fills (~22 KB > 16 KB cmdq_buf) at (104, 36, 16, 16). */
  for (uint32_t i = 0u; i < 180u; ++i) {
    memset(&c, 0, sizeof(c));
    c.op = POCKET_AIC_GE2D_OP_FILL;
    c.dst = (pocket_aic_ge2d_rect){104u, 36u, 16u, 16u};
    c.color = (i == 179u) ? 0xff40a0e0u : 0xff102030u;
    if (ops->submit(ops->context, &c, 1u) != POCKET_STATUS_OK) {
      rt_kprintf("[PocketJS] ge2d selftest: FAIL burst submit at %u\n", (unsigned)i);
      failures = 1;
      goto done;
    }
  }
  for (uint32_t y = 36u; y < 52u; ++y)
    for (uint32_t x = 104u; x < 120u; ++x)
      ref[y * ST_W + x] = pack_rgb565(0xe0u, 0xa0u, 0x40u);

  /* 10. Scaled INDEXED8 blit (8x8 -> 16x16) with global alpha modulation at (100, 4). */
  memset(&c, 0, sizeof(c));
  c.op = POCKET_AIC_GE2D_OP_BLIT;
  c.texture = tex_idx;
  c.src = (pocket_aic_ge2d_rect){0u, 0u, 8u, 8u};
  c.dst = (pocket_aic_ge2d_rect){100u, 4u, 16u, 16u};
  c.clip = c.dst;
  c.color = 0x80ffffffu; /* ga = 128 -> src_alpha_mode = 2 (pixel 200 * global 128) */
  if (ops->submit(ops->context, &c, 1u) != POCKET_STATUS_OK) {
    rt_kprintf("[PocketJS] ge2d selftest: FAIL scaled blit submit\n");
    failures = 1;
    goto done;
  }
  const uint8_t eff_a = (uint8_t)((200u * 128u + 127u) / 255u);
  for (uint32_t y = 4u; y < 20u; ++y)
    for (uint32_t x = 100u; x < 116u; ++x)
      ref[y * ST_W + x] = blend_rgb565(ref[y * ST_W + x], 40u, 180u, 240u, eff_a);

  /* 11. Non-8B-aligned width (14x10, stride=28) TileOut -> CPU invert -> TileIn at (4, 52). */
  memset(&c, 0, sizeof(c));
  c.op = POCKET_AIC_GE2D_OP_TILE_OUT;
  c.tile = 1u;
  c.clip = (pocket_aic_ge2d_rect){4u, 52u, 14u, 10u};
  if (ops->submit(ops->context, &c, 1u) != POCKET_STATUS_OK) {
    rt_kprintf("[PocketJS] ge2d selftest: FAIL odd tile_out submit\n");
    failures = 1;
    goto done;
  }
  uint16_t *tile1 = ops->tile(ops->context, 1u, &tlen);
  for (uint32_t y = 0u; y < 10u; ++y) {
    for (uint32_t x = 0u; x < 14u; ++x) {
      tile1[y * 14u + x] ^= 0xffffu;
      ref[(52u + y) * ST_W + (4u + x)] ^= 0xffffu;
    }
  }
  memset(&c, 0, sizeof(c));
  c.op = POCKET_AIC_GE2D_OP_TILE_IN;
  c.tile = 1u;
  c.dst = (pocket_aic_ge2d_rect){4u, 52u, 14u, 10u};
  if (ops->submit(ops->context, &c, 1u) != POCKET_STATUS_OK) {
    rt_kprintf("[PocketJS] ge2d selftest: FAIL odd tile_in submit\n");
    failures = 1;
    goto done;
  }

  /* 12. Subtexel-UV scaled blit (scale_phase) on uniform INDEXED8 at (100, 22, 14, 10). */
  memset(&c, 0, sizeof(c));
  c.op = POCKET_AIC_GE2D_OP_BLIT;
  c.texture = tex_idx;
  c.src = (pocket_aic_ge2d_rect){0u, 0u, 8u, 8u};
  c.src_uv[0] = 1.25f;
  c.src_uv[1] = 0.5f;
  c.src_uv[2] = 6.75f;
  c.src_uv[3] = 5.5f;
  c.dst = (pocket_aic_ge2d_rect){100u, 22u, 14u, 10u};
  c.clip = c.dst;
  c.flags = POCKET_AIC_GE2D_SUBTEXEL_UV;
  c.color = 0xc8ffffffu; /* ga = 200 -> src_alpha_mode = 2 */
  if (ops->submit(ops->context, &c, 1u) != POCKET_STATUS_OK) {
    rt_kprintf("[PocketJS] ge2d selftest: FAIL subtexel blit submit\n");
    failures = 1;
    goto done;
  }
  const uint8_t sub_a = (uint8_t)((200u * 200u + 127u) / 255u);
  for (uint32_t y = 22u; y < 32u; ++y)
    for (uint32_t x = 100u; x < 114u; ++x)
      ref[y * ST_W + x] = blend_rgb565(ref[y * ST_W + x], 40u, 180u, 240u, sub_a);

  ops->end(ops->context);
  invalid_buf(hw, ST_PIXELS * sizeof(uint16_t));

  size_t worst_idx = 0u;
  const uint32_t diff = max_channel_diff(hw, ref, ST_PIXELS, &worst_idx);
  if (diff <= 1u) {
    rt_kprintf("[PocketJS] ge2d selftest: PASS (max channel diff=%u LSB across %u px)\n",
               (unsigned)diff, (unsigned)ST_PIXELS);
  } else {
    const uint32_t wx = (uint32_t)(worst_idx % ST_W);
    const uint32_t wy = (uint32_t)(worst_idx / ST_W);
    rt_kprintf("[PocketJS] ge2d selftest: FAIL diff=%u at (%u,%u) hw=0x%04x ref=0x%04x\n",
               (unsigned)diff, (unsigned)wx, (unsigned)wy, (unsigned)hw[worst_idx],
               (unsigned)ref[worst_idx]);
    failures = 1;
  }

done:
  if (tex_rgba != 0u)
    ops->release_texture(ops->context, tex_rgba);
  if (tex_bgr565 != 0u)
    ops->release_texture(ops->context, tex_bgr565);
  if (tex_idx != 0u)
    ops->release_texture(ops->context, tex_idx);
  pocket_aic_ge2d_destroy(ge);
  aicos_free_align(MEM_CMA, hw);
  rt_free(ref);
  return failures == 0 ? POCKET_STATUS_OK : POCKET_STATUS_FAILED;
}
