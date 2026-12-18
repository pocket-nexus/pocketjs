/* HPM6880 HPM_PDMA backend: interrupt-driven 2D RGB565 fills and strided copies
 * (CPU fallback TileOut / TileIn and 1:1 opaque un-tinted RGB565 blits).
 *
 * Framebuffers and staged textures live in SDRAM_NONCACHEABLE, while CPU
 * fallback tiles live in L1-cached SDRAM with targeted l1c_dc_invalidate /
 * l1c_dc_writeback maintenance around PDMA transfers. Tiny rectangles
 * (<= 8x8, rejected by PDMA block rules) execute directly with a tight CPU loop. */
#include <stdio.h>
#include <string.h>

#include "FreeRTOS.h"
#include "semphr.h"
#include "task.h"

#include "board.h"
#include "hpm_clock_drv.h"
#include "hpm_l1c_drv.h"
#include "hpm_pdma_drv.h"
#include "internal.h"

#define PDMA_BASE BOARD_PDMA_BASE
#define PDMA_IRQ IRQn_PDMA_D0
#define PDMA_TIMEOUT_MS 500u

#define PDMA_ERR_MASK                                                                              \
  (PDMA_STAT_AXI_0_WRITE_ERR_MASK | PDMA_STAT_AXI_1_READ_ERR_MASK | PDMA_STAT_AXI_0_READ_ERR_MASK)

static SemaphoreHandle_t g_pdma_done;
static bool g_pdma_ready;
static volatile bool g_pdma_busy;
static volatile uint32_t g_pdma_err_stat;
static uint32_t g_tile_inval_addr;
static uint32_t g_tile_inval_len;

SDK_DECLARE_EXT_ISR_M(PDMA_IRQ, pocket_hpm_pdma_isr)
void pocket_hpm_pdma_isr(void) {
  const uint32_t stat = PDMA_BASE->STAT;
  PDMA_BASE->STAT = stat;
  if ((stat & (PDMA_STAT_PDMA_DONE_MASK | PDMA_ERR_MASK)) != 0u) {
    if ((stat & PDMA_ERR_MASK) != 0u)
      g_pdma_err_stat = stat;
    PDMA_BASE->CTRL &= ~PDMA_CTRL_PDMA_EN_MASK;
    g_pdma_busy = false;
    if (g_pdma_done != NULL) {
      BaseType_t woken = pdFALSE;
      xSemaphoreGiveFromISR(g_pdma_done, &woken);
      portYIELD_FROM_ISR(woken);
    }
  }
}

static inline uint16_t pack_rgb565(uint32_t abgr) {
  const uint16_t r = (uint16_t)(abgr & 0xFFu);
  const uint16_t g = (uint16_t)((abgr >> 8) & 0xFFu);
  const uint16_t b = (uint16_t)((abgr >> 16) & 0xFFu);
  return (uint16_t)(((r & 0xF8u) << 8) | ((g & 0xFCu) << 3) | (b >> 3));
}

static inline uint32_t sys_addr(const void *ptr) {
  return (uint32_t)core_local_mem_to_sys_address(HPM_CORE0, (uint32_t)(uintptr_t)ptr);
}

static inline bool use_irq_wait(void) {
  return g_pdma_done != NULL && xTaskGetSchedulerState() == taskSCHEDULER_RUNNING;
}

bool hpm_pdma_open(void) {
  if (g_pdma_ready)
    return true;
  clock_add_to_group(clock_pdma, 0);
  pdma_stop(PDMA_BASE);
  if (g_pdma_done == NULL)
    g_pdma_done = xSemaphoreCreateBinary();
  g_pdma_busy = false;
  g_pdma_err_stat = 0u;
  intc_m_enable_irq_with_priority(PDMA_IRQ, 2);
  g_pdma_ready = true;
  return true;
}

