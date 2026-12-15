/* HPM6800 EVK Rev E native Parallel RGB LCDC display driver for PocketJS.
 *
 * Configures the on-chip LCDC0 + pixelmux RGB path directly (requiring zero
 * hpm_sdk modifications) with a built-in BOE TV070WS5-B00-4000 (1024x600)
 * timing preset. Framebuffers live in SDRAM_NONCACHEABLE and flip atomically
 * on LCDC Layer 0 VSYNC shadow-load interrupts. */
#include <stdio.h>
#include <string.h>

#include "FreeRTOS.h"
#include "semphr.h"
#include "task.h"

#include "board.h"
#include "hpm_clock_drv.h"
#include "hpm_gpio_drv.h"
#include "hpm_lcdc_drv.h"
#include "hpm_pixelmux_drv.h"
#include "pocket/hpm.h"

static uint32_t lcdc_clock_init(clock_name_t clock_name, uint32_t pixel_clk_khz) {
  clock_add_to_group(clock_name, 0);
  const uint32_t freq_khz = clock_get_frequency(clk_pll4clk0) / 1000u;
  uint32_t div = pixel_clk_khz > 0u ? (freq_khz + pixel_clk_khz / 2u) / pixel_clk_khz : 1u;
  if (div == 0u)
    div = 1u;
  clock_set_source_divider(clock_name, clk_src_pll4_clk0, div);
  return clock_get_frequency(clock_name) / 1000u;
}

#define LCD BOARD_LCD_BASE
#define LCD_IRQ BOARD_LCD_IRQ
#define MAX_FRAMEBUFFERS 4u
#define NONE UINT32_MAX

struct pocket_hpm_display {
  uint16_t *framebuffers[MAX_FRAMEBUFFERS];
  uint32_t count;
  uint32_t width;
  uint32_t height;
  uint32_t timeout_ms;
  pocket_hpm_panel_timing panel;
  SemaphoreHandle_t vsync_sem;
  volatile bool vsync_pending;
  uint64_t generations[MAX_FRAMEBUFFERS];
  uint64_t presented[MAX_FRAMEBUFFERS];
  uint64_t order;
  uint64_t next_token;
  uint64_t presenting_token;
  uint32_t scanned;
  uint32_t presenting;
  uint32_t active;
  pocket_rect region;
};

static pocket_hpm_display *g_display;

static inline uint32_t sys_addr(const void *ptr) {
  return (uint32_t)core_local_mem_to_sys_address(HPM_CORE0, (uint32_t)(uintptr_t)ptr);
}

static void delay_ms(uint32_t ms) {
  if (xTaskGetSchedulerState() == taskSCHEDULER_RUNNING)
    vTaskDelay(pdMS_TO_TICKS(ms));
  else
    board_delay_ms(ms);
}

SDK_DECLARE_EXT_ISR_M(LCD_IRQ, pocket_hpm_lcd_isr)
void pocket_hpm_lcd_isr(void) {
  const uint32_t st = lcdc_get_status(LCD);
  const uint32_t dma_st = lcdc_get_dma_status(LCD);
  if (dma_st != 0u)
    lcdc_clear_dma_status(LCD, dma_st);
  const uint32_t shadow = LCD->SHADOW_DONE_ST;
  if (shadow != 0u)
    LCD->SHADOW_DONE_ST = shadow;
  const uint32_t clear_st = st & ~LCDC_ST_SHADOW_DONE_MASK;
  if (clear_st != 0u)
    lcdc_clear_status(LCD, clear_st);

  pocket_hpm_display *d = g_display;
  if (d != NULL && d->vsync_pending &&
      ((shadow & LCDC_SHADOW_DONE_ST_VAL_SET(1u)) != 0u ||
       lcdc_layer_control_shadow_loaded(LCD, 0u))) {
    d->vsync_pending = false;
    if (d->vsync_sem != NULL) {
      BaseType_t woken = pdFALSE;
      xSemaphoreGiveFromISR(d->vsync_sem, &woken);
      portYIELD_FROM_ISR(woken);
    }
  }
}

