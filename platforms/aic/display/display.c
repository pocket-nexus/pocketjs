/* ArtInChip mpp_fb RGB565 display driver for PocketJS.
 *
 * Supports both CPU-visible rendering (device_owned = false, paired with
 * POCKET_RENDERER_SOFTWARE) and device-owned rendering (device_owned = true,
 * paired with pocket_render_aic_ge2d).
 *
 * When AIC_PAN_DISPLAY is enabled in Luban-Lite, mpp_fb allocates two
 * contiguous framebuffers in CMA PSRAM (buf[0] = info.framebuffer,
 * buf[1] = info.framebuffer + fb_size). Each framebuffer carries its own
 * buffer identity so PocketJS maintains per-buffer damage history. */
#include <aic_core.h>
#include <mpp_fb.h>
#include <rtthread.h>
#include <string.h>

#include "pocket/aic.h"

#define MAX_FRAMEBUFFERS 2u
#define NONE UINT32_MAX

#ifndef CACHE_LINE_SIZE
#define CACHE_LINE_SIZE 32u
#endif

struct pocket_aic_display {
  struct mpp_fb *fb;
  struct aicfb_screeninfo info;
  uint8_t *buffers[MAX_FRAMEBUFFERS];
  uint32_t count;
  uint32_t width, height;
  size_t stride, fb_size;
  bool device_owned;
  uint64_t generations[MAX_FRAMEBUFFERS];
  uint64_t next_token, presenting_token;
  uint32_t scanned, presenting, active;
  bool powered_on;
  pocket_rect region;
  pocket_surface surface;
};

static void clean_rows(uint8_t *base, size_t stride, uint32_t y, uint32_t h, bool invalidate) {
  const uintptr_t raw_start = (uintptr_t)(base + (size_t)y * stride);
  const uintptr_t raw_end = raw_start + (size_t)h * stride;
  const uintptr_t aligned_start = raw_start & ~(uintptr_t)(CACHE_LINE_SIZE - 1u);
  const uintptr_t aligned_end =
      (raw_end + (CACHE_LINE_SIZE - 1u)) & ~(uintptr_t)(CACHE_LINE_SIZE - 1u);
  const u32 len = (u32)(aligned_end - aligned_start);
  if (invalidate)
    aicos_dcache_clean_invalid_range((void *)aligned_start, len);
  else
    aicos_dcache_clean_range((void *)aligned_start, len);
}

pocket_aic_display *pocket_aic_display_create(const pocket_aic_display_config *c) {
  if (c == NULL || c->struct_size < offsetof(pocket_aic_display_config, device_owned))
    return NULL;

  struct mpp_fb *fb = mpp_fb_open();
  if (fb == NULL) {
    rt_kprintf("[PocketJS] display: mpp_fb_open failed\n");
    return NULL;
  }

  struct aicfb_screeninfo info;
  memset(&info, 0, sizeof(info));
  if (mpp_fb_ioctl(fb, AICFB_GET_SCREENINFO, &info) != 0) {
    rt_kprintf("[PocketJS] display: AICFB_GET_SCREENINFO failed\n");
    mpp_fb_close(fb);
    return NULL;
  }

  if (info.format != MPP_FMT_RGB_565 || info.bits_per_pixel != 16u ||
      info.framebuffer == NULL || info.width == 0u || info.height == 0u ||
      info.stride < info.width * 2u) {
    rt_kprintf("[PocketJS] display: unsupported fb format=%d bpp=%u %ux%u stride=%u\n",
               (int)info.format, info.bits_per_pixel, info.width, info.height, info.stride);
    mpp_fb_close(fb);
    return NULL;
  }

  if ((c->width != 0u && c->width != info.width) ||
      (c->height != 0u && c->height != info.height)) {
    rt_kprintf("[PocketJS] display: panel is %ux%u, profile expects %ux%u\n",
               info.width, info.height, c->width, c->height);
    mpp_fb_close(fb);
    return NULL;
  }

  pocket_aic_display *d = rt_calloc(1, sizeof(*d));
  if (d == NULL) {
    mpp_fb_close(fb);
    return NULL;
  }

  d->fb = fb;
  d->info = info;
  d->width = info.width;
  d->height = info.height;
  d->stride = info.stride;
  d->fb_size = (size_t)info.height * (size_t)info.stride;
  d->device_owned =
      c->struct_size >= sizeof(*c) ? c->device_owned : false;
  d->buffers[0] = (uint8_t *)info.framebuffer;
#ifdef AIC_PAN_DISPLAY
  d->buffers[1] = (uint8_t *)info.framebuffer + d->fb_size;
  d->count = 2u;
#else
  d->count = 1u;
#endif
  for (uint32_t i = 0; i < MAX_FRAMEBUFFERS; ++i)
    d->generations[i] = 1u;
  d->scanned = 0u;
  d->presenting = NONE;
  d->active = NONE;

  /* Clear framebuffers and flush+invalidate cache lines so GE2D never races
   * against stale dirty lines when device_owned is true. */
  for (uint32_t i = 0; i < d->count; ++i) {
    memset(d->buffers[i], 0, d->fb_size);
    clean_rows(d->buffers[i], d->stride, 0u, d->height, true);
  }

  rt_kprintf("[PocketJS] display: %ux%u RGB565 stride=%u buffers=%u mode=%s fb0=%p\n",
             d->width, d->height, (unsigned)d->stride, d->count,
             d->device_owned ? "device-owned" : "cpu-visible", (void *)d->buffers[0]);
  return d;
}