void hpm_pdma_close(void) {
  if (!g_pdma_ready)
    return;
  (void)hpm_pdma_wait();
  intc_m_disable_irq(PDMA_IRQ);
  pdma_stop(PDMA_BASE);
  if (g_pdma_done != NULL) {
    vSemaphoreDelete(g_pdma_done);
    g_pdma_done = NULL;
  }
  g_pdma_ready = false;
}

bool hpm_pdma_ready(void) { return g_pdma_ready; }

int hpm_pdma_wait(void) {
  if (!g_pdma_ready || !g_pdma_busy)
    return HPM_EXEC_OK;
  const uint64_t started = pocket_hpm_now_us();
  bool ok = true;
  if (use_irq_wait()) {
    if (xSemaphoreTake(g_pdma_done, pdMS_TO_TICKS(PDMA_TIMEOUT_MS)) != pdTRUE)
      ok = false;
  } else {
    const uint64_t deadline = started + (uint64_t)PDMA_TIMEOUT_MS * 1000ULL;
    while (g_pdma_busy) {
      uint32_t st = 0u;
      const hpm_stat_t s = pdma_check_status(PDMA_BASE, &st);
      if (s == status_pdma_done) {
        g_pdma_busy = false;
        break;
      }
      if (s == status_pdma_error) {
        g_pdma_err_stat = st;
        g_pdma_busy = false;
        break;
      }
      if (pocket_hpm_now_us() >= deadline) {
        ok = false;
        break;
      }
    }
  }
  pdma_stop(PDMA_BASE);
  g_pdma_busy = false;
  if (g_tile_inval_len != 0u) {
    if (l1c_dc_is_enabled())
      l1c_dc_invalidate(g_tile_inval_addr, g_tile_inval_len);
    g_tile_inval_addr = 0u;
    g_tile_inval_len = 0u;
  }
  hpm_gpu_profile_wait_us(pocket_hpm_now_us() - started);
  if (!ok || g_pdma_err_stat != 0u) {
    printf("[PocketJS] PDMA wait failed (timeout=%d stat=0x%08x)\r\n", !ok ? 1 : 0,
           (unsigned)g_pdma_err_stat);
    g_pdma_err_stat = 0u;
    return HPM_EXEC_ERROR;
  }
  return HPM_EXEC_OK;
}

static int pdma_launch(void) {
  g_pdma_err_stat = 0u;
  g_pdma_busy = true;
  if (use_irq_wait()) {
    (void)xSemaphoreTake(g_pdma_done, 0);
    pdma_enable_irq(PDMA_BASE, PDMA_CTRL_PDMA_DONE_IRQ_EN_MASK | PDMA_CTRL_AXIERR_IRQ_EN_MASK,
                    true);
  }
  __asm volatile("fence w, o");
  pdma_start(PDMA_BASE);
  return HPM_EXEC_OK;
}

/* Direct non-cacheable 2D RGB565 fill for tiny rects (<= 8x8). */
static void cpu_fill_rgb565(uint16_t *dst, uint32_t dst_stride_px, uint32_t w, uint32_t h,
                            uint16_t pixel) {
  for (uint32_t y = 0; y < h; ++y) {
    uint16_t *row = dst + (size_t)y * dst_stride_px;
    for (uint32_t x = 0; x < w; ++x)
      row[x] = pixel;
  }
}

/* Direct non-cacheable 2D RGB565 copy for tiny rects or pitch edge cases. */
static void cpu_copy_rgb565(uint16_t *dst, uint32_t dst_stride_px, const uint16_t *src,
                            uint32_t src_stride_px, uint32_t w, uint32_t h) {
  const size_t row_bytes = (size_t)w * sizeof(uint16_t);
  for (uint32_t y = 0; y < h; ++y) {
    memcpy(dst + (size_t)y * dst_stride_px, src + (size_t)y * src_stride_px, row_bytes);
  }
}

