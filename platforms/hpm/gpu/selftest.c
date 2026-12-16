/* On-device hardware pixel-parity selftest for the HPM6880 VG-Lite + PDMA
 * executor. Exercises every GPU command and texture format into a real
 * non-cacheable framebuffer and verifies actual silicon pixels against an
 * independent RGB565 reference. */
#include <stdio.h>
#include <string.h>

#include "internal.h"

static inline uint16_t pack565(uint32_t r, uint32_t g, uint32_t b) {
  return (uint16_t)(((r >> 3) << 11) | ((g >> 2) << 5) | (b >> 3));
}

static inline uint16_t blend565(uint16_t dst, uint32_t r, uint32_t g, uint32_t b, uint32_t a) {
  if (a == 0u)
    return dst;
  if (a >= 255u)
    return pack565(r, g, b);
  const uint32_t dr = (((dst >> 11) & 31u) << 3) | (((dst >> 11) & 31u) >> 2);
  const uint32_t dg = (((dst >> 5) & 63u) << 2) | (((dst >> 5) & 63u) >> 4);
  const uint32_t db = ((dst & 31u) << 3) | ((dst & 31u) >> 2);
  const uint32_t inv = 255u - a;
  const uint32_t or_ = (r * a + dr * inv + 127u) / 255u;
  const uint32_t og_ = (g * a + dg * inv + 127u) / 255u;
  const uint32_t ob_ = (b * a + db * inv + 127u) / 255u;
  return pack565(or_, og_, ob_);
}

static uint32_t pixel_channel_diff(uint16_t a, uint16_t b) {
  const int32_t dr = (int32_t)((a >> 11) & 31u) - (int32_t)((b >> 11) & 31u);
  const int32_t dg = (int32_t)((a >> 5) & 63u) - (int32_t)((b >> 5) & 63u);
  const int32_t db = (int32_t)(a & 31u) - (int32_t)(b & 31u);
  const uint32_t ar = (uint32_t)(dr < 0 ? -dr : dr);
  const uint32_t ag = (uint32_t)(dg < 0 ? -dg : dg);
  const uint32_t ab = (uint32_t)(db < 0 ? -db : db);
  const uint32_t m = ar > ag ? ar : ag;
  return ab > m ? ab : m;
}

static void record_check(const char *name, const uint16_t *fb, uint32_t stride,
                         uint32_t x0, uint32_t y0, uint32_t w, uint32_t h,
                         uint16_t expected, uint32_t tol,
                         pocket_hpm_gpu_selftest_result *res) {
  uint32_t worst = 0u, bx = 0u, by = 0u;
  uint16_t bval = 0u;
  for (uint32_t y = y0; y < y0 + h; ++y) {
    for (uint32_t x = x0; x < x0 + w; ++x) {
      const uint16_t actual = fb[(size_t)y * stride + x];
      const uint32_t d = pixel_channel_diff(actual, expected);
      if (d > worst) {
        worst = d;
        bx = x;
        by = y;
        bval = actual;
      }
    }
  }
  if (worst > res->max_channel_diff)
    res->max_channel_diff = worst;
  if (worst <= tol) {
    ++res->passed;
  } else {
    ++res->failed;
    printf("[PocketJS] GPU selftest FAIL [%s]: (%u,%u) got=0x%04x exp=0x%04x diff=%u\r\n",
           name, (unsigned)bx, (unsigned)by, (unsigned)bval, (unsigned)expected, (unsigned)worst);
  }
}