void pocket_aic_display_size(const pocket_aic_display *d, uint32_t *width, uint32_t *height) {
  if (d == NULL)
    return;
  if (width != NULL)
    *width = d->width;
  if (height != NULL)
    *height = d->height;
}

uint32_t pocket_aic_display_framebuffers(const pocket_aic_display *d, uint16_t **out_buffers,
                                         uint32_t max_buffers, size_t *out_stride) {
  if (d == NULL)
    return 0u;
  if (out_stride != NULL)
    *out_stride = d->stride;
  const uint32_t n = d->count < max_buffers ? d->count : max_buffers;
  if (out_buffers != NULL) {
    for (uint32_t i = 0; i < n; ++i)
      out_buffers[i] = (uint16_t *)d->buffers[i];
  }
  return d->count;
}

void pocket_aic_display_invalidate(pocket_aic_display *d) {
  if (d == NULL)
    return;
  for (uint32_t i = 0; i < d->count; ++i)
    ++d->generations[i];
}

void pocket_aic_display_destroy(pocket_aic_display *d) {
  if (d == NULL)
    return;
  if (d->fb != NULL)
    mpp_fb_close(d->fb);
  rt_free(d);
}

static uint32_t choose_back_buffer(const pocket_aic_display *d) {
  if (d->count < 2u)
    return 0u;
  return d->scanned == 0u ? 1u : 0u;
}

/* ---- pocket_display_output_v1 ------------------------------------------- */