int hpm_pdma_fill(const pocket_hpm_gpu_cmd *cmd) {
  const hpm_gpu_target *target = hpm_gpu_bound_target();
  if (!g_pdma_ready || target == NULL || target->pixels == NULL ||
      !hpm_gpu_rect_in_target(&cmd->dst))
    return HPM_EXEC_REJECT;
  if (hpm_pdma_wait() != HPM_EXEC_OK)
    return HPM_EXEC_ERROR;

  const uint64_t started = pocket_hpm_now_us();
  const pocket_hpm_gpu_rect r = cmd->dst;
  uint16_t *dst_ptr = target->pixels + (size_t)r.y * target->width + r.x;

  if (!(r.w > 8u || r.h > 8u)) {
    cpu_fill_rgb565(dst_ptr, target->width, r.w, r.h, pack_rgb565(cmd->color));
    hpm_gpu_profile_submit_us(pocket_hpm_now_us() - started, true);
    return HPM_EXEC_OK;
  }

  /* PDMA background register takes 0xAARRGGBB (R in [23:16], G in [15:8], B in [7:0]). */
  const uint32_t red = cmd->color & 0xFFu;
  const uint32_t green = (cmd->color >> 8) & 0xFFu;
  const uint32_t blue = (cmd->color >> 16) & 0xFFu;
  const uint32_t argb = 0xFF000000u | (red << 16) | (green << 8) | blue;

  pdma_config_t config;
  pdma_plane_config_t plane_src;
  pdma_plane_config_t plane_dst;
  display_yuv2rgb_coef_t yuv2rgb_coef;
  pdma_output_config_t output;

  pdma_get_default_config(PDMA_BASE, &config, display_pixel_format_rgb565);
  pdma_get_default_plane_config(PDMA_BASE, &plane_src, display_pixel_format_rgb565);
  pdma_get_default_plane_config(PDMA_BASE, &plane_dst, display_pixel_format_rgb565);
  pdma_get_default_yuv2rgb_coef_config(PDMA_BASE, &yuv2rgb_coef, display_pixel_format_rgb565);
  pdma_get_default_output_config(PDMA_BASE, &output, display_pixel_format_rgb565);

  config.enable_plane = pdma_plane_both;
  config.block_size = r.w <= 16u ? pdma_blocksize_8x8 : pdma_blocksize_16x16;
  pdma_init(PDMA_BASE, &config);

  const uint32_t dst_addr = sys_addr(dst_ptr);
  plane_src.buffer = dst_addr;
  plane_src.width = 1u;
  plane_src.height = 1u;
  plane_src.background = 0u;

  plane_dst.buffer = dst_addr;
  plane_dst.width = 1u;
  plane_dst.height = 1u;
  plane_dst.background = argb;
  pdma_config_planes(PDMA_BASE, &plane_src, &plane_dst, &yuv2rgb_coef);

  output.buffer = dst_addr;
  output.plane[pdma_plane_dst].x = 0u;
  output.plane[pdma_plane_dst].y = 0u;
  output.plane[pdma_plane_dst].width = (uint16_t)r.w;
  output.plane[pdma_plane_dst].height = (uint16_t)r.h;
  output.pitch = (uint16_t)(target->width * sizeof(uint16_t));
  output.alphablend.mode = display_alphablend_mode_clear;
  output.width = (uint16_t)r.w;
  output.height = (uint16_t)r.h;
  pdma_config_output(PDMA_BASE, &output);

  (void)pdma_launch();
  hpm_gpu_profile_submit_us(pocket_hpm_now_us() - started, true);
  return HPM_EXEC_OK;
}

