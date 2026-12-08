/* PocketJS platform support for HPMicro HPM6880 (HPM6800 EVK, FreeRTOS).
 *
 * Provides:
 * - Bounded O(1) TLSF heap in cached SDRAM and 24 MHz mchtmr microsecond clock
 * - In-place package source for embedded .pkb bundles
 * - Hybrid VG-Lite (GC555) + PDMA GPU executor with hardware selftest
 * - Parallel RGB LCDC display output with BOE TV070WS5-B00-4000 (1024x600) preset
 * - Onboard GPIO key + UART0 key injection and optional capacitive touch input
 * - QuickJS-NG 0.16.2 guest wrapper and FreeRTOS frame runner */
#pragma once
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#include "pocket/render_hpm_gpu.h"
#include "pocket_drivers.h"
#include "pocket_runtime.h"

#ifdef __cplusplus
extern "C" {
#endif

/* ---- Heap, runtime hooks, and monotonic clock ---------------------------- */

typedef struct {
  size_t total;
  size_t used;
  size_t max_used;
} pocket_hpm_heap_stats;

int32_t pocket_hpm_heap_init(void);
void pocket_hpm_heap_stats_get(pocket_hpm_heap_stats *out);
uint64_t pocket_hpm_now_us(void);

/* ---- Embedded package source --------------------------------------------- */

typedef struct {
  const uint8_t *data;
  size_t size;
} pocket_hpm_package;

const pocket_package_source_v1 *pocket_hpm_package_vtable(void);

/* ---- Hybrid VG-Lite (GC555) + PDMA GPU executor -------------------------- */

typedef struct pocket_hpm_gpu pocket_hpm_gpu;

typedef enum {
  /* Default: VG-Lite batches vector fills, gradients, A8 masks, and textured
   * blits/quads; PDMA accelerates 2D tile round-trips and idle opaque fills. */
  POCKET_HPM_GPU_POLICY_HYBRID = 0,
  /* Keep every GPU operation on VG-Lite (PDMA still handles CPU tile copies). */
  POCKET_HPM_GPU_POLICY_VGLITE_ONLY = 1,
  /* Offload opaque fills and 1:1 opaque un-tinted RGB565 blits to PDMA. */
  POCKET_HPM_GPU_POLICY_PDMA_PREFERRED = 2,
  /* Report zero GPU capabilities so the renderer executes on CPU fallback tiles. */
  POCKET_HPM_GPU_POLICY_SW_ONLY = 3,
} pocket_hpm_gpu_policy;

typedef struct {
  size_t struct_size;
  uint16_t *const *framebuffers;
  uint32_t framebuffer_count;
  uint32_t width;
  uint32_t height;
  pocket_hpm_gpu_policy policy;
} pocket_hpm_gpu_config;

typedef struct {
  size_t struct_size;
  uint32_t vglite_commands;
  uint32_t pdma_commands;
  uint32_t engine_switches;
  uint32_t fences;
  uint32_t rejected;
  uint32_t textures;
  uint32_t texture_pool_used;
  uint32_t texture_pool_total;
  uint64_t submit_us;
  uint64_t wait_us;
  uint32_t chip_id;
  uint32_t chip_rev;
} pocket_hpm_gpu_profile;

int32_t pocket_hpm_gpu_create(const pocket_hpm_gpu_config *config, pocket_hpm_gpu **out);
const pocket_hpm_gpu_ops *pocket_hpm_gpu_ops_get(pocket_hpm_gpu *gpu);
void pocket_hpm_gpu_set_policy(pocket_hpm_gpu *gpu, pocket_hpm_gpu_policy policy);
pocket_hpm_gpu_policy pocket_hpm_gpu_get_policy(const pocket_hpm_gpu *gpu);
void pocket_hpm_gpu_profile_get(pocket_hpm_gpu *gpu, pocket_hpm_gpu_profile *out, bool reset);
void pocket_hpm_gpu_destroy(pocket_hpm_gpu *gpu);

/* Hardware pixel-parity selftest exercising GC555 VG-Lite + PDMA against a
 * software reference into `scratch_fb` (must be >= 128x128 non-cacheable RGB565,
 * 64-byte aligned, matching framebuffer handle 1 when called with a dedicated
 * selftest GPU or using `gpu`'s bound handle `fb_handle`). */
typedef struct {
  uint32_t passed;
  uint32_t failed;
  uint32_t max_channel_diff;
} pocket_hpm_gpu_selftest_result;

int32_t pocket_hpm_gpu_selftest(pocket_hpm_gpu *gpu, uint32_t fb_index,
                                pocket_hpm_gpu_selftest_result *out);

/* ---- Parallel RGB LCDC display (BOE TV070WS5-B00-4000 1024x600) ---------- */

typedef struct pocket_hpm_display pocket_hpm_display;

typedef struct {
  uint32_t width;
  uint32_t height;
  uint32_t pixel_clock_khz;
  uint16_t hsync_pulse_width;
  uint16_t hsync_back_porch;
  uint16_t hsync_front_porch;
  uint16_t vsync_pulse_width;
  uint16_t vsync_back_porch;
  uint16_t vsync_front_porch;
  bool invert_pixel_clock;
  bool invert_hsync;
  bool invert_vsync;
  bool invert_href;
  bool invert_pixel_data;
} pocket_hpm_panel_timing;

/* Validated timing preset for BOE TV070WS5-B00-4000 (1024x600 native RGB) on
 * HPM6800 EVK Rev E. */
pocket_hpm_panel_timing pocket_hpm_panel_boe_tv070ws5(void);

typedef struct {
  size_t struct_size;
  uint16_t *const *framebuffers;
  uint32_t framebuffer_count;
  pocket_hpm_panel_timing panel;
  uint32_t wait_timeout_ms;
  bool backlight_on;
} pocket_hpm_display_config;

pocket_hpm_display *pocket_hpm_display_create(const pocket_hpm_display_config *config);
const pocket_display_output_v1 *pocket_hpm_display_vtable(void);
void pocket_hpm_display_set_backlight(pocket_hpm_display *display, bool on);
void pocket_hpm_display_set_testmode(pocket_hpm_display *display, uint32_t mode);
void pocket_hpm_display_invalidate(pocket_hpm_display *display);
void pocket_hpm_display_destroy(pocket_hpm_display *display);

/* ---- Input: onboard keys + UART0 injection + optional touch -------------- */

typedef struct pocket_hpm_keys pocket_hpm_keys;

typedef struct {
  uint32_t gpio_index;
  uint8_t pin;
  bool active_high;
  uint32_t buttons;
} pocket_hpm_key;

typedef struct {
  size_t struct_size;
  const pocket_hpm_key *keys;
  size_t key_count;
  uint32_t debounce_ms;
  /* When true, polls BOARD_CONSOLE_UART_BASE for WASD / Enter / Space / Esc
   * / Q / E keys and holds each pulse for `uart_hold_ms` ms. */
  bool enable_uart_keys;
  uint32_t uart_hold_ms;
  /* Optional callback for non-mapped UART command characters (e.g. 'p', 'g'). */
  void (*on_uart_command)(uint8_t ch, void *user);
  void *user;
} pocket_hpm_keys_config;

pocket_hpm_keys *pocket_hpm_keys_create(const pocket_hpm_keys_config *config);
const pocket_input_source_v1 *pocket_hpm_keys_vtable(void);
uint32_t pocket_hpm_keys_state(const pocket_hpm_keys *keys);
void pocket_hpm_keys_destroy(pocket_hpm_keys *keys);

typedef struct pocket_hpm_touch pocket_hpm_touch;

typedef struct {
  size_t struct_size;
  uint32_t panel_width;
  uint32_t panel_height;
  uint32_t logical_width;
  uint32_t logical_height;
} pocket_hpm_touch_config;

pocket_hpm_touch *pocket_hpm_touch_create(const pocket_hpm_touch_config *config);
const pocket_input_source_v1 *pocket_hpm_touch_vtable(void);
void pocket_hpm_touch_destroy(pocket_hpm_touch *touch);

/* ---- QuickJS-NG guest ---------------------------------------------------- */

typedef struct pocket_hpm_guest pocket_hpm_guest;

typedef struct {
  size_t struct_size;
  size_t heap_limit;
  size_t stack_limit;
  const uint8_t *engine_abi;
} pocket_hpm_guest_config;

pocket_hpm_guest *pocket_hpm_guest_create(const pocket_hpm_guest_config *config);
const pocket_guest_v1 *pocket_hpm_guest_vtable(void);
const char *pocket_hpm_guest_error(const pocket_hpm_guest *guest);
void pocket_hpm_guest_interrupt(pocket_hpm_guest *guest);
void pocket_hpm_guest_destroy(pocket_hpm_guest *guest);

/* ---- FreeRTOS runtime runner --------------------------------------------- */

typedef struct pocket_hpm_runner pocket_hpm_runner;

typedef struct {
  size_t struct_size;
  const char *name;
  uint32_t stack_bytes;
  uint32_t priority;
  uint64_t max_lag_us;
  uint32_t stop_timeout_ms;
  void (*before_tick)(void *user);
  void (*after_tick)(int32_t status, void *user);
  void (*interrupt)(void *user);
  void *user;
} pocket_hpm_runner_config;

typedef struct {
  size_t struct_size;
  uint32_t frames;
  uint32_t frames_skipped;
  uint32_t frame_errors;
  uint32_t max_frame_us;
  uint32_t last_frame_us;
  uint32_t last_advance_us;
  uint32_t last_present_us;
} pocket_hpm_runner_stats;

void pocket_hpm_runner_config_defaults(pocket_hpm_runner_config *config);
int32_t pocket_hpm_runner_start(pocket_runtime *runtime,
                                const pocket_hpm_runner_config *config,
                                pocket_hpm_runner **out);
int32_t pocket_hpm_runner_stats_get(pocket_hpm_runner *runner, pocket_hpm_runner_stats *out);
int32_t pocket_hpm_runner_stop(pocket_hpm_runner *runner);

#ifdef __cplusplus
}
#endif
