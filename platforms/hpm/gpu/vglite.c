/* HPM6880 Vivante GC555 VG-Lite backend.
 *
 * Commands accumulate inside the VG-Lite command buffer with zero per-op stalls
 * and drain on fence, engine switch, gradient ring exhaustion, or frame end.
 *
 * Key GC555 hardware details handled here:
 * - Target RGB565 framebuffers use VG_LITE_BGR565 (LSB=B, mid=G, MSB=R).
 * - All source strides are multiples of 16 * bpp (gcFEATURE_VG_16PIXELS_ALIGNED):
 *   A8 masks via Capabilities::mask_row_align=16, registered textures via the
 *   non-cacheable staging pool in device.c.
 * - VG-Lite 4.0.87 single-rect scissor is controlled solely by
 *   vg_lite_set_scissor(); vg_lite_enable_scissor() turns on the separate 1-bpp
 *   scissor mask buffer and must not be called without vg_lite_scissor_rects().
 * - VG_LITE_FP32 paths require 4-byte aligned opcodes (uint32_t op, float x, y).
 * - Straight-alpha textures (RGBA8888, RGBA4444, INDEX_8) and translucent
 *   gradients use VG_LITE_BLEND_NORMAL_LVGL (S*Sa + D*(1-Sa)).
 * - Translucent solid paths and A8 masks use premultiplied colors with
 *   VG_LITE_BLEND_SRC_OVER.
 * - Linear gradients blit from an 8-slot non-cacheable 256x1 VG_LITE_RGBA8888
 *   ramp ring via vg_lite_blit_rect() (single HW rectangle pass, zero path
 *   tessellation overhead, zero GPU heap allocation). */
#include <math.h>
#include <stdio.h>
#include <string.h>

#include "board.h"
#include "hpm_clock_drv.h"
#include "hpm_l1c_drv.h"
#include "vg_lite.h"

#ifdef quad
#undef quad
#endif

#include "internal.h"

#ifndef POCKETJS_HPM_VGLITE_CMD_KB
#define POCKETJS_HPM_VGLITE_CMD_KB 128u
#endif

#define VGLITE_TESS_WIDTH 512u
#define VGLITE_TESS_HEIGHT 512u
#define VGLITE_GRAD_SLOTS 32u
#define VGLITE_GRAD_WIDTH 256u

ATTR_PLACE_AT_NONCACHEABLE __attribute__((aligned(64)))
static uint32_t g_grad_ramps[VGLITE_GRAD_SLOTS][VGLITE_GRAD_WIDTH];
static uint32_t g_grad_c0[VGLITE_GRAD_SLOTS];
static uint32_t g_grad_c1[VGLITE_GRAD_SLOTS];
ATTR_PLACE_AT_NONCACHEABLE __attribute__((aligned(64)))
static uint32_t g_solid_white_px[16];

typedef struct {
  uint32_t op;
  float x;
  float y;
} path_vertex_t;

typedef struct {
  path_vertex_t move;
  path_vertex_t l1;
  path_vertex_t l2;
  path_vertex_t l3;
  uint32_t close_op;
  uint32_t end_op;
} quad_path_data_t;

static bool g_ready;
static bool g_pending;
static bool g_unflushed;
static bool g_scissor_valid;
static int32_t g_scissor_x0;
static int32_t g_scissor_y0;
static int32_t g_scissor_x1;
static int32_t g_scissor_y1;
static bool g_src_alpha_scaled;
static vg_lite_buffer_t g_target;
static const uint32_t *g_clut_loaded;
static uint32_t g_grad_used;

static inline uint32_t sys_addr(const void *ptr) {
  return (uint32_t)core_local_mem_to_sys_address(HPM_CORE0, (uint32_t)(uintptr_t)ptr);
}

static inline vg_lite_color_t premul_abgr(uint32_t abgr) {
  const uint32_t a = abgr >> 24;
  if (a == 255u)
    return abgr;
  if (a == 0u)
    return 0u;
  const uint32_t r = ((abgr & 0xFFu) * a + 127u) / 255u;
  const uint32_t g = (((abgr >> 8) & 0xFFu) * a + 127u) / 255u;
  const uint32_t b = (((abgr >> 16) & 0xFFu) * a + 127u) / 255u;
  return (a << 24) | (b << 16) | (g << 8) | r;
}

static void buffer_init(vg_lite_buffer_t *buf, uint32_t width, uint32_t height,
                        vg_lite_buffer_format_t format, uint32_t stride, const void *memory) {
  memset(buf, 0, sizeof(*buf));
  buf->width = (vg_lite_int32_t)width;
  buf->height = (vg_lite_int32_t)height;
  buf->stride = (vg_lite_int32_t)stride;
  buf->tiled = VG_LITE_LINEAR;
  buf->format = format;
  buf->memory = (vg_lite_pointer)memory;
  buf->address = sys_addr(memory);
  buf->image_mode = VG_LITE_NORMAL_IMAGE_MODE;
  buf->transparency_mode = VG_LITE_IMAGE_OPAQUE;
}

