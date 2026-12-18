#pragma once
#include "pocket/render_aic_ge2d.h"
#include "pocket_drivers.h"
#include "pocket_runtime.h"
#include <rtthread.h>
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
#ifdef __cplusplus
extern "C" {
#endif

/* ---- Hooks (hooks/hooks.c) ------------------------------------------------
 * Bounded O(1) TLSF heap in PSRAM shared by the Rust runtime archive and the
 * QuickJS-NG guest. Call pocket_aic_heap_init once before creating a runtime. */
int32_t pocket_aic_heap_init(void);
typedef struct {
  size_t total, used, max_used;
} pocket_aic_heap_stats;
void pocket_aic_heap_stats_get(pocket_aic_heap_stats *out);
uint64_t pocket_aic_now_us(void);

/* ---- Package source (hooks/package.c) -------------------------------------
 * In-place .pkb bundle linked into flash or RAM. */
typedef struct {
  const uint8_t *data;
  size_t size;
} pocket_aic_package;
const pocket_package_source_v1 *pocket_aic_package_vtable(void);

/* ---- Display (display/display.c) ------------------------------------------
 * RGB565 framebuffer output over ArtInChip mpp_fb with VSYNC pan display when
 * AIC_PAN_DISPLAY is enabled. Set device_owned = true when pairing with the
 * GE2D hardware renderer; keep false for the CPU software rasterizer. */
typedef struct {
  size_t struct_size;
  uint32_t width, height; /* expected physical size; 0 accepts panel native */
  bool device_owned;      /* true: POCKET_TARGET_DEVICE_OWNED (GE2D); false: CPU */
} pocket_aic_display_config;
typedef struct pocket_aic_display pocket_aic_display;
pocket_aic_display *pocket_aic_display_create(const pocket_aic_display_config *config);
const pocket_display_output_v1 *pocket_aic_display_vtable(void);
void pocket_aic_display_size(const pocket_aic_display *display, uint32_t *width, uint32_t *height);
/* Populate up to `max_buffers` framebuffer pointers (RGB565) and row stride. */
uint32_t pocket_aic_display_framebuffers(const pocket_aic_display *display, uint16_t **out_buffers,
                                         uint32_t max_buffers, size_t *out_stride);
void pocket_aic_display_invalidate(pocket_aic_display *display);
void pocket_aic_display_destroy(pocket_aic_display *display);

/* ---- GE2D hardware executor (ge2d/ge2d.c, ge2d/selftest.c) ----------------
 * ArtInChip mpp_ge (CMDQ or normal mode) executor behind pocket_aic_ge2d_ops. */
typedef enum {
  POCKET_AIC_GE2D_POLICY_HW = 0,      /* Full GE2D offload */
  POCKET_AIC_GE2D_POLICY_SW_ONLY = 1, /* Tile fallback only (CPU baseline) */
} pocket_aic_ge2d_policy;

typedef struct {
  size_t struct_size;
  uint16_t *const *framebuffers;
  uint32_t framebuffer_count;
  uint32_t width, height;
  size_t stride_bytes;
  pocket_aic_ge2d_policy policy;
} pocket_aic_ge2d_config;

typedef struct {
  size_t struct_size;
  uint64_t frames, fills, fill_alphas, gradients, a8_blends, blits, tiles, fences, emits;
  uint64_t render_us, submit_us, sync_us, a8_expand_us;
  uint32_t tex_pool_used, tex_pool_total;
  bool cmdq_mode;
} pocket_aic_ge2d_profile;

typedef struct pocket_aic_ge2d pocket_aic_ge2d;
pocket_aic_ge2d *pocket_aic_ge2d_create(const pocket_aic_ge2d_config *config);
const pocket_aic_ge2d_ops *pocket_aic_ge2d_get_ops(pocket_aic_ge2d *ge);
void pocket_aic_ge2d_set_policy(pocket_aic_ge2d *ge, pocket_aic_ge2d_policy policy);
pocket_aic_ge2d_policy pocket_aic_ge2d_get_policy(const pocket_aic_ge2d *ge);
void pocket_aic_ge2d_profile_get(const pocket_aic_ge2d *ge, pocket_aic_ge2d_profile *out);
void pocket_aic_ge2d_profile_reset(pocket_aic_ge2d *ge);
void pocket_aic_ge2d_destroy(pocket_aic_ge2d *ge);

/* Hardware pixel-parity selftest into an off-screen CMA buffer. Returns 0 on pass. */
int32_t pocket_aic_ge2d_selftest(pocket_aic_ge2d *ge);

/* ---- Touch (input/touch.c) ------------------------------------------------
 * Multi-contact capacitive touch over RT-Thread rt_touch (e.g. gt911). Raw
 * panel coordinates are scaled into logical pixels. */
typedef struct {
  size_t struct_size;
  const char *device; /* "gt911" when NULL */
  uint32_t scale;     /* physical pixels per logical pixel */
  uint32_t logical_width, logical_height;
} pocket_aic_touch_config;
typedef struct pocket_aic_touch pocket_aic_touch;
pocket_aic_touch *pocket_aic_touch_create(const pocket_aic_touch_config *config);
const pocket_input_source_v1 *pocket_aic_touch_vtable(void);
void pocket_aic_touch_cancel(pocket_aic_touch *touch);
void pocket_aic_touch_destroy(pocket_aic_touch *touch);

/* ---- Guest (guest/guest.c) ------------------------------------------------
 * Generated QuickJS-NG guest realm over the shared pocket_host_* TLSF heap. */
typedef struct {
  size_t struct_size;
  size_t heap_limit, stack_limit;
  const uint8_t *engine_abi;
} pocket_aic_guest_config;
typedef struct pocket_aic_guest pocket_aic_guest;
pocket_aic_guest *pocket_aic_guest_create(const pocket_aic_guest_config *config);
const pocket_guest_v1 *pocket_aic_guest_vtable(void);
struct JSContext *pocket_aic_guest_context(pocket_aic_guest *guest);
const char *pocket_aic_guest_error(const pocket_aic_guest *guest);
void pocket_aic_guest_interrupt(pocket_aic_guest *guest);
void pocket_aic_guest_destroy(pocket_aic_guest *guest);

/* ---- Runner (runner/runner.c) ---------------------------------------------
 * RT-Thread thread ticking a booted pocket_runtime on pocket_tick_schedule
 * deadlines over pocket_aic_now_us. */
typedef struct {
  size_t struct_size;
  const char *name;
  uint32_t stack_bytes;
  uint8_t priority;
  uint32_t tick_slice;
  uint64_t max_lag_us;
  uint32_t stop_timeout_ms;
  void (*before_tick)(void *user);
  int32_t (*before_present)(void *user, pocket_runtime *runtime);
  void (*after_tick)(int32_t status, void *user);
  void (*interrupt)(void *user);
  void *user;
} pocket_aic_runner_config;
typedef struct {
  size_t struct_size;
  uint64_t frames;
  uint32_t frames_skipped, frame_errors;
  uint32_t last_frame_us, last_advance_us, last_present_us, max_frame_us;
} pocket_aic_runner_stats;
typedef struct pocket_aic_runner pocket_aic_runner;
void pocket_aic_runner_config_defaults(pocket_aic_runner_config *config);
int32_t pocket_aic_runner_start(pocket_runtime *runtime,
                                const pocket_aic_runner_config *config,
                                pocket_aic_runner **out);
void pocket_aic_runner_set_runtime(pocket_aic_runner *runner, pocket_runtime *runtime);
int32_t pocket_aic_runner_stats_get(pocket_aic_runner *runner, pocket_aic_runner_stats *out);
int32_t pocket_aic_runner_stop(pocket_aic_runner *runner);

#ifdef __cplusplus
}
#endif