static int32_t descriptor(void *context, pocket_display_descriptor *out) {
  pocket_aic_display *d = context;
  const size_t min_size = offsetof(pocket_display_descriptor, vsync_source) + sizeof(uint32_t);
  if (d == NULL || out == NULL || out->struct_size < min_size)
    return POCKET_STATUS_INVALID;
  const size_t capacity = out->struct_size;
  const uint32_t flags = POCKET_DISPLAY_FRAME_STORAGE | POCKET_DISPLAY_PARTIAL_REFRESH |
                         (d->count >= 2u ? POCKET_DISPLAY_DOUBLE_BUFFERED : 0u);
  const pocket_display_descriptor value = {
      .struct_size = capacity < sizeof(value) ? capacity : sizeof(value),
      .role = POCKET_DISPLAY_ROLE_PRIMARY,
      .width = d->width,
      .height = d->height,
      .pixel_format = POCKET_PIXEL_FORMAT_RGB565,
      .stride_bytes = d->stride,
      .target_kind = d->device_owned ? POCKET_TARGET_DEVICE_OWNED : POCKET_TARGET_CPU_VISIBLE,
      .flags = flags,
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
  pocket_aic_display *d = context;
  if (d == NULL || out == NULL || out->struct_size < sizeof(*out) || d->presenting != NONE)
    return POCKET_STATUS_INVALID;
  d->active = choose_back_buffer(d);
  *out = (pocket_buffer_identity){
      .struct_size = sizeof(*out),
      .buffer = (uint64_t)d->active + 1u,
      .generation = d->generations[d->active],
  };
  return POCKET_STATUS_OK;
}

static int32_t acquire(void *context, const pocket_rect *region, pocket_target *out) {
  pocket_aic_display *d = context;
  if (d == NULL || region == NULL || region->struct_size < sizeof(*region) || out == NULL ||
      out->struct_size < sizeof(*out) || d->presenting != NONE || region->width == 0u ||
      region->height == 0u || region->width > d->width || region->height > d->height ||
      region->x > d->width - region->width || region->y > d->height - region->height)
    return POCKET_STATUS_INVALID;
  if (d->active == NONE)
    d->active = choose_back_buffer(d);

  d->region = (pocket_rect){
      .struct_size = sizeof(d->region),
      .x = region->x,
      .y = region->y,
      .width = region->width,
      .height = region->height,
  };

  if (d->device_owned) {
    *out = (pocket_target){
        .struct_size = sizeof(*out),
        .kind = POCKET_TARGET_DEVICE_OWNED,
        .region = &d->region,
        .pixel_format = POCKET_PIXEL_FORMAT_RGB565,
        .device_handle = (uint64_t)d->active + 1u,
    };
    return POCKET_STATUS_OK;
  }

  const size_t offset = (size_t)region->y * d->stride + (size_t)region->x * 2u;
  const size_t needed = (size_t)(region->height - 1u) * d->stride + (size_t)region->width * 2u;
  if (offset + needed > d->fb_size)
    return POCKET_STATUS_INVALID;

  d->surface = (pocket_surface){
      .struct_size = sizeof(d->surface),
      .pixels = d->buffers[d->active] + offset,
      .byte_length = needed,
      .region = &d->region,
      .stride_bytes = d->stride,
      .pixel_format = POCKET_PIXEL_FORMAT_RGB565,
  };
  *out = (pocket_target){
      .struct_size = sizeof(*out),
      .kind = POCKET_TARGET_CPU_VISIBLE,
      .region = &d->region,
      .pixel_format = POCKET_PIXEL_FORMAT_RGB565,
      .surface = &d->surface,
  };
  return POCKET_STATUS_OK;
}

static int32_t flush(void *context, const pocket_rect *regions, size_t count, uint64_t *token) {
  pocket_aic_display *d = context;
  if (d == NULL || regions == NULL || count == 0u || token == NULL || d->active == NONE ||
      d->presenting != NONE || d->next_token == UINT64_MAX)
    return POCKET_STATUS_INVALID;

  uint32_t min_y = d->height;
  uint32_t max_y = 0u;
  const pocket_rect *r = regions;
  for (size_t i = 0; i < count; ++i) {
    if (r->struct_size < sizeof(*r) || r->struct_size % _Alignof(pocket_rect) != 0u ||
        r->width == 0u || r->height == 0u || r->width > d->width || r->height > d->height ||
        r->x > d->width - r->width || r->y > d->height - r->height)
      return POCKET_STATUS_INVALID;
    if (r->y < min_y)
      min_y = r->y;
    if (r->y + r->height > max_y)
      max_y = r->y + r->height;
    r = (const pocket_rect *)((const uint8_t *)r + r->struct_size);
  }

  const uint32_t index = d->active;
  d->active = NONE;

  /* In device-owned mode only GE2D DMA writes the framebuffer, so no CPU
   * D-Cache clean is required on the framebuffer before DE scanout. */
  if (!d->device_owned && max_y > min_y)
    clean_rows(d->buffers[index], d->stride, min_y, max_y - min_y, false);

#ifdef AIC_PAN_DISPLAY
  if (d->count >= 2u) {
    int pan_index = (int)index;
    if (mpp_fb_ioctl(d->fb, AICFB_PAN_DISPLAY, &pan_index) != 0) {
      ++d->generations[index];
      return POCKET_STATUS_FAILED;
    }
  }
#endif

  if (!d->powered_on) {
    (void)mpp_fb_ioctl(d->fb, AICFB_POWERON, 0);
    d->powered_on = true;
  }

  d->presenting = index;
  d->presenting_token = *token = ++d->next_token;
  return POCKET_STATUS_OK;
}

static int32_t wait_display(void *context, uint64_t token) {
  pocket_aic_display *d = context;
  if (d == NULL || token == 0u || token != d->presenting_token)
    return POCKET_STATUS_INVALID;
  d->presenting_token = 0u;
  if (d->presenting == NONE)
    return POCKET_STATUS_OK;

  (void)mpp_fb_ioctl(d->fb, AICFB_WAIT_FOR_VSYNC, 0);
  d->scanned = d->presenting;
  d->presenting = NONE;
  return POCKET_STATUS_OK;
}

static uint32_t vsync_source(void *context) {
  (void)context;
  return POCKET_VSYNC_DEVICE;
}

static const pocket_display_output_v1 VTABLE = {
    .struct_size = sizeof(VTABLE),
    .descriptor = descriptor,
    .acquire = acquire,
    .flush = flush,
    .wait = wait_display,
    .vsync = vsync_source,
    .frame_identity = frame_identity,
};

const pocket_display_output_v1 *pocket_aic_display_vtable(void) { return &VTABLE; }