int32_t pocket_hpm_gpu_selftest(pocket_hpm_gpu *gpu, uint32_t fb_index,
                                pocket_hpm_gpu_selftest_result *out) {
  const pocket_hpm_gpu_ops *ops = pocket_hpm_gpu_ops_get(gpu);
  uint16_t *fb = NULL;
  uint32_t width = 0u, height = 0u;
  if (ops == NULL || !hpm_gpu_framebuffer_info(fb_index, &fb, &width, &height) ||
      width < 320u || height < 256u)
    return POCKET_STATUS_INVALID;

  pocket_hpm_gpu_selftest_result res = {0};
  const pocket_hpm_gpu_policy saved = pocket_hpm_gpu_get_policy(gpu);
  const uint64_t handle = (uint64_t)fb_index + 1u;

  /* 1. Opaque fill via VG-Lite (verifies R/G/B channel order on GC555). */
  pocket_hpm_gpu_set_policy(gpu, POCKET_HPM_GPU_POLICY_VGLITE_ONLY);
  if (ops->begin(ops->context, handle, width, height) != POCKET_STATUS_OK)
    goto fail;
  const pocket_hpm_gpu_cmd fill_vg = {
      .op = POCKET_HPM_GPU_OP_FILL,
      .dst = {0, 0, 128, 64},
      .color = 0xFF3060E0u, /* R=0xE0, G=0x60, B=0x30 */
  };
  if (ops->submit(ops->context, &fill_vg, 1u) != POCKET_STATUS_OK ||
      ops->end(ops->context) != POCKET_STATUS_OK)
    goto fail;
  record_check("vglite_fill_opaque", fb, width, 0, 0, 128, 64, pack565(0xE0, 0x60, 0x30), 0u, &res);

  /* 2. Opaque fill via PDMA (verifies R/G/B channel order on HPM_PDMA). */
  pocket_hpm_gpu_set_policy(gpu, POCKET_HPM_GPU_POLICY_PDMA_PREFERRED);
  if (ops->begin(ops->context, handle, width, height) != POCKET_STATUS_OK)
    goto fail;
  const pocket_hpm_gpu_cmd fill_pdma = {
      .op = POCKET_HPM_GPU_OP_FILL,
      .dst = {128, 0, 128, 64},
      .color = 0xFF20C840u, /* R=0x40, G=0xC8, B=0x20 */
  };
  if (ops->submit(ops->context, &fill_pdma, 1u) != POCKET_STATUS_OK ||
      ops->end(ops->context) != POCKET_STATUS_OK)
    goto fail;
  record_check("pdma_fill_opaque", fb, width, 128, 0, 128, 64, pack565(0x40, 0xC8, 0x20), 0u, &res);

  /* 3. Translucent solid fill over VG-Lite base (also sets a small 48x32 path bbox
   *    before gradient test to prove no tess_w_h width truncation). */
  pocket_hpm_gpu_set_policy(gpu, POCKET_HPM_GPU_POLICY_HYBRID);
  if (ops->begin(ops->context, handle, width, height) != POCKET_STATUS_OK)
    goto fail;
  const pocket_hpm_gpu_cmd fill_alpha = {
      .op = POCKET_HPM_GPU_OP_FILL_ALPHA,
      .dst = {16, 16, 48, 32},
      .color = 0x80F04020u, /* R=0x20, G=0x40, B=0xF0, A=0x80 */
  };
  if (ops->submit(ops->context, &fill_alpha, 1u) != POCKET_STATUS_OK ||
      ops->end(ops->context) != POCKET_STATUS_OK)
    goto fail;
  const uint16_t exp_alpha = blend565(pack565(0xE0, 0x60, 0x30), 0x20, 0x40, 0xF0, 0x80);
  record_check("vglite_fill_alpha", fb, width, 16, 16, 48, 32, exp_alpha, 1u, &res);

  /* 4. A8 mask blend with unaligned width (20px -> 32B stride) and uniform 0xA0 coverage. */
  size_t mask_len = 0u;
  uint8_t *mask = ops->mask(ops->context, 0u, &mask_len);
  if (mask == NULL || mask_len < 32u * 24u)
    goto fail;
  memset(mask, 0, 32u * 24u);
  for (uint32_t y = 0; y < 24u; ++y)
    memset(mask + y * 32u, 0xA0, 20u);

  if (ops->begin(ops->context, handle, width, height) != POCKET_STATUS_OK)
    goto fail;
  const pocket_hpm_gpu_cmd blend_a8 = {
      .op = POCKET_HPM_GPU_OP_BLEND_A8,
      .dst = {72, 16, 20, 24},
      .color = 0xFF10E0F8u, /* R=0xF8, G=0xE0, B=0x10, A=0xFF */
      .mask = 0u,
      .mask_offset = 0u,
      .mask_stride = 32u,
  };
  if (ops->submit(ops->context, &blend_a8, 1u) != POCKET_STATUS_OK ||
      ops->end(ops->context) != POCKET_STATUS_OK)
    goto fail;
  const uint16_t exp_a8 = blend565(pack565(0xE0, 0x60, 0x30), 0xF8, 0xE0, 0x10, 0xA0);
  record_check("vglite_blend_a8", fb, width, 72, 16, 20, 24, exp_a8, 1u, &res);

  /* 5. Clipped linear gradient (ToRight: red -> blue over [0, 128), clipped to [32, 96))
   *    plus translucent vertical ToBottom gradient over solid green background. */
  if (ops->begin(ops->context, handle, width, height) != POCKET_STATUS_OK)
    goto fail;
  const pocket_hpm_gpu_cmd grad_cmds[4] = {
      {.op = POCKET_HPM_GPU_OP_FILL, .dst = {0, 64, 128, 32}, .color = 0xFF000000u},
      {
          .op = POCKET_HPM_GPU_OP_GRADIENT,
          .grad_bounds = {0, 64, 128, 96},
          .clip = {32, 64, 64, 32},
          .grad_from = 0xFF0000FFu, /* R=255, G=0, B=0 */
          .grad_to = 0xFFFF0000u,   /* R=0, G=0, B=255 */
          .grad_dir = POCKET_HPM_GPU_GRAD_TO_RIGHT,
      },
      {.op = POCKET_HPM_GPU_OP_FILL, .dst = {144, 64, 32, 32}, .color = 0xFF00FF00u},
      {
          .op = POCKET_HPM_GPU_OP_GRADIENT,
          .grad_bounds = {144, 64, 176, 96},
          .clip = {144, 64, 32, 32},
          .grad_from = 0x800000FFu, /* top: R=255, G=0, B=0, A=128 */
          .grad_to = 0x80FF0000u,   /* bottom: R=0, G=0, B=255, A=128 */
          .grad_dir = POCKET_HPM_GPU_GRAD_TO_BOTTOM,
      },
  };
  if (ops->submit(ops->context, grad_cmds, 4u) != POCKET_STATUS_OK ||
      ops->end(ops->context) != POCKET_STATUS_OK)
    goto fail;
  record_check("vglite_grad_outside", fb, width, 0, 64, 32, 32, 0x0000u, 0u, &res);
  record_check("vglite_grad_mid", fb, width, 64, 64, 1, 32, pack565(127, 0, 128), 2u, &res);
  record_check("vglite_grad_right_edge", fb, width, 95, 64, 1, 32, pack565(64, 0, 191), 2u, &res);
  record_check("vglite_grad_alpha_vert_top", fb, width, 144, 64, 32, 1,
               blend565(pack565(0, 255, 0), 251, 0, 4, 128), 2u, &res);
  record_check("vglite_grad_alpha_vert_mid", fb, width, 144, 80, 32, 1,
               blend565(pack565(0, 255, 0), 123, 0, 132, 128), 2u, &res);

  /* 6. BGR565 texture blit via VG-Lite (even X, odd X 2x scaled, sub-rect) AND PDMA. */
  static uint16_t tex565[16 * 16];
  const uint16_t bgr565_red_orange = (31u) | (32u << 5) | (4u << 11); /* R=31, G=32, B=4 */
  const uint16_t bgr565_cyan = (2u) | (56u << 5) | (28u << 11);       /* R=2, G=56, B=28 */
  const uint16_t exp_rgb565 = (31u << 11) | (32u << 5) | 4u;
  const uint16_t exp_cyan = (2u << 11) | (56u << 5) | 28u;
  for (uint32_t y = 0; y < 16u; ++y) {
    for (uint32_t x = 0; x < 16u; ++x)
      tex565[y * 16u + x] = (x >= 8u && y >= 8u) ? bgr565_cyan : bgr565_red_orange;
  }

  const pocket_hpm_gpu_texture tdesc565 = {
      .struct_size = sizeof(tdesc565),
      .format = POCKET_TEX_FORMAT_BGR565,
      .width = 16u,
      .height = 16u,
      .pixels = (const uint8_t *)tex565,
      .pixel_bytes = sizeof(tex565),
      .palette = NULL,
  };
  uint32_t tid565 = 0u;
  if (ops->register_texture(ops->context, &tdesc565, &tid565) != POCKET_STATUS_OK)
    goto fail;

  pocket_hpm_gpu_set_policy(gpu, POCKET_HPM_GPU_POLICY_VGLITE_ONLY);
  if (ops->begin(ops->context, handle, width, height) != POCKET_STATUS_OK)
    goto fail;
  const pocket_hpm_gpu_cmd blit_vg_cmds[4] = {
      {
          .op = POCKET_HPM_GPU_OP_BLIT,
          .texture = tid565,
          .src = {0, 0, 8, 8},
          .dst = {0, 112, 16, 16},
          .clip = {0, 112, 16, 16},
          .color = 0xFFFFFFFFu,
      },
      {
          /* Odd X (x=19) 2x scaled POINT blit verifies VG_SW_BLIT_PRECISION_OPT bypass. */
          .op = POCKET_HPM_GPU_OP_BLIT,
          .texture = tid565,
          .src = {8, 8, 8, 8},
          .dst = {19, 112, 16, 16},
          .clip = {19, 112, 16, 16},
          .color = 0xFFFFFFFFu,
      },
      {
          /* Fractional sub-texel UV window inside bottom-right cyan quadrant [8..16, 8..16]. */
          .op = POCKET_HPM_GPU_OP_BLIT,
          .flags = POCKET_HPM_GPU_SUBTEXEL_UV,
          .texture = tid565,
          .src = {0, 0, 16, 16},
          .src_uv = {8.35f, 8.35f, 15.65f, 15.65f},
          .dst = {217, 112, 15, 16},
          .clip = {217, 112, 15, 16},
          .color = 0xFFFFFFFFu,
      },
      {
          /* 90-degree rotated BLIT_QUAD of bottom-right cyan sub-rect. */
          .op = POCKET_HPM_GPU_OP_BLIT_QUAD,
          .texture = tid565,
          .src = {8, 8, 8, 8},
          .clip = {240, 112, 16, 16},
          .quad = {{256, 112}, {240, 112}, {240, 128}, {256, 128}},
          .color = 0xFFFFFFFFu,
      },
  };
  if (ops->submit(ops->context, blit_vg_cmds, 4u) != POCKET_STATUS_OK ||
      (ops->flush != NULL && ops->flush(ops->context) != POCKET_STATUS_OK) ||
      ops->end(ops->context) != POCKET_STATUS_OK)
    goto fail;
  record_check("vglite_blit_5650", fb, width, 0, 112, 16, 16, exp_rgb565, 0u, &res);
  record_check("vglite_blit_odd_subrect", fb, width, 19, 112, 16, 16, exp_cyan, 0u, &res);
  record_check("vglite_blit_subtexel", fb, width, 217, 112, 15, 16, exp_cyan, 0u, &res);
  record_check("vglite_blit_quad", fb, width, 240, 112, 16, 16, exp_cyan, 0u, &res);

  pocket_hpm_gpu_set_policy(gpu, POCKET_HPM_GPU_POLICY_PDMA_PREFERRED);
  if (ops->begin(ops->context, handle, width, height) != POCKET_STATUS_OK)
    goto fail;
  const pocket_hpm_gpu_cmd blit_pdma = {
      .op = POCKET_HPM_GPU_OP_BLIT,
      .texture = tid565,
      .src = {0, 0, 8, 8},
      .dst = {40, 112, 8, 8},
      .clip = {40, 112, 8, 8},
      .color = 0xFFFFFFFFu,
  };
  if (ops->submit(ops->context, &blit_pdma, 1u) != POCKET_STATUS_OK ||
      ops->end(ops->context) != POCKET_STATUS_OK)
    goto fail;
  record_check("pdma_blit_5650", fb, width, 40, 112, 8, 8, exp_rgb565, 0u, &res);
  ops->release_texture(ops->context, tid565);

  /* 7. RGBA8 straight-alpha blit + RGB modulate (tests VG_LITE_BLEND_NORMAL_LVGL). */
  static uint8_t tex8888[16 * 16 * 4];
  for (uint32_t i = 0; i < 256u; ++i) {
    tex8888[i * 4u + 0u] = 0x20u; /* R */
    tex8888[i * 4u + 1u] = 0xF0u; /* G */
    tex8888[i * 4u + 2u] = 0x80u; /* B */
    tex8888[i * 4u + 3u] = 0x80u; /* straight A=128 */
  }
  const pocket_hpm_gpu_texture tdesc8888 = {
      .struct_size = sizeof(tdesc8888),
      .format = POCKET_TEX_FORMAT_RGBA8,
      .width = 16u,
      .height = 16u,
      .pixels = tex8888,
      .pixel_bytes = sizeof(tex8888),
      .palette = NULL,
  };
  uint32_t tid8888 = 0u;
  if (ops->register_texture(ops->context, &tdesc8888, &tid8888) != POCKET_STATUS_OK)
    goto fail;
  pocket_hpm_gpu_set_policy(gpu, POCKET_HPM_GPU_POLICY_HYBRID);
  if (ops->begin(ops->context, handle, width, height) != POCKET_STATUS_OK)
    goto fail;
  const pocket_hpm_gpu_cmd blit8888_cmds[4] = {
      {.op = POCKET_HPM_GPU_OP_FILL, .dst = {64, 112, 16, 16}, .color = 0xFF1020C0u},
      {
          .op = POCKET_HPM_GPU_OP_BLIT,
          .texture = tid8888,
          .src = {0, 0, 16, 16},
          .dst = {64, 112, 16, 16},
          .clip = {64, 112, 16, 16},
          .color = 0xFFFFFFFFu,
      },
      {.op = POCKET_HPM_GPU_OP_FILL, .dst = {64, 136, 16, 16}, .color = 0xFF000000u},
      {
          /* Tint RGB=(0x80, 0x80, 0xFF) + global alpha 0x80 -> effective alpha 0x40. */
          .op = POCKET_HPM_GPU_OP_BLIT,
          .texture = tid8888,
          .src = {0, 0, 16, 16},
          .dst = {64, 136, 16, 16},
          .clip = {64, 136, 16, 16},
          .color = 0x80FF8080u,
      },
  };
  if (ops->submit(ops->context, blit8888_cmds, 4u) != POCKET_STATUS_OK ||
      ops->end(ops->context) != POCKET_STATUS_OK)
    goto fail;
  const uint16_t exp8888 = blend565(pack565(0xC0, 0x20, 0x10), 0x20, 0xF0, 0x80, 0x80);
  record_check("vglite_blit_8888", fb, width, 64, 112, 16, 16, exp8888, 1u, &res);
  const uint16_t exp_mod = blend565(0x0000u, (0x20u * 0x80u) / 255u, (0xF0u * 0x80u) / 255u,
                                    0x80u, (0x80u * 0x80u) / 255u);
  record_check("vglite_blit_modulate", fb, width, 64, 136, 16, 16, exp_mod, 2u, &res);
  ops->release_texture(ops->context, tid8888);

  /* 8. ABGR4444 straight-alpha blit. */
  static uint16_t tex4444[16 * 16];
  /* A=8 (136), B=12 (204), G=4 (68), R=15 (255) -> (8<<12)|(12<<8)|(4<<4)|15 */
  for (uint32_t i = 0; i < 256u; ++i)
    tex4444[i] = (uint16_t)((8u << 12) | (12u << 8) | (4u << 4) | 15u);
  const pocket_hpm_gpu_texture tdesc4444 = {
      .struct_size = sizeof(tdesc4444),
      .format = POCKET_TEX_FORMAT_ABGR4444,
      .width = 16u,
      .height = 16u,
      .pixels = (const uint8_t *)tex4444,
      .pixel_bytes = sizeof(tex4444),
      .palette = NULL,
  };
  uint32_t tid4444 = 0u;
  if (ops->register_texture(ops->context, &tdesc4444, &tid4444) != POCKET_STATUS_OK)
    goto fail;
  if (ops->begin(ops->context, handle, width, height) != POCKET_STATUS_OK)
    goto fail;
  const pocket_hpm_gpu_cmd blit4444_cmds[2] = {
      {.op = POCKET_HPM_GPU_OP_FILL, .dst = {264, 112, 16, 16}, .color = 0xFF204020u},
      {
          .op = POCKET_HPM_GPU_OP_BLIT,
          .texture = tid4444,
          .src = {0, 0, 16, 16},
          .dst = {264, 112, 16, 16},
          .clip = {264, 112, 16, 16},
          .color = 0xFFFFFFFFu,
      },
  };
  if (ops->submit(ops->context, blit4444_cmds, 2u) != POCKET_STATUS_OK ||
      ops->end(ops->context) != POCKET_STATUS_OK)
    goto fail;
  const uint16_t exp4444 = blend565(pack565(0x20, 0x40, 0x20), 255, 68, 204, 136);
  record_check("vglite_blit_4444", fb, width, 264, 112, 16, 16, exp4444, 2u, &res);
  ops->release_texture(ops->context, tid4444);

  /* 9. INDEXED8 indexed CLUT blit. */
  static uint8_t tex_t8[16 * 16];
  static uint8_t pal_t8[1024];
  memset(tex_t8, 7, sizeof(tex_t8));
  memset(pal_t8, 0, sizeof(pal_t8));
  pal_t8[7 * 4 + 0] = 0xF8u; /* R */
  pal_t8[7 * 4 + 1] = 0x40u; /* G */
  pal_t8[7 * 4 + 2] = 0xD0u; /* B */
  pal_t8[7 * 4 + 3] = 0xFFu; /* A */
  const pocket_hpm_gpu_texture tdesc_t8 = {
      .struct_size = sizeof(tdesc_t8),
      .format = POCKET_TEX_FORMAT_INDEXED8,
      .width = 16u,
      .height = 16u,
      .pixels = tex_t8,
      .pixel_bytes = sizeof(tex_t8),
      .palette = pal_t8,
  };
  uint32_t tid_t8 = 0u;
  if (ops->register_texture(ops->context, &tdesc_t8, &tid_t8) != POCKET_STATUS_OK)
    goto fail;
  if (ops->begin(ops->context, handle, width, height) != POCKET_STATUS_OK)
    goto fail;
  const pocket_hpm_gpu_cmd blit_t8 = {
      .op = POCKET_HPM_GPU_OP_BLIT,
      .texture = tid_t8,
      .src = {0, 0, 16, 16},
      .dst = {96, 112, 16, 16},
      .clip = {96, 112, 16, 16},
      .color = 0xFFFFFFFFu,
  };
  if (ops->submit(ops->context, &blit_t8, 1u) != POCKET_STATUS_OK ||
      ops->end(ops->context) != POCKET_STATUS_OK)
    goto fail;
  record_check("vglite_blit_t8", fb, width, 96, 112, 16, 16, pack565(0xF8, 0x40, 0xD0), 0u, &res);
  ops->release_texture(ops->context, tid_t8);

  /* 10. FillQuad (convex diamond). */
  if (ops->begin(ops->context, handle, width, height) != POCKET_STATUS_OK)
    goto fail;
  const pocket_hpm_gpu_cmd quad_cmds[2] = {
      {.op = POCKET_HPM_GPU_OP_FILL, .dst = {128, 112, 48, 48}, .color = 0xFF000000u},
      {
          .op = POCKET_HPM_GPU_OP_FILL_QUAD,
          .clip = {128, 112, 48, 48},
          .quad = {{152, 116}, {172, 136}, {152, 156}, {132, 136}},
          .color = 0xFF00E0F8u, /* R=0xF8, G=0xE0, B=0x00 */
      },
  };
  if (ops->submit(ops->context, quad_cmds, 2u) != POCKET_STATUS_OK ||
      ops->end(ops->context) != POCKET_STATUS_OK)
    goto fail;
  record_check("vglite_fill_quad_center", fb, width, 148, 132, 8, 8, pack565(0xF8, 0xE0, 0x00), 0u,
               &res);
  record_check("vglite_fill_quad_corner", fb, width, 128, 112, 4, 4, 0x0000u, 0u, &res);

  /* 11. PDMA TileOut -> CPU pixel invert -> TileIn. */
  if (ops->begin(ops->context, handle, width, height) != POCKET_STATUS_OK)
    goto fail;
  const pocket_hpm_gpu_cmd tile_out = {
      .op = POCKET_HPM_GPU_OP_TILE_OUT,
      .clip = {128, 0, 24, 24},
      .tile = 0u,
  };
  if (ops->submit(ops->context, &tile_out, 1u) != POCKET_STATUS_OK ||
      ops->fence(ops->context) != POCKET_STATUS_OK)
    goto fail;
  size_t tile_len = 0u;
  uint16_t *tile = ops->tile(ops->context, 0u, &tile_len);
  if (tile == NULL || tile_len < 24u * 24u)
    goto fail;
  const uint16_t expected_tile_src = pack565(0x40, 0xC8, 0x20);
  const uint16_t modified = (uint16_t)(~expected_tile_src);
  bool tile_match = true;
  for (uint32_t i = 0; i < 24u * 24u; ++i) {
    if (tile[i] != expected_tile_src)
      tile_match = false;
    tile[i] = modified;
  }
  if (tile_match) {
    ++res.passed;
  } else {
    ++res.failed;
    printf("[PocketJS] GPU selftest FAIL [pdma_tile_out]: got=0x%04x exp=0x%04x\r\n",
           (unsigned)tile[0], (unsigned)expected_tile_src);
  }
  const pocket_hpm_gpu_cmd tile_in = {
      .op = POCKET_HPM_GPU_OP_TILE_IN,
      .dst = {192, 112, 24, 24},
      .tile = 0u,
  };
  if (ops->submit(ops->context, &tile_in, 1u) != POCKET_STATUS_OK ||
      ops->end(ops->context) != POCKET_STATUS_OK)
    goto fail;
  record_check("pdma_tile_in", fb, width, 192, 112, 24, 24, modified, 0u, &res);

  /* Clear framebuffer back to black so boot starts cleanly. */
  if (ops->begin(ops->context, handle, width, height) == POCKET_STATUS_OK) {
    const pocket_hpm_gpu_cmd clear_all = {
        .op = POCKET_HPM_GPU_OP_FILL,
        .dst = {0, 0, width, height},
        .color = 0xFF000000u,
    };
    (void)ops->submit(ops->context, &clear_all, 1u);
    (void)ops->end(ops->context);
  }

  pocket_hpm_gpu_set_policy(gpu, saved);
  if (out != NULL)
    *out = res;
  printf("[PocketJS] GPU selftest: %u passed, %u failed (max_diff=%u LSB)\r\n",
         (unsigned)res.passed, (unsigned)res.failed, (unsigned)res.max_channel_diff);
  return res.failed == 0u ? POCKET_STATUS_OK : POCKET_STATUS_FAILED;

fail:
  (void)ops->end(ops->context);
  pocket_hpm_gpu_set_policy(gpu, saved);
  if (out != NULL)
    *out = res;
  printf("[PocketJS] GPU selftest aborted (passed=%u failed=%u)\r\n", (unsigned)res.passed,
         (unsigned)res.failed);
  return POCKET_STATUS_FAILED;
}
