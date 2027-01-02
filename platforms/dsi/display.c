/* The DSi's two screens as the runtime's presentation outputs, one per role the
 * profile declares. The native program's CPU raster is the only pixel source, and
 * the host copies the changed rectangle to the top screen after each tick
 * (programs/dsi/main.c, platforms/dsi/present.c). These outputs therefore own no
 * pixels: the renderer submits nothing, and each display acquires and flushes an
 * empty full-screen region. Both are registered because the profile declares the
 * auxiliary screen; the app does not draw to the bottom screen yet. */
#include "display.h"
#include <pocket_drivers.h>

#include <stdbool.h>
#include <string.h>

#define HAS(out, type, field) \
  ((out) && (out)->struct_size >= offsetof(type, field) + sizeof((out)->field))
#define READ_RECORD(value, in, type, field) \
  ((in) && (in)->struct_size >= offsetof(type, field) + sizeof((in)->field) && \
   (memcpy(&(value), (in), (in)->struct_size < sizeof(value) ? (in)->struct_size : sizeof(value)), true))
#define WRITE_RECORD(out, value, type, field) \
  (HAS(out, type, field) \
     ? (memcpy((out), &(value), (out)->struct_size < sizeof(value) ? (out)->struct_size : sizeof(value)), true) \
     : false)

static int32_t renderer_descriptor(void *context, pocket_renderer_descriptor *out) {
  (void)context;
  static const uint32_t formats[] = {POCKET_PIXEL_FORMAT_RGBA8888};
  pocket_renderer_descriptor value = {sizeof value, formats, 1,
    POCKET_TARGET_DEVICE_OWNED, POCKET_SYNC_IMMEDIATE, POCKET_DRAW_LIST_VERSION, 0};
  return WRITE_RECORD(out, value, pocket_renderer_descriptor, zero_copy) ? 0 : POCKET_STATUS_INVALID;
}
static int32_t render(void *context, const pocket_frame_input *frame, uint64_t *submission) {
  (void)context;
  (void)frame;
  if (!submission) return POCKET_STATUS_INVALID;
  *submission = 1;
  return 0;
}
static int32_t render_wait(void *context, uint64_t submission) {
  (void)context;
  (void)submission;
  return 0;
}
static void retire(void *context, uint64_t submission) {
  (void)context;
  (void)submission;
}

static int32_t display_descriptor(void *context, pocket_display_descriptor *out) {
  struct dsi_display *d = context;
  if (!d) return POCKET_STATUS_INVALID;
  pocket_display_descriptor value = {
    .struct_size = sizeof value,
    .role = d->role,
    .width = d->width,
    .height = d->height,
    .pixel_format = POCKET_PIXEL_FORMAT_RGBA8888,
    .stride_bytes = (size_t)d->width * 4,
    .target_kind = POCKET_TARGET_DEVICE_OWNED,
    .flags = 0,
    .refresh_width = d->width,
    .refresh_height = d->height,
    .window_x_alignment = 1,
    .window_y_alignment = 1,
    .vsync_source = POCKET_VSYNC_NONE};
  return WRITE_RECORD(out, value, pocket_display_descriptor, vsync_source) ? 0 : POCKET_STATUS_INVALID;
}
static int32_t acquire(void *context, const pocket_rect *raw, pocket_target *out) {
  struct dsi_display *d = context;
  pocket_rect region;
  if (!d || d->flushed || !READ_RECORD(region, raw, pocket_rect, height) ||
      region.x || region.y || region.width != d->width || region.height != d->height ||
      !HAS(out, pocket_target, device_handle))
    return POCKET_STATUS_INVALID;
  d->region = region;
  d->acquired = true;
  pocket_target value = {sizeof value, POCKET_TARGET_DEVICE_OWNED, &d->region,
    POCKET_PIXEL_FORMAT_RGBA8888, NULL, d->id};
  WRITE_RECORD(out, value, pocket_target, device_handle);
  return 0;
}
static int32_t display_flush(void *context, const pocket_rect *regions, size_t count, uint64_t *token) {
  struct dsi_display *d = context;
  if (!d || !d->acquired || d->flushed || !token || !regions || count != 1) return POCKET_STATUS_INVALID;
  d->acquired = false;
  d->flushed = true;
  *token = ++d->token;
  return 0;
}
static int32_t display_wait(void *context, uint64_t token) {
  struct dsi_display *d = context;
  if (!d || !d->flushed || token != d->token) return POCKET_STATUS_INVALID;
  d->flushed = false;
  return 0;
}
static uint32_t display_vsync(void *context) {
  (void)context;
  return POCKET_VSYNC_NONE;
}

static const pocket_renderer_v1 renderer_api = {sizeof renderer_api, renderer_descriptor, render,
  render_wait, retire, NULL};
static const pocket_display_output_v1 display_api = {sizeof display_api, display_descriptor, acquire,
  display_flush, display_wait, display_vsync, NULL, NULL, NULL, NULL};

const pocket_renderer_v1 *dsi_renderer_vtable(void) { return &renderer_api; }
const pocket_display_output_v1 *dsi_display_vtable(void) { return &display_api; }

void dsi_display_set(struct dsi_display *display, uint32_t role, uint32_t width, uint32_t height, uint64_t id) {
  memset(display, 0, sizeof *display);
  display->role = role;
  display->width = width;
  display->height = height;
  display->id = id;
}