static void scissor_apply(int32_t x0, int32_t y0, int32_t x1, int32_t y1) {
  if (g_scissor_valid && g_scissor_x0 == x0 && g_scissor_y0 == y0 && g_scissor_x1 == x1 &&
      g_scissor_y1 == y1)
    return;
  (void)vg_lite_set_scissor((vg_lite_int32_t)x0, (vg_lite_int32_t)y0, (vg_lite_int32_t)x1,
                            (vg_lite_int32_t)y1);
  g_scissor_x0 = x0;
  g_scissor_y0 = y0;
  g_scissor_x1 = x1;
  g_scissor_y1 = y1;
  g_scissor_valid = true;
}

static void scissor_full(void) {
  scissor_apply(0, 0, (int32_t)g_target.width, (int32_t)g_target.height);
}

static void scissor_set(const pocket_hpm_gpu_rect *clip) {
  scissor_apply((int32_t)clip->x, (int32_t)clip->y, (int32_t)(clip->x + clip->w),
                (int32_t)(clip->y + clip->h));
}

static void src_alpha_normal(void) {
  if (g_src_alpha_scaled) {
    (void)vg_lite_source_global_alpha(VG_LITE_NORMAL, 0xFFu);
    g_src_alpha_scaled = false;
  }
}

static void src_alpha_set(uint8_t alpha) {
  if (alpha == 0xFFu) {
    src_alpha_normal();
  } else {
    (void)vg_lite_source_global_alpha(VG_LITE_SCALED, alpha);
    g_src_alpha_scaled = true;
  }
}

bool hpm_vglite_open(uint32_t *chip_id_out, uint32_t *chip_rev_out) {
  if (g_ready)
    return true;
  clock_add_to_group(clock_axiv, 0);
  clock_add_to_group(clock_gpu0, 0);
  clock_add_to_group(clock_axig, 0);

  (void)vg_lite_set_command_buffer_size((vg_lite_uint32_t)POCKETJS_HPM_VGLITE_CMD_KB * 1024u);
  const vg_lite_error_t err = vg_lite_init(VGLITE_TESS_WIDTH, VGLITE_TESS_HEIGHT);
  if (err != VG_LITE_SUCCESS) {
    printf("[PocketJS] VG-Lite: vg_lite_init failed (%d)\r\n", (int)err);
    return false;
  }

  char name[64];
  vg_lite_uint32_t chip_id = 0u;
  vg_lite_uint32_t chip_rev = 0u;
  vg_lite_uint32_t chip_cid = 0u;
  memset(name, 0, sizeof(name));
  vg_lite_get_product_info(name, &chip_id, &chip_rev);
  (void)vg_lite_get_register(0x30u, &chip_cid);

  const uint32_t grad_ext = vg_lite_query_feature(gcFEATURE_BIT_VG_LINEAR_GRADIENT_EXT);
  const uint32_t lvgl_blend = vg_lite_query_feature(gcFEATURE_BIT_VG_LVGL_SUPPORT);
  const uint32_t align16 = vg_lite_query_feature(gcFEATURE_BIT_VG_16PIXELS_ALIGN);

  printf("[PocketJS] VG-Lite: %s id=0x%x rev=0x%x cid=0x%x grad_ext=%u lvgl_blend=%u align16=%u\r\n",
         name, (unsigned)chip_id, (unsigned)chip_rev, (unsigned)chip_cid, (unsigned)grad_ext,
         (unsigned)lvgl_blend, (unsigned)align16);

  if (chip_id_out != NULL)
    *chip_id_out = chip_id;
  if (chip_rev_out != NULL)
    *chip_rev_out = chip_rev;

  g_solid_white_px[0] = 0xFFFFFFFFu;
  __asm volatile("fence w, o");
  g_grad_used = 0u;
  g_clut_loaded = NULL;
  g_scissor_valid = false;
  g_src_alpha_scaled = false;
  g_pending = false;
  g_unflushed = false;
  g_ready = true;
  return true;
}

void hpm_vglite_close(void) {
  if (!g_ready)
    return;
  (void)hpm_vglite_wait();
  g_solid_white_px[0] = 0xFFFFFFFFu;
  __asm volatile("fence w, o");
  g_grad_used = 0u;
  (void)vg_lite_close();
  g_clut_loaded = NULL;
  g_scissor_valid = false;
  g_src_alpha_scaled = false;
  g_unflushed = false;
  g_ready = false;
}

bool hpm_vglite_ready(void) { return g_ready; }
bool hpm_vglite_has_pending(void) { return g_pending; }