pocket_hpm_panel_timing pocket_hpm_panel_boe_tv070ws5(void) {
  return (pocket_hpm_panel_timing){
      .width = 1024u,
      .height = 600u,
      .pixel_clock_khz = 51200u, /* PLL4 594 MHz / 12 -> 49.5 MHz (~58 Hz) */
      .hsync_pulse_width = 20u,
      .hsync_back_porch = 140u,
      .hsync_front_porch = 160u,
      .vsync_pulse_width = 3u,
      .vsync_back_porch = 20u,
      .vsync_front_porch = 12u,
      .invert_pixel_clock = false,
      .invert_hsync = true,
      .invert_vsync = true,
      .invert_href = false,
      .invert_pixel_data = false,
  };
}

static bool settle(pocket_hpm_display *d, uint32_t timeout_ms) {
  if (d->presenting == NONE)
    return true;
  if (d->vsync_pending) {
    if (xTaskGetSchedulerState() == taskSCHEDULER_RUNNING && d->vsync_sem != NULL) {
      const TickType_t ticks = timeout_ms == 0u ? 0u : pdMS_TO_TICKS(timeout_ms);
      if (xSemaphoreTake(d->vsync_sem, ticks) != pdTRUE)
        return false;
    } else {
      const uint64_t deadline = pocket_hpm_now_us() + (uint64_t)timeout_ms * 1000ULL;
      while (d->vsync_pending) {
        if (pocket_hpm_now_us() >= deadline)
          return false;
      }
    }
  }
  d->scanned = d->presenting;
  d->presenting = NONE;
  return true;
}

static uint32_t choose_buffer(const pocket_hpm_display *d) {
  uint32_t best = NONE;
  for (uint32_t i = 0; i < d->count; ++i) {
    if (i == d->scanned || i == d->presenting)
      continue;
    if (best == NONE || d->presented[i] > d->presented[best])
      best = i;
  }
  return best;
}

static int32_t select_buffer(pocket_hpm_display *d) {
  if (d->active != NONE)
    return POCKET_STATUS_OK;
  (void)settle(d, 0u);
  uint32_t index = choose_buffer(d);
  if (index == NONE && settle(d, d->timeout_ms))
    index = choose_buffer(d);
  if (index == NONE)
    return POCKET_STATUS_FAILED;
  d->active = index;
  return POCKET_STATUS_OK;
}

