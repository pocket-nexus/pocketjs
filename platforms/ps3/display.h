#pragma once
#include <rsx/rsx.h>
#include <stdbool.h>
#include <stdint.h>

typedef struct {
  void *host_addr;
  gcmContextData *context;
  u32 *fb_ptr[2];
  u32 fb_offset[2];
  u32 width;
  u32 height;
  u32 pitch;
  int current;
  u32 frame_count;
  bool initialized;
} pocket_ps3_display;

int pocket_ps3_display_init(pocket_ps3_display *display);
void pocket_ps3_display_present(pocket_ps3_display *display,
                                const uint8_t *bgra,
                                uint32_t src_w,
                                uint32_t src_h,
                                uint32_t src_stride);
void pocket_ps3_display_fill(pocket_ps3_display *display, uint32_t xrgb);
void pocket_ps3_display_shutdown(pocket_ps3_display *display);