void hpm_vglite_bind(const hpm_gpu_target *target) {
  buffer_init(&g_target, target->width, target->height, VG_LITE_BGR565,
              target->width * (uint32_t)sizeof(uint16_t), target->pixels);
  scissor_full();
}

void hpm_vglite_forget_clut(const uint32_t *clut) {
  if (g_clut_loaded == clut)
    g_clut_loaded = NULL;
}

int hpm_vglite_flush(void) {
  if (!g_ready || !g_unflushed)
    return HPM_EXEC_OK;
  const uint64_t started = pocket_hpm_now_us();
  const vg_lite_error_t err = vg_lite_flush();
  g_unflushed = false;
  hpm_gpu_profile_flush_us(pocket_hpm_now_us() - started);
  if (err != VG_LITE_SUCCESS) {
    printf("[PocketJS] VG-Lite: flush failed (%d)\r\n", (int)err);
    return HPM_EXEC_ERROR;
  }
  return HPM_EXEC_OK;
}

int hpm_vglite_wait(void) {
  if (!g_ready)
    return HPM_EXEC_OK;
  if (!g_pending && g_grad_used == 0u)
    return HPM_EXEC_OK;
  const uint64_t started = pocket_hpm_now_us();
  const vg_lite_error_t err = vg_lite_finish();
  g_pending = false;
  g_unflushed = false;
  g_solid_white_px[0] = 0xFFFFFFFFu;
  __asm volatile("fence w, o");
  g_grad_used = 0u;
  hpm_gpu_profile_wait_us(pocket_hpm_now_us() - started);
  if (err != VG_LITE_SUCCESS) {
    printf("[PocketJS] VG-Lite: finish failed (%d)\r\n", (int)err);
    return HPM_EXEC_ERROR;
  }
  return HPM_EXEC_OK;
}

int hpm_vglite_fill(const pocket_hpm_gpu_cmd *cmd) {
  if (!g_ready || !hpm_gpu_rect_in_target(&cmd->dst))
    return HPM_EXEC_REJECT;
  const uint8_t alpha = (uint8_t)(cmd->color >> 24);
  if (alpha == 0u)
    return HPM_EXEC_OK;

  const uint64_t started = pocket_hpm_now_us();
  scissor_full();
  vg_lite_error_t err;
  if (alpha == 255u) {
    vg_lite_rectangle_t rect = {
        .x = (vg_lite_int32_t)cmd->dst.x,
        .y = (vg_lite_int32_t)cmd->dst.y,
        .width = (vg_lite_int32_t)cmd->dst.w,
        .height = (vg_lite_int32_t)cmd->dst.h,
    };
    err = vg_lite_clear(&g_target, &rect, cmd->color);
  } else {
    /* Pure 2D PE blit of a 1x1 white pixel multiplied by premultiplied ABGR:
     * avoids VG path tessellation entirely on translucent solid fills. */
    vg_lite_buffer_t source;
    buffer_init(&source, 1u, 1u, VG_LITE_RGBA8888, 16u * (uint32_t)sizeof(uint32_t),
                g_solid_white_px);
    source.image_mode = VG_LITE_MULTIPLY_IMAGE_MODE;
    source.transparency_mode = VG_LITE_IMAGE_TRANSPARENT;
    vg_lite_rectangle_t rect = {.x = 0, .y = 0, .width = 1, .height = 1};
    vg_lite_matrix_t mat;
    vg_lite_identity(&mat);
    mat.m[0][0] = (vg_lite_float_t)cmd->dst.w * 2.0f;
    mat.m[0][2] = (vg_lite_float_t)cmd->dst.x * 2.0f;
    mat.m[1][1] = (vg_lite_float_t)cmd->dst.h * 2.0f;
    mat.m[1][2] = (vg_lite_float_t)cmd->dst.y * 2.0f;
    mat.m[2][2] = 2.0f;
    src_alpha_normal();
    err = vg_lite_blit_rect(&g_target, &source, &rect, &mat, VG_LITE_BLEND_SRC_OVER,
                            premul_abgr(cmd->color), VG_LITE_FILTER_POINT);
  }
  if (err != VG_LITE_SUCCESS) {
    printf("[PocketJS] VG-Lite: fill failed (%d)\r\n", (int)err);
    return HPM_EXEC_ERROR;
  }
  g_pending = true;
  g_unflushed = true;
  hpm_gpu_profile_submit_us(pocket_hpm_now_us() - started, false);
  return HPM_EXEC_OK;
}