static bool hardware_open(pocket_hpm_display *d, bool backlight_on) {
  init_lcd_rgb_ctl_pins();
  init_lcd_rgb_pins();

  /* LCD power enable (GPIOY[5] = 1), backlight (GPIOA[9]), reset (GPIOA[14]). */
  gpio_set_pin_output(HPM_GPIO0, GPIO_DO_GPIOY, 5u);
  gpio_write_pin(HPM_GPIO0, GPIO_DO_GPIOY, 5u, 1u);

  gpio_set_pin_output(HPM_GPIO0, GPIO_DO_GPIOA, 9u);
  gpio_write_pin(HPM_GPIO0, GPIO_DO_GPIOA, 9u, 0u);

  gpio_set_pin_output(HPM_GPIO0, GPIO_DO_GPIOA, 14u);
  gpio_write_pin(HPM_GPIO0, GPIO_DO_GPIOA, 14u, 0u);
  delay_ms(10u);
  gpio_write_pin(HPM_GPIO0, GPIO_DO_GPIOA, 14u, 1u);
  delay_ms(10u);

  pixelmux_rgb_data_source_enable(pixelmux_rgb_sel_lcdc0);
  const uint32_t actual_khz = lcdc_clock_init(clock_lcd0, d->panel.pixel_clock_khz);

  /* Clear initial scanout framebuffer to black before turning LCDC on. */
  memset(d->framebuffers[0], 0, (size_t)d->width * d->height * sizeof(uint16_t));
  __asm volatile("fence w, o");

  intc_m_disable_irq(LCD_IRQ);
  if ((LCD->CTRL & LCDC_CTRL_DISP_ON_MASK) != 0u && LCD->DISP_WN_SIZE == 0u) {
    lcdc_software_reset(LCD);
    LCD->CTRL &= ~LCDC_CTRL_DISP_ON_MASK;
  } else {
    lcdc_turn_off_display(LCD);
  }

  lcdc_config_t cfg;
  lcdc_get_default_config(LCD, &cfg);
  cfg.resolution_x = (uint16_t)d->panel.width;
  cfg.resolution_y = (uint16_t)d->panel.height;
  cfg.hsync.pulse_width = d->panel.hsync_pulse_width;
  cfg.hsync.back_porch_pulse = d->panel.hsync_back_porch;
  cfg.hsync.front_porch_pulse = d->panel.hsync_front_porch;
  cfg.vsync.pulse_width = d->panel.vsync_pulse_width;
  cfg.vsync.back_porch_pulse = d->panel.vsync_back_porch;
  cfg.vsync.front_porch_pulse = d->panel.vsync_front_porch;
  cfg.control.invert_pixel_clock = d->panel.invert_pixel_clock;
  cfg.control.invert_hsync = d->panel.invert_hsync;
  cfg.control.invert_vsync = d->panel.invert_vsync;
  cfg.control.invert_href = d->panel.invert_href;
  cfg.control.invert_pixel_data = d->panel.invert_pixel_data;
  cfg.background.u = 0xFF000000u;
  lcdc_init(LCD, &cfg);

  lcdc_layer_config_t layer;
  lcdc_get_default_layer_config(LCD, &layer, display_pixel_format_rgb565, 0u);
  layer.position_x = 0u;
  layer.position_y = 0u;
  layer.width = (uint16_t)d->width;
  layer.height = (uint16_t)d->height;
  layer.buffer = sys_addr(d->framebuffers[0]);
  layer.background.u = 0u;
  layer.max_bytes = lcdc_layer_max_bytes_1024;
  lcdc_config_layer(LCD, 0u, &layer, true);

  d->scanned = 0u;
  d->presenting = NONE;
  d->active = NONE;
  d->vsync_pending = false;

  LCD->SHADOW_DONE_ST = LCDC_SHADOW_DONE_ST_VAL_MASK;
  LCD->SHADOW_DONE_INT_EN = LCDC_SHADOW_DONE_INT_EN_VAL_SET(1u);
  lcdc_clear_status(LCD, LCDC_ST_VSYNC_MASK | LCDC_ST_VS_BLANK_MASK);
  lcdc_enable_interrupt(LCD, LCDC_INT_EN_SHADOW_DONE_MASK | LCDC_INT_EN_VSYNC_MASK);
  lcdc_turn_on_display(LCD);
  intc_m_enable_irq_with_priority(LCD_IRQ, 1);

  gpio_write_pin(HPM_GPIO0, GPIO_DO_GPIOA, 9u, backlight_on ? 1u : 0u);
  printf("[PocketJS] display: Parallel RGB %ux%u RGB565 @ %u kHz (%u buffers)\r\n",
         (unsigned)d->width, (unsigned)d->height, (unsigned)actual_khz, (unsigned)d->count);
  return true;
}

pocket_hpm_display *pocket_hpm_display_create(const pocket_hpm_display_config *c) {
  if (c == NULL || c->struct_size < sizeof(*c) || c->framebuffers == NULL ||
      c->framebuffer_count < 2u || c->framebuffer_count > MAX_FRAMEBUFFERS ||
      c->panel.width == 0u || c->panel.height == 0u || c->panel.width > INT16_MAX ||
      c->panel.height > INT16_MAX || c->wait_timeout_ms == 0u || g_display != NULL)
    return NULL;
  for (uint32_t i = 0; i < c->framebuffer_count; ++i) {
    const uintptr_t addr = (uintptr_t)c->framebuffers[i];
    if (addr == 0u || (addr & 63u) != 0u)
      return NULL;
  }

  pocket_hpm_display *d = pvPortMalloc(sizeof(*d));
  if (d == NULL)
    return NULL;
  memset(d, 0, sizeof(*d));
  memcpy(d->framebuffers, c->framebuffers, c->framebuffer_count * sizeof(c->framebuffers[0]));
  d->count = c->framebuffer_count;
  d->width = c->panel.width;
  d->height = c->panel.height;
  d->timeout_ms = c->wait_timeout_ms;
  d->panel = c->panel;
  for (uint32_t i = 0; i < MAX_FRAMEBUFFERS; ++i)
    d->generations[i] = 1u;

  d->vsync_sem = xSemaphoreCreateBinary();
  if (d->vsync_sem == NULL) {
    vPortFree(d);
    return NULL;
  }

  g_display = d;
  if (!hardware_open(d, c->backlight_on)) {
    pocket_hpm_display_destroy(d);
    return NULL;
  }
  return d;
}