static int pdma_copy_rgb565(uint16_t *dst_ptr, uint32_t dst_stride_px, const uint16_t *src_ptr,
                            uint32_t src_stride_px, uint32_t w, uint32_t h) {
  if (hpm_pdma_wait() != HPM_EXEC_OK)
    return HPM_EXEC_ERROR;

  const uint64_t started = pocket_hpm_now_us();
  const uint32_t src_pitch = src_stride_px * (uint32_t)sizeof(uint16_t);
  const uint32_t dst_pitch = dst_stride_px * (uint32_t)sizeof(uint16_t);
  if (!(w > 8u || h > 8u) || src_pitch > UINT16_MAX || dst_pitch > UINT16_MAX) {
    cpu_copy_rgb565(dst_ptr, dst_stride_px, src_ptr, src_stride_px, w, h);
    hpm_gpu_profile_submit_us(pocket_hpm_now_us() - started, true);
    return HPM_EXEC_OK;
  }

  pdma_config_t config;
  pdma_plane_config_t plane_src;
  display_yuv2rgb_coef_t yuv2rgb_coef;
  pdma_output_config_t output;

  pdma_get_default_config(PDMA_BASE, &config, display_pixel_format_rgb565);
  pdma_get_default_plane_config(PDMA_BASE, &plane_src, display_pixel_format_rgb565);
  pdma_get_default_yuv2rgb_coef_config(PDMA_BASE, &yuv2rgb_coef, display_pixel_format_rgb565);
  pdma_get_default_output_config(PDMA_BASE, &output, display_pixel_format_rgb565);

  config.enable_plane = pdma_plane_src;
  config.block_size = w <= 16u ? pdma_blocksize_8x8 : pdma_blocksize_16x16;
  pdma_init(PDMA_BASE, &config);

  plane_src.buffer = sys_addr(src_ptr);
  plane_src.width = (uint16_t)w;
  plane_src.height = (uint16_t)h;
  plane_src.pitch = (uint16_t)src_pitch;
  plane_src.background = 0u;
  pdma_config_planes(PDMA_BASE, &plane_src, NULL, &yuv2rgb_coef);

  output.buffer = sys_addr(dst_ptr);
  output.plane[pdma_plane_src].x = 0u;
  output.plane[pdma_plane_src].y = 0u;
  output.plane[pdma_plane_src].width = (uint16_t)w;
  output.plane[pdma_plane_src].height = (uint16_t)h;
  output.pitch = (uint16_t)dst_pitch;
  output.alphablend.src_alpha = 0xFFu;
  output.alphablend.src_alpha_op = display_alpha_op_override;
  output.alphablend.mode = display_alphablend_mode_src;
  output.width = (uint16_t)w;
  output.height = (uint16_t)h;
  pdma_config_output(PDMA_BASE, &output);

  (void)pdma_launch();
  hpm_gpu_profile_submit_us(pocket_hpm_now_us() - started, true);
  return HPM_EXEC_OK;
}

int hpm_pdma_blit_rgb565(const pocket_hpm_gpu_cmd *cmd) {
  const hpm_gpu_target *target = hpm_gpu_bound_target();
  const hpm_gpu_texture *tex = hpm_gpu_texture_by_id(cmd->texture);
  if (!g_pdma_ready || target == NULL || target->pixels == NULL || tex == NULL ||
      (tex->format != POCKET_TEX_FORMAT_BGR565 && tex->format != POCKET_TEX_FORMAT_RGB565) ||
      cmd->color != 0xFFFFFFFFu ||
      (cmd->flags & (POCKET_HPM_GPU_MIRROR_X | POCKET_HPM_GPU_MIRROR_Y)) != 0u ||
      cmd->src.w != cmd->dst.w || cmd->src.h != cmd->dst.h ||
      !hpm_gpu_rect_in_target(&cmd->clip))
    return HPM_EXEC_REJECT;
  if (cmd->clip.x < cmd->dst.x || cmd->clip.y < cmd->dst.y ||
      cmd->clip.x + cmd->clip.w > cmd->dst.x + cmd->dst.w ||
      cmd->clip.y + cmd->clip.h > cmd->dst.y + cmd->dst.h)
    return HPM_EXEC_REJECT;

  const uint32_t sx = cmd->src.x + (cmd->clip.x - cmd->dst.x);
  const uint32_t sy = cmd->src.y + (cmd->clip.y - cmd->dst.y);
  if (sx >= tex->width || sy >= tex->height || cmd->clip.w > tex->width - sx ||
      cmd->clip.h > tex->height - sy)
    return HPM_EXEC_REJECT;

  const uint32_t src_stride_px = tex->stride_bytes / (uint32_t)sizeof(uint16_t);
  const uint16_t *src_ptr =
      (const uint16_t *)(tex->pixels + (size_t)sy * tex->stride_bytes) + sx;
  uint16_t *dst_ptr = target->pixels + (size_t)cmd->clip.y * target->width + cmd->clip.x;
  return pdma_copy_rgb565(dst_ptr, target->width, src_ptr, src_stride_px, cmd->clip.w, cmd->clip.h);
}