int hpm_vglite_fill_quad(const pocket_hpm_gpu_cmd *cmd) {
  if (!g_ready || !hpm_gpu_rect_in_target(&cmd->clip))
    return HPM_EXEC_REJECT;
  const uint8_t alpha = (uint8_t)(cmd->color >> 24);
  if (alpha == 0u)
    return HPM_EXEC_OK;

  const uint64_t started = pocket_hpm_now_us();
  float min_x = (float)cmd->quad[0].x, max_x = min_x;
  float min_y = (float)cmd->quad[0].y, max_y = min_y;
  for (uint32_t i = 1; i < 4u; ++i) {
    const float px = (float)cmd->quad[i].x;
    const float py = (float)cmd->quad[i].y;
    if (px < min_x)
      min_x = px;
    if (px > max_x)
      max_x = px;
    if (py < min_y)
      min_y = py;
    if (py > max_y)
      max_y = py;
  }

  quad_path_data_t pdata;
  pdata.move = (path_vertex_t){.op = VLC_OP_MOVE, .x = (float)cmd->quad[0].x, .y = (float)cmd->quad[0].y};
  pdata.l1 = (path_vertex_t){.op = VLC_OP_LINE, .x = (float)cmd->quad[1].x, .y = (float)cmd->quad[1].y};
  pdata.l2 = (path_vertex_t){.op = VLC_OP_LINE, .x = (float)cmd->quad[2].x, .y = (float)cmd->quad[2].y};
  pdata.l3 = (path_vertex_t){.op = VLC_OP_LINE, .x = (float)cmd->quad[3].x, .y = (float)cmd->quad[3].y};
  pdata.close_op = VLC_OP_CLOSE;
  pdata.end_op = VLC_OP_END;

  vg_lite_path_t path;
  vg_lite_matrix_t mat;
  vg_lite_identity(&mat);
  (void)vg_lite_init_path(&path, VG_LITE_FP32, VG_LITE_MEDIUM, (vg_lite_uint32_t)sizeof(pdata),
                          &pdata, min_x, min_y, max_x, max_y);
  path.add_end = 1;

  const bool clip_trims = min_x < (float)cmd->clip.x || min_y < (float)cmd->clip.y ||
                          max_x > (float)(cmd->clip.x + cmd->clip.w) ||
                          max_y > (float)(cmd->clip.y + cmd->clip.h);
  if (clip_trims)
    scissor_set(&cmd->clip);
  else
    scissor_full();

  const vg_lite_blend_t blend = alpha == 255u ? VG_LITE_BLEND_NONE : VG_LITE_BLEND_SRC_OVER;
  const vg_lite_color_t color = alpha == 255u ? cmd->color : premul_abgr(cmd->color);
  const vg_lite_error_t err =
      vg_lite_draw(&g_target, &path, VG_LITE_FILL_EVEN_ODD, &mat, blend, color);
  (void)vg_lite_clear_path(&path);
  if (err != VG_LITE_SUCCESS) {
    printf("[PocketJS] VG-Lite: fill_quad failed (%d)\r\n", (int)err);
    return HPM_EXEC_ERROR;
  }
  g_pending = true;
  g_unflushed = true;
  hpm_gpu_profile_submit_us(pocket_hpm_now_us() - started, false);
  return HPM_EXEC_OK;
}

int hpm_vglite_blend_a8(const pocket_hpm_gpu_cmd *cmd) {
  if (!g_ready || !hpm_gpu_rect_in_target(&cmd->dst))
    return HPM_EXEC_REJECT;
  const uint8_t alpha = (uint8_t)(cmd->color >> 24);
  if (alpha == 0u)
    return HPM_EXEC_OK;

  size_t plane_len = 0u;
  uint8_t *plane = hpm_gpu_mask_plane(cmd->mask, &plane_len);
  if (plane == NULL || cmd->mask_stride == 0u || (cmd->mask_stride & (HPM_GPU_MASK_ALIGN - 1u)) != 0u)
    return HPM_EXEC_REJECT;
  const uint64_t end_off = (uint64_t)cmd->mask_offset + (uint64_t)cmd->mask_stride * cmd->dst.h;
  if (end_off > plane_len || (cmd->mask_offset & (HPM_GPU_MASK_ALIGN - 1u)) != 0u)
    return HPM_EXEC_REJECT;

  const uint64_t started = pocket_hpm_now_us();
  uint8_t *mask_ptr = plane + cmd->mask_offset;
  if (l1c_dc_is_enabled()) {
    const uint32_t raw_addr = (uint32_t)(uintptr_t)mask_ptr;
    const uint32_t wb_start = HPM_L1C_CACHELINE_ALIGN_DOWN(raw_addr);
    const uint32_t wb_end =
        HPM_L1C_CACHELINE_ALIGN_UP(raw_addr + cmd->mask_stride * cmd->dst.h);
    l1c_dc_writeback(wb_start, wb_end - wb_start);
  }
  vg_lite_buffer_t source;
  buffer_init(&source, cmd->dst.w, cmd->dst.h, VG_LITE_A8, cmd->mask_stride, mask_ptr);
  source.image_mode = VG_LITE_MULTIPLY_IMAGE_MODE;
  source.transparency_mode = VG_LITE_IMAGE_TRANSPARENT;

  vg_lite_rectangle_t rect = {
      .x = 0,
      .y = 0,
      .width = (vg_lite_int32_t)cmd->dst.w,
      .height = (vg_lite_int32_t)cmd->dst.h,
  };
  vg_lite_matrix_t mat;
  vg_lite_identity(&mat);
  mat.m[0][2] = (vg_lite_float_t)cmd->dst.x;
  mat.m[1][2] = (vg_lite_float_t)cmd->dst.y;

  scissor_full();
  src_alpha_normal();
  const vg_lite_error_t err = vg_lite_blit_rect(&g_target, &source, &rect, &mat,
                                                VG_LITE_BLEND_SRC_OVER, premul_abgr(cmd->color),
                                                VG_LITE_FILTER_POINT);
  if (err != VG_LITE_SUCCESS) {
    printf("[PocketJS] VG-Lite: blend_a8 failed (%d)\r\n", (int)err);
    return HPM_EXEC_ERROR;
  }
  g_pending = true;
  g_unflushed = true;
  hpm_gpu_profile_submit_us(pocket_hpm_now_us() - started, false);
  return HPM_EXEC_OK;
}