void pocket_hpm_display_set_backlight(pocket_hpm_display *display, bool on) {
  if (display == NULL || display != g_display)
    return;
  gpio_write_pin(HPM_GPIO0, GPIO_DO_GPIOA, 9u, on ? 1u : 0u);
}

void pocket_hpm_display_set_testmode(pocket_hpm_display *display, uint32_t mode) {
  if (display == NULL || display != g_display)
    return;
  lcdc_set_testmode(LCD, (uint8_t)mode);
}

void pocket_hpm_display_invalidate(pocket_hpm_display *d) {
  if (d == NULL || d != g_display)
    return;
  (void)settle(d, d->timeout_ms);
  for (uint32_t i = 0; i < d->count; ++i)
    ++d->generations[i];
  d->active = NONE;
}

void pocket_hpm_display_destroy(pocket_hpm_display *d) {
  if (d == NULL)
    return;
  (void)settle(d, d->timeout_ms);
  intc_m_disable_irq(LCD_IRQ);
  lcdc_turn_off_display(LCD);
  gpio_write_pin(HPM_GPIO0, GPIO_DO_GPIOA, 9u, 0u);
  if (g_display == d)
    g_display = NULL;
  if (d->vsync_sem != NULL)
    vSemaphoreDelete(d->vsync_sem);
  vPortFree(d);
}

/* ---- pocket_display_output_v1 -------------------------------------------- */

static int32_t descriptor(void *context, pocket_display_descriptor *out) {
  pocket_hpm_display *d = context;
  const size_t min_size = offsetof(pocket_display_descriptor, vsync_source) + sizeof(uint32_t);
  if (d == NULL || out == NULL || out->struct_size < min_size)
    return POCKET_STATUS_INVALID;
  const size_t capacity = out->struct_size;
  const pocket_display_descriptor value = {
      .struct_size = capacity < sizeof(value) ? capacity : sizeof(value),
      .role = POCKET_DISPLAY_ROLE_PRIMARY,
      .width = d->width,
      .height = d->height,
      .pixel_format = POCKET_PIXEL_FORMAT_RGB565,
      .stride_bytes = (size_t)d->width * sizeof(uint16_t),
      .target_kind = POCKET_TARGET_DEVICE_OWNED,
      .flags = POCKET_DISPLAY_FRAME_STORAGE | POCKET_DISPLAY_PARTIAL_REFRESH |
               POCKET_DISPLAY_DOUBLE_BUFFERED,
      .refresh_width = 1u,
      .refresh_height = 1u,
      .window_x_alignment = 1u,
      .window_y_alignment = 1u,
      .vsync_source = POCKET_VSYNC_DEVICE,
      .buffer_count = d->count,
  };
  memcpy(out, &value, value.struct_size);
  return POCKET_STATUS_OK;
}

static int32_t frame_identity(void *context, pocket_buffer_identity *out) {
  pocket_hpm_display *d = context;
  if (d == NULL || out == NULL || out->struct_size < sizeof(*out))
    return POCKET_STATUS_INVALID;
  d->active = NONE;
  const int32_t status = select_buffer(d);
  if (status != POCKET_STATUS_OK)
    return status;
  *out = (pocket_buffer_identity){
      .struct_size = sizeof(*out),
      .buffer = d->active + 1u,
      .generation = d->generations[d->active],
  };
  return POCKET_STATUS_OK;
}

