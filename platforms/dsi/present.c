/* BGRA to the DS's 15-bit pixels. The fast path converts two pixels per 32-bit
 * word and needs word-aligned buffers and an even width; anything else takes the
 * per-pixel path, which computes the same values. */
#include "present.h"
#include <stdbool.h>
#include <stddef.h>

/* A little-endian BGRA word as an opaque 15-bit pixel: bits 0..4 red, 5..9 green,
 * 10..14 blue, bit 15 set. Each channel keeps its top five bits. */
static inline uint32_t rgb15_from_bgra(uint32_t v) {
  return ((v >> 19) & 0x1fu) | ((v >> 6) & 0x3e0u) | ((v << 7) & 0x7c00u) | 0x8000u;
}

static inline uint16_t rgb15_from_bytes(const uint8_t *p) {
  return (uint16_t)((p[2] >> 3) | ((p[1] >> 3) << 5) | ((p[0] >> 3) << 10) | 0x8000u);
}

static int32_t clamp_to(int32_t value, uint32_t limit) {
  if (value < 0) return 0;
  return (uint32_t)value > limit ? (int32_t)limit : value;
}

POCKET_DSI_FAST void pocket_dsi_present(uint16_t *screen, const uint8_t *bgra,
  uint32_t stride, uint32_t width, uint32_t height, const int32_t rect[4]) {
  if (!screen || !bgra || !rect) return;
  int32_t x0 = clamp_to(rect[0], width), y0 = clamp_to(rect[1], height);
  int32_t x1 = clamp_to(rect[2], width), y1 = clamp_to(rect[3], height);
  if (x0 >= x1 || y0 >= y1) return;
  bool aligned = !(((uintptr_t)bgra | (uintptr_t)screen | stride) & 3) && !(width & 1);
  if (!aligned) {
    for (int32_t y = y0; y < y1; y++)
      for (int32_t x = x0; x < x1; x++)
        screen[(size_t)y * width + (size_t)x] = rgb15_from_bytes(bgra + (size_t)y * stride + (size_t)x * 4);
    return;
  }
  /* Whole words: the rectangle's columns widen to even bounds. */
  x0 &= ~1;
  x1 = (x1 + 1) & ~1;
  if (x1 > (int32_t)width) x1 = (int32_t)width;
  for (int32_t y = y0; y < y1; y++) {
    const uint32_t *src = (const uint32_t *)(bgra + (size_t)y * stride);
    uint32_t *dst = (uint32_t *)(screen + (size_t)y * width);
    for (int32_t x = x0; x < x1; x += 2)
      dst[x >> 1] = rgb15_from_bgra(src[x]) | (rgb15_from_bgra(src[x + 1]) << 16);
  }
}