static inline uint32_t lerp_u8_512(int32_t c0, int32_t dc, int32_t num) {
  const int32_t delta = dc >= 0 ? (dc * num + 256) / 512 : -((-dc) * num + 256) / 512;
  return (uint32_t)(c0 + delta);
}

int hpm_vglite_gradient(const pocket_hpm_gpu_cmd *cmd) {
  if (!g_ready || !hpm_gpu_rect_in_target(&cmd->clip))
    return HPM_EXEC_REJECT;
  const int32_t bw = cmd->grad_bounds.x1 - cmd->grad_bounds.x0;
  const int32_t bh = cmd->grad_bounds.y1 - cmd->grad_bounds.y0;
  if (bw <= 0 || bh <= 0)
    return HPM_EXEC_OK;

  const bool horizontal = cmd->grad_dir == POCKET_HPM_GPU_GRAD_TO_RIGHT ||
                          cmd->grad_dir == POCKET_HPM_GPU_GRAD_TO_LEFT;
  const bool vertical = cmd->grad_dir == POCKET_HPM_GPU_GRAD_TO_BOTTOM ||
                        cmd->grad_dir == POCKET_HPM_GPU_GRAD_TO_TOP;
  if (!horizontal && !vertical)
    return HPM_EXEC_REJECT;

  const bool reversed = cmd->grad_dir == POCKET_HPM_GPU_GRAD_TO_LEFT ||
                        cmd->grad_dir == POCKET_HPM_GPU_GRAD_TO_TOP;
  const uint32_t c0 = reversed ? cmd->grad_to : cmd->grad_from;
  const uint32_t c1 = reversed ? cmd->grad_from : cmd->grad_to;

  const uint64_t started = pocket_hpm_now_us();
  uint32_t slot = VGLITE_GRAD_SLOTS;
  for (uint32_t i = 0; i < g_grad_used; ++i) {
    if (g_grad_c0[i] == c0 && g_grad_c1[i] == c1) {
      slot = i;
      break;
    }
  }
  uint32_t *ramp = NULL;
  if (slot < VGLITE_GRAD_SLOTS) {
    ramp = g_grad_ramps[slot];
  } else {
    if (g_grad_used >= VGLITE_GRAD_SLOTS) {
      if (hpm_vglite_wait() != HPM_EXEC_OK)
        return HPM_EXEC_ERROR;
    }
    slot = g_grad_used;
    ramp = g_grad_ramps[slot];
    g_grad_c0[slot] = c0;
    g_grad_c1[slot] = c1;

    /* Fill one non-cacheable 256x1 VG_LITE_RGBA8888 ramp with straight-alpha
     * linear interpolation matching PocketJS `lerp_color(a, b, f)`. */
    const int32_t r0 = (int32_t)(c0 & 0xFFu);
    const int32_t g0 = (int32_t)((c0 >> 8) & 0xFFu);
    const int32_t b0 = (int32_t)((c0 >> 16) & 0xFFu);
    const int32_t a0 = (int32_t)(c0 >> 24);
    const int32_t dr = (int32_t)(c1 & 0xFFu) - r0;
    const int32_t dg = (int32_t)((c1 >> 8) & 0xFFu) - g0;
    const int32_t db = (int32_t)((c1 >> 16) & 0xFFu) - b0;
    const int32_t da = (int32_t)(c1 >> 24) - a0;
    for (uint32_t i = 0; i < VGLITE_GRAD_WIDTH; ++i) {
      const int32_t num = (int32_t)(i * 2u + 1u);
      const uint32_t r = lerp_u8_512(r0, dr, num);
      const uint32_t g = lerp_u8_512(g0, dg, num);
      const uint32_t b = lerp_u8_512(b0, db, num);
      const uint32_t a = lerp_u8_512(a0, da, num);
      /* VG_LITE_RGBA8888 little-endian word layout is (A<<24)|(B<<16)|(G<<8)|R. */
      ramp[i] = (a << 24) | (b << 16) | (g << 8) | r;
    }
    __asm volatile("fence w, o");
    ++g_grad_used;
  }

  const bool opaque = ((c0 >> 24) == 255u) && ((c1 >> 24) == 255u);
  vg_lite_buffer_t source;
  buffer_init(&source, VGLITE_GRAD_WIDTH, 1u, VG_LITE_RGBA8888,
              VGLITE_GRAD_WIDTH * (uint32_t)sizeof(uint32_t), ramp);
  if (!opaque)
    source.transparency_mode = VG_LITE_IMAGE_TRANSPARENT;

  vg_lite_rectangle_t rect = {
      .x = 0,
      .y = 0,
      .width = (vg_lite_int32_t)VGLITE_GRAD_WIDTH,
      .height = 1,
  };

  vg_lite_matrix_t matrix;
  vg_lite_identity(&matrix);
  if (horizontal) {
    matrix.m[0][0] = (vg_lite_float_t)bw / (vg_lite_float_t)VGLITE_GRAD_WIDTH;
    matrix.m[0][2] = (vg_lite_float_t)cmd->grad_bounds.x0;
    matrix.m[1][1] = (vg_lite_float_t)bh;
    matrix.m[1][2] = (vg_lite_float_t)cmd->grad_bounds.y0;
  } else {
    matrix.m[0][0] = 0.0f;
    matrix.m[0][1] = (vg_lite_float_t)bw;
    matrix.m[0][2] = (vg_lite_float_t)cmd->grad_bounds.x0;
    matrix.m[1][0] = (vg_lite_float_t)bh / (vg_lite_float_t)VGLITE_GRAD_WIDTH;
    matrix.m[1][1] = 0.0f;
    matrix.m[1][2] = (vg_lite_float_t)cmd->grad_bounds.y0;
  }
  /* Scale homogeneous matrix by 2 to bypass VG_SW_BLIT_PRECISION_OPT odd-X bug. */
  for (uint32_t r = 0; r < 3u; ++r) {
    for (uint32_t c = 0; c < 3u; ++c)
      matrix.m[r][c] *= 2.0f;
  }

  const bool clip_trims = (int32_t)cmd->clip.x > cmd->grad_bounds.x0 ||
                          (int32_t)cmd->clip.y > cmd->grad_bounds.y0 ||
                          (int32_t)(cmd->clip.x + cmd->clip.w) < cmd->grad_bounds.x1 ||
                          (int32_t)(cmd->clip.y + cmd->clip.h) < cmd->grad_bounds.y1;
  if (clip_trims)
    scissor_set(&cmd->clip);
  else
    scissor_full();
  src_alpha_normal();

  const vg_lite_blend_t blend = opaque ? VG_LITE_BLEND_NONE : VG_LITE_BLEND_NORMAL_LVGL;
  const vg_lite_error_t err = vg_lite_blit_rect(&g_target, &source, &rect, &matrix, blend,
                                                0xFFFFFFFFu, VG_LITE_FILTER_POINT);
  if (err != VG_LITE_SUCCESS) {
    printf("[PocketJS] VG-Lite: gradient blit failed (%d)\r\n", (int)err);
    return HPM_EXEC_ERROR;
  }

  g_pending = true;
  g_unflushed = true;
  hpm_gpu_profile_submit_us(pocket_hpm_now_us() - started, false);
  return HPM_EXEC_OK;
}