int hpm_pdma_tile_out(const pocket_hpm_gpu_cmd *cmd) {
  const hpm_gpu_target *target = hpm_gpu_bound_target();
  size_t tile_pixels = 0u;
  uint16_t *tile = hpm_gpu_tile_plane(cmd->tile, &tile_pixels);
  if (!g_pdma_ready || target == NULL || target->pixels == NULL || tile == NULL ||
      !hpm_gpu_rect_in_target(&cmd->clip))
    return HPM_EXEC_REJECT;
  const uint64_t needed = (uint64_t)cmd->clip.w * cmd->clip.h;
  if (needed == 0u || needed > tile_pixels)
    return HPM_EXEC_REJECT;

  const uint16_t *src_ptr = target->pixels + (size_t)cmd->clip.y * target->width + cmd->clip.x;
  const bool dma_used = (cmd->clip.w > 8u || cmd->clip.h > 8u);
  if (dma_used && l1c_dc_is_enabled()) {
    const uint32_t raw_addr = (uint32_t)(uintptr_t)tile;
    const uint32_t start = HPM_L1C_CACHELINE_ALIGN_DOWN(raw_addr);
    const uint32_t end = HPM_L1C_CACHELINE_ALIGN_UP(raw_addr + (uint32_t)(needed * sizeof(uint16_t)));
    l1c_dc_invalidate(start, end - start);
    const int rc = pdma_copy_rgb565(tile, cmd->clip.w, src_ptr, target->width, cmd->clip.w,
                                    cmd->clip.h);
    if (rc == HPM_EXEC_OK) {
      g_tile_inval_addr = start;
      g_tile_inval_len = end - start;
    }
    return rc;
  }
  return pdma_copy_rgb565(tile, cmd->clip.w, src_ptr, target->width, cmd->clip.w, cmd->clip.h);
}

int hpm_pdma_tile_in(const pocket_hpm_gpu_cmd *cmd) {
  const hpm_gpu_target *target = hpm_gpu_bound_target();
  size_t tile_pixels = 0u;
  const uint16_t *tile = hpm_gpu_tile_plane(cmd->tile, &tile_pixels);
  if (!g_pdma_ready || target == NULL || target->pixels == NULL || tile == NULL ||
      !hpm_gpu_rect_in_target(&cmd->dst))
    return HPM_EXEC_REJECT;
  const uint64_t needed = (uint64_t)cmd->dst.w * cmd->dst.h;
  if (needed == 0u || needed > tile_pixels)
    return HPM_EXEC_REJECT;

  if ((cmd->dst.w > 8u || cmd->dst.h > 8u) && l1c_dc_is_enabled()) {
    const uint32_t raw_addr = (uint32_t)(uintptr_t)tile;
    const uint32_t start = HPM_L1C_CACHELINE_ALIGN_DOWN(raw_addr);
    const uint32_t end = HPM_L1C_CACHELINE_ALIGN_UP(raw_addr + (uint32_t)(needed * sizeof(uint16_t)));
    l1c_dc_writeback(start, end - start);
  }
  uint16_t *dst_ptr = target->pixels + (size_t)cmd->dst.y * target->width + cmd->dst.x;
  return pdma_copy_rgb565(dst_ptr, target->width, tile, cmd->dst.w, cmd->dst.w, cmd->dst.h);
}
