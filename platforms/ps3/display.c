#include "display.h"
#include <malloc.h>
#include <stdlib.h>
#include <string.h>
#include <sysutil/video.h>
#include <unistd.h>

#define PS3_CB_SIZE   0x100000
#define PS3_HOST_SIZE (32u * 1024u * 1024u)

static void wait_flip(void) {
  while (gcmGetFlipStatus() != 0) {
    usleep(200);
  }
  gcmResetFlipStatus();
}

int pocket_ps3_display_init(pocket_ps3_display *display) {
  memset(display, 0, sizeof *display);

  display->host_addr = memalign(1024 * 1024, PS3_HOST_SIZE);
  if (!display->host_addr) return -1;

  if (rsxInit(&display->context, PS3_CB_SIZE, PS3_HOST_SIZE, display->host_addr) != 0 ||
      !display->context) {
    free(display->host_addr);
    display->host_addr = NULL;
    return -1;
  }

  videoState state;
  memset(&state, 0, sizeof state);
  videoGetState(0, 0, &state);

  videoResolution res;
  memset(&res, 0, sizeof res);
  videoGetResolution(state.displayMode.resolution, &res);

  display->width = res.width;
  display->height = res.height;
  display->pitch = res.width * (u32)sizeof(u32);

  videoConfiguration vconfig;
  memset(&vconfig, 0, sizeof vconfig);
  vconfig.resolution = state.displayMode.resolution;
  vconfig.format = VIDEO_BUFFER_FORMAT_XRGB;
  vconfig.pitch = display->pitch;
  videoConfigure(0, &vconfig, NULL, 0);

  gcmSetFlipMode(GCM_FLIP_VSYNC);

  u32 fb_size = display->pitch * display->height;
  for (int i = 0; i < 2; i++) {
    display->fb_ptr[i] = (u32 *)rsxMemalign(64, fb_size);
    if (!display->fb_ptr[i]) return -1;
    memset(display->fb_ptr[i], 0, fb_size);
    rsxAddressToOffset(display->fb_ptr[i], &display->fb_offset[i]);
    gcmSetDisplayBuffer(i, display->fb_offset[i], display->pitch,
                        display->width, display->height);
  }

  gcmResetFlipStatus();
  display->initialized = true;
  return 0;
}

void pocket_ps3_display_present(pocket_ps3_display *display,
                                const uint8_t *bgra,
                                uint32_t src_w,
                                uint32_t src_h,
                                uint32_t src_stride) {
  if (!display || !display->initialized || !bgra || !src_w || !src_h) return;

  u32 dst_w = display->width;
  u32 dst_h = display->height;
  u32 *fb = display->fb_ptr[display->current];

  u32 scale_x = dst_w / src_w;
  u32 scale_y = dst_h / src_h;
  u32 scale = scale_x < scale_y ? scale_x : scale_y;
  if (scale == 0) scale = 1;

  u32 draw_w = src_w * scale;
  u32 draw_h = src_h * scale;
  if (draw_w > dst_w) draw_w = dst_w;
  if (draw_h > dst_h) draw_h = dst_h;

  u32 off_x = (dst_w - draw_w) / 2;
  u32 off_y = (dst_h - draw_h) / 2;

  /* Fast scanline buffer in L1/L2 cache: bswap BGRA->ARGB once per logical pixel,
   * then stream sequentially into RSX VRAM write-combining buffers. */
  static u32 row_buf[1920];
  u32 copy_w = draw_w <= 1920 ? draw_w : 1920;
  u32 max_sx = copy_w / scale;
  if (max_sx > src_w) max_sx = src_w;
  u32 max_sy = draw_h / scale;
  if (max_sy > src_h) max_sy = src_h;

  for (u32 sy = 0; sy < max_sy; sy++) {
    const uint32_t *src_row = (const uint32_t *)(bgra + (size_t)sy * src_stride);
    u32 *out = row_buf;
    if (scale == 3) {
      for (u32 sx = 0; sx < max_sx; sx++) {
        u32 px = __builtin_bswap32(src_row[sx]);
        out[0] = px;
        out[1] = px;
        out[2] = px;
        out += 3;
      }
    } else if (scale == 2) {
      for (u32 sx = 0; sx < max_sx; sx++) {
        u32 px = __builtin_bswap32(src_row[sx]);
        out[0] = px;
        out[1] = px;
        out += 2;
      }
    } else if (scale == 1) {
      for (u32 sx = 0; sx < max_sx; sx++) {
        out[sx] = __builtin_bswap32(src_row[sx]);
      }
    } else {
      for (u32 sx = 0; sx < max_sx; sx++) {
        u32 px = __builtin_bswap32(src_row[sx]);
        for (u32 k = 0; k < scale; k++) out[k] = px;
        out += scale;
      }
    }

    size_t row_bytes = (size_t)max_sx * scale * sizeof(u32);
    u32 base_y = off_y + sy * scale;
    for (u32 ry = 0; ry < scale; ry++) {
      memcpy(fb + (size_t)(base_y + ry) * dst_w + off_x, row_buf, row_bytes);
    }
  }

  if (display->frame_count > 0) {
    wait_flip();
  }
  gcmSetFlip(display->context, (u8)display->current);
  rsxFlushBuffer(display->context);
  gcmSetWaitFlip(display->context);

  display->current ^= 1;
  display->frame_count++;
}

void pocket_ps3_display_fill(pocket_ps3_display *display, uint32_t xrgb) {
  if (!display || !display->initialized) return;
  u32 *fb = display->fb_ptr[display->current];
  u32 total = display->width * display->height;
  for (u32 i = 0; i < total; i++) fb[i] = xrgb;
  if (display->frame_count > 0) wait_flip();
  gcmSetFlip(display->context, (u8)display->current);
  rsxFlushBuffer(display->context);
  gcmSetWaitFlip(display->context);
  display->current ^= 1;
  display->frame_count++;
}

void pocket_ps3_display_shutdown(pocket_ps3_display *display) {
  if (!display) return;
  if (display->initialized && display->context) {
    rsxFinish(display->context, 1);
  }
  free(display->host_addr);
  memset(display, 0, sizeof *display);
}