static bool configure_source(const hpm_gpu_texture *tex, vg_lite_buffer_t *source) {
  vg_lite_buffer_format_t format;
  switch (tex->format) {
  case POCKET_TEX_FORMAT_BGR565:
  case POCKET_TEX_FORMAT_RGB565:
    /* Staged as standard RGB565 (R=15:11, G=10:5, B=4:0) = VG_LITE_BGR565. */
    format = VG_LITE_BGR565;
    break;
  case POCKET_TEX_FORMAT_ABGR4444:
    format = VG_LITE_RGBA4444;
    break;
  case POCKET_TEX_FORMAT_RGBA8:
    format = VG_LITE_RGBA8888;
    break;
  case POCKET_TEX_FORMAT_INDEXED8:
    format = VG_LITE_INDEX_8;
    if (tex->clut == NULL)
      return false;
    if (g_clut_loaded != tex->clut) {
      if (vg_lite_set_CLUT(256u, (vg_lite_uint32_t *)tex->clut) != VG_LITE_SUCCESS)
        return false;
      g_clut_loaded = tex->clut;
    }
    break;
  default:
    return false;
  }
  buffer_init(source, tex->width, tex->height, format, tex->stride_bytes, tex->pixels);
  if (tex->has_alpha)
    source->transparency_mode = VG_LITE_IMAGE_TRANSPARENT;
  return true;
}

