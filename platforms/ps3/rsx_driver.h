#pragma once
#include <pocket_runtime.h>
#include <rsx/rsx.h>
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

typedef struct pocket_rsx_renderer pocket_rsx_renderer;
typedef struct pocket_rsx_display pocket_rsx_display;

typedef struct {
  const void *vp_data;
  size_t vp_size;
  const void *fp_data;
  size_t fp_size;
  size_t texture_budget; /* 0 selects 48 MiB RSX VRAM budget. */
} pocket_rsx_config;

pocket_rsx_renderer *pocket_rsx_renderer_create(const pocket_rsx_config *config);
const pocket_renderer_v1 *pocket_rsx_renderer_vtable(void);
void pocket_rsx_renderer_reset(pocket_rsx_renderer *renderer);
void pocket_rsx_renderer_destroy(pocket_rsx_renderer *renderer);

/* Creates the primary RSX display wrapper reporting profile panel dimensions
 * (e.g. 1920x1080) while rendering natively onto the configured TV resolution. */
pocket_rsx_display *pocket_rsx_display_create(pocket_rsx_renderer *renderer,
                                              uint32_t role,
                                              uint32_t reported_width,
                                              uint32_t reported_height);
const pocket_display_output_v1 *pocket_rsx_display_vtable(void);
void pocket_rsx_display_destroy(pocket_rsx_display *display);

/* Fill and flip the RSX output to a solid 0x00RRGGBB color (standby / error). */
void pocket_rsx_display_fill(pocket_rsx_display *display, uint32_t xrgb);

/* Query physical TV dimensions. */
uint32_t pocket_rsx_renderer_tv_width(const pocket_rsx_renderer *renderer);
uint32_t pocket_rsx_renderer_tv_height(const pocket_rsx_renderer *renderer);

/* Borrow the completed front framebuffer (big-endian ARGB8888, 0xAARRGGBB)
 * for DevShell live screenshots. Returns false if no frame has been presented. */
bool pocket_rsx_display_front_buffer(const pocket_rsx_display *display,
                                     const uint8_t **pixels,
                                     uint32_t *width,
                                     uint32_t *height,
                                     uint32_t *stride);

/* Active backbuffer surface descriptor passed to the 3D scene pass so post-process
 * passes (e.g. offscreen quarter-res HDR Bloom) can sample and restore it cleanly. */
typedef struct {
  u32 color_offset;
  u32 color_pitch;
  u32 depth_offset;
  u32 depth_pitch;
  u32 width;
  u32 height;
} pocket_rsx_surface_info;

/* Optional 3D scene pass executed into the active RSX backbuffer before the
 * PocketJS 2D UI DrawList is composited over it. Returning true indicates the
 * 3D pass cleared and painted the backbuffer, so the UI pass skips clearing
 * color and alpha-blends directly on top. */
typedef bool (*pocket_rsx_scene_fn)(void *ctx, gcmContextData *gcm,
                                    const pocket_rsx_surface_info *surface);

void pocket_rsx_renderer_set_scene_callback(pocket_rsx_renderer *renderer,
                                            pocket_rsx_scene_fn fn,
                                            void *ctx);

/* Access underlying RSX command context for sibling 3D engine modules. */
gcmContextData *pocket_rsx_renderer_gcm_context(pocket_rsx_renderer *renderer);

/* Frame statistics for DevShell STATUS diagnostics. */
uint32_t pocket_rsx_renderer_vertices(const pocket_rsx_renderer *renderer);
uint32_t pocket_rsx_renderer_commands(const pocket_rsx_renderer *renderer);