static int32_t acquire(void *context, const pocket_rect *region, pocket_target *out) {
  pocket_hpm_display *d = context;
  if (d == NULL || region == NULL || region->struct_size < sizeof(*region) || out == NULL ||
      out->struct_size < sizeof(*out) || region->width == 0u || region->height == 0u ||
      region->width > d->width || region->height > d->height ||
      region->x > d->width - region->width || region->y > d->height - region->height)
    return POCKET_STATUS_INVALID;
  const int32_t status = select_buffer(d);
  if (status != POCKET_STATUS_OK)
    return status;
  d->region = (pocket_rect){
      .struct_size = sizeof(d->region),
      .x = region->x,
      .y = region->y,
      .width = region->width,
      .height = region->height,
  };
  *out = (pocket_target){
      .struct_size = sizeof(*out),
      .kind = POCKET_TARGET_DEVICE_OWNED,
      .region = &d->region,
      .pixel_format = POCKET_PIXEL_FORMAT_RGB565,
      .device_handle = d->active + 1u,
  };
  return POCKET_STATUS_OK;
}

static int32_t flush(void *context, const pocket_rect *regions, size_t count, uint64_t *token) {
  pocket_hpm_display *d = context;
  if (d == NULL || regions == NULL || count == 0u || token == NULL || d->active == NONE ||
      d->next_token == UINT64_MAX)
    return POCKET_STATUS_INVALID;
  const pocket_rect *r = regions;
  for (size_t i = 0; i < count; ++i) {
    if (r->struct_size < sizeof(*r) || r->struct_size % _Alignof(pocket_rect) != 0u ||
        r->width > d->width || r->height > d->height || r->x > d->width - r->width ||
        r->y > d->height - r->height)
      return POCKET_STATUS_INVALID;
    r = (const pocket_rect *)((const uint8_t *)r + r->struct_size);
  }

  const uint32_t index = d->active;
  d->active = NONE;

  if (!settle(d, d->timeout_ms)) {
    printf("[PocketJS] display: previous VSYNC flip timed out\r\n");
    if (d->presenting < d->count)
      ++d->generations[d->presenting];
    ++d->generations[index];
    return POCKET_STATUS_FAILED;
  }

  if (d->vsync_sem != NULL)
    (void)xSemaphoreTake(d->vsync_sem, 0);
  d->presenting = index;
  d->presented[index] = ++d->order;
  /* Arm START0 + SHADOW_LOAD_EN before marking vsync_pending under a critical
   * section so an overlapping VSYNC IRQ cannot observe SHADOW_LOAD_EN == 0
   * from the previous frame. */
  taskENTER_CRITICAL();
  LCD->SHADOW_DONE_ST = LCDC_SHADOW_DONE_ST_VAL_SET(1u);
  __asm volatile("fence w, o");
  lcdc_layer_set_next_buffer(LCD, 0u, sys_addr(d->framebuffers[index]));
  d->vsync_pending = true;
  taskEXIT_CRITICAL();

  d->presenting_token = *token = ++d->next_token;
  return POCKET_STATUS_OK;
}

static int32_t wait_display(void *context, uint64_t token) {
  pocket_hpm_display *d = context;
  if (d == NULL || token == 0u || token != d->presenting_token)
    return POCKET_STATUS_INVALID;
  d->presenting_token = 0u;
  if (d->presenting == NONE)
    return POCKET_STATUS_OK;
  /* Non-blocking poll first; only block here when no spare swapchain buffer
   * remains (double-buffered count == 2). With >= 3 buffers, select_buffer()
   * skips both scanned and presenting while flush(), invalidate(), and
   * destroy() settle pending VSYNC flips, allowing the next frame to render
   * across the pending VSYNC shadow load. */
  (void)settle(d, 0u);
  if (d->presenting != NONE && choose_buffer(d) == NONE && !settle(d, d->timeout_ms)) {
    printf("[PocketJS] display: VSYNC wait timed out\r\n");
    return POCKET_STATUS_FAILED;
  }
  return POCKET_STATUS_OK;
}

static const pocket_display_output_v1 VTABLE = {
    .struct_size = sizeof(VTABLE),
    .descriptor = descriptor,
    .acquire = acquire,
    .flush = flush,
    .wait = wait_display,
    .frame_identity = frame_identity,
};

const pocket_display_output_v1 *pocket_hpm_display_vtable(void) { return &VTABLE; }