int hpm_vglite_blit(const pocket_hpm_gpu_cmd *cmd, bool quad) {
  if (!g_ready || !hpm_gpu_rect_in_target(&cmd->clip))
    return HPM_EXEC_REJECT;
  const uint8_t alpha = (uint8_t)(cmd->color >> 24);
  if (alpha == 0u)
    return HPM_EXEC_OK;

  const bool subtexel = !quad && ((cmd->flags & POCKET_HPM_GPU_SUBTEXEL_UV) != 0u);
  const hpm_gpu_texture *tex = hpm_gpu_texture_by_id(cmd->texture);
  if (tex == NULL)
    return HPM_EXEC_REJECT;
  if (!subtexel && (cmd->src.w == 0u || cmd->src.h == 0u || cmd->src.x >= tex->width ||
                    cmd->src.y >= tex->height || cmd->src.w > tex->width - cmd->src.x ||
                    cmd->src.h > tex->height - cmd->src.y))
    return HPM_EXEC_REJECT;

  vg_lite_buffer_t source;
  if (!configure_source(tex, &source))
    return HPM_EXEC_REJECT;

  vg_lite_rectangle_t rect;
  if (subtexel) {
    rect = (vg_lite_rectangle_t){
        .x = 0,
        .y = 0,
        .width = (vg_lite_int32_t)tex->width,
        .height = (vg_lite_int32_t)tex->height,
    };
  } else {
    rect = (vg_lite_rectangle_t){
        .x = (vg_lite_int32_t)cmd->src.x,
        .y = (vg_lite_int32_t)cmd->src.y,
        .width = (vg_lite_int32_t)cmd->src.w,
        .height = (vg_lite_int32_t)cmd->src.h,
    };
  }

  /* vg_lite_blit_rect programs (rect.x, rect.y) into HW source-origin register
   * 0x0A2D, so `matrix` maps rect-local coordinates [0..rect.width, 0..rect.height]
   * to target coordinates. */
  vg_lite_matrix_t matrix;
  vg_lite_identity(&matrix);
  bool need_scissor = true;
  if (quad) {
    vg_lite_float_point4_t from = {
        {0.0f, 0.0f},
        {0.0f, (vg_lite_float_t)rect.height},
        {(vg_lite_float_t)rect.width, (vg_lite_float_t)rect.height},
        {(vg_lite_float_t)rect.width, 0.0f},
    };
    vg_lite_float_point4_t to;
    int32_t min_x = cmd->quad[0].x, max_x = min_x;
    int32_t min_y = cmd->quad[0].y, max_y = min_y;
    for (uint32_t i = 0; i < 4u; ++i) {
      const int32_t qx = cmd->quad[i].x;
      const int32_t qy = cmd->quad[i].y;
      to[i].x = (vg_lite_float_t)qx;
      to[i].y = (vg_lite_float_t)qy;
      if (qx < min_x)
        min_x = qx;
      if (qx > max_x)
        max_x = qx;
      if (qy < min_y)
        min_y = qy;
      if (qy > max_y)
        max_y = qy;
    }
    if (vg_lite_get_transform_matrix(from, to, &matrix) != VG_LITE_SUCCESS)
      return HPM_EXEC_REJECT;
    need_scissor = min_x < (int32_t)cmd->clip.x || min_y < (int32_t)cmd->clip.y ||
                   max_x > (int32_t)(cmd->clip.x + cmd->clip.w) ||
                   max_y > (int32_t)(cmd->clip.y + cmd->clip.h);
  } else if (subtexel) {
    const float su0 = cmd->src_uv[0];
    const float sv0 = cmd->src_uv[1];
    const float su1 = cmd->src_uv[2];
    const float sv1 = cmd->src_uv[3];
    const float max_u = (float)tex->width + 1e-3f;
    const float max_v = (float)tex->height + 1e-3f;
    if (cmd->clip.w == 0u || cmd->clip.h == 0u || !isfinite(su0) || !isfinite(sv0) ||
        !isfinite(su1) || !isfinite(sv1) || su0 < -1e-3f || sv0 < -1e-3f || su1 < -1e-3f ||
        sv1 < -1e-3f || su0 > max_u || sv0 > max_v || su1 > max_u || sv1 > max_v ||
        fabsf(su1 - su0) <= 1e-4f || fabsf(sv1 - sv0) <= 1e-4f)
      return HPM_EXEC_REJECT;
    const vg_lite_float_t sx = (vg_lite_float_t)cmd->clip.w / (su1 - su0);
    const vg_lite_float_t sy = (vg_lite_float_t)cmd->clip.h / (sv1 - sv0);
    matrix.m[0][0] = sx;
    matrix.m[0][2] = (vg_lite_float_t)cmd->clip.x - sx * su0;
    matrix.m[1][1] = sy;
    matrix.m[1][2] = (vg_lite_float_t)cmd->clip.y - sy * sv0;
    matrix.scaleX = fabsf(sx);
    matrix.scaleY = fabsf(sy);
    need_scissor = true;
  } else {
    if (cmd->dst.w == 0u || cmd->dst.h == 0u)
      return HPM_EXEC_REJECT;
    const bool mirror_x = (cmd->flags & POCKET_HPM_GPU_MIRROR_X) != 0u;
    const bool mirror_y = (cmd->flags & POCKET_HPM_GPU_MIRROR_Y) != 0u;
    const vg_lite_float_t scale_x = (vg_lite_float_t)cmd->dst.w / (vg_lite_float_t)rect.width;
    const vg_lite_float_t scale_y = (vg_lite_float_t)cmd->dst.h / (vg_lite_float_t)rect.height;
    matrix.m[0][0] = mirror_x ? -scale_x : scale_x;
    matrix.m[0][2] = mirror_x ? (vg_lite_float_t)(cmd->dst.x + cmd->dst.w)
                              : (vg_lite_float_t)cmd->dst.x;
    matrix.m[1][1] = mirror_y ? -scale_y : scale_y;
    matrix.m[1][2] = mirror_y ? (vg_lite_float_t)(cmd->dst.y + cmd->dst.h)
                              : (vg_lite_float_t)cmd->dst.y;
    matrix.scaleX = scale_x;
    matrix.scaleY = scale_y;

    /* Avoid redundant scissor changes (which force vg_lite_flush inside
     * set_render_target) when clip covers the entire destination rect. */
    need_scissor = cmd->clip.x > cmd->dst.x || cmd->clip.y > cmd->dst.y ||
                   cmd->clip.x + cmd->clip.w < cmd->dst.x + cmd->dst.w ||
                   cmd->clip.y + cmd->clip.h < cmd->dst.y + cmd->dst.h;
  }

  const bool tinted = (cmd->color & 0x00FFFFFFu) != 0x00FFFFFFu;
  vg_lite_color_t color = 0xFFFFFFFFu;
  if (tinted) {
    source.image_mode = VG_LITE_MULTIPLY_IMAGE_MODE;
    color = (cmd->color & 0x00FFFFFFu) | 0xFF000000u;
  }

  /* PocketJS textures carry straight (non-premultiplied) alpha. GC555
   * VG_LITE_BLEND_NORMAL_LVGL computes S*Sa + D*(1-Sa) directly without
   * double-darkening translucent texels. */
  const bool blend_needed = tex->has_alpha || alpha != 0xFFu;
  const vg_lite_blend_t blend = blend_needed ? VG_LITE_BLEND_NORMAL_LVGL : VG_LITE_BLEND_NONE;
  const vg_lite_filter_t filter =
      (cmd->flags & POCKET_HPM_GPU_LINEAR) != 0u ? VG_LITE_FILTER_BI_LINEAR : VG_LITE_FILTER_POINT;

  /* VG-Lite 4.0.87 VG_SW_BLIT_PRECISION_OPT triggers on POINT + non-1:1 affine
   * matrices (m[2][2]==1.0), shifting odd-X RGB565 blits by +1px and forcing
   * two vg_lite_flush() stalls per call. Scaling the homogeneous matrix by 2
   * preserves exact projective coordinates while bypassing that buggy path. */
  if (filter == VG_LITE_FILTER_POINT && matrix.m[2][0] == 0.0f && matrix.m[2][1] == 0.0f &&
      matrix.m[2][2] == 1.0f &&
      (subtexel || matrix.m[0][0] != 1.0f || matrix.m[1][1] != 1.0f || matrix.m[0][1] != 0.0f ||
       matrix.m[1][0] != 0.0f)) {
    for (uint32_t r = 0; r < 3u; ++r) {
      for (uint32_t c = 0; c < 3u; ++c)
        matrix.m[r][c] *= 2.0f;
    }
  }

  const uint64_t started = pocket_hpm_now_us();
  if (need_scissor)
    scissor_set(&cmd->clip);
  else
    scissor_full();
  src_alpha_set(alpha);

  const vg_lite_error_t err =
      vg_lite_blit_rect(&g_target, &source, &rect, &matrix, blend, color, filter);
  if (err != VG_LITE_SUCCESS) {
    printf("[PocketJS] VG-Lite: blit failed (%d)\r\n", (int)err);
    return HPM_EXEC_ERROR;
  }
  g_pending = true;
  g_unflushed = true;
  hpm_gpu_profile_submit_us(pocket_hpm_now_us() - started, false);
  return HPM_EXEC_OK;
}
