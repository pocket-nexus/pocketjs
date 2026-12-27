#ifndef MOCK_3DS_H
#define MOCK_3DS_H
#include <stdbool.h>
#include <stdint.h>
#include <stdlib.h>
typedef uint32_t u32;
typedef enum { GFX_TOP, GFX_BOTTOM } gfxScreen_t;
typedef enum { GFX_LEFT, GFX_RIGHT } gfx3dSide_t;
#define GX_TRANSFER_FLIP_VERT(v) 0
#define GX_TRANSFER_OUT_TILED(v) 0
#define GX_TRANSFER_RAW_COPY(v) 0
#define GX_TRANSFER_IN_FORMAT(v) 0
#define GX_TRANSFER_OUT_FORMAT(v) 0
#define GX_TRANSFER_SCALING(v) 0
#define GX_BUFFER_DIM(w, h) (((w) << 16) | (h))
static unsigned swaps[2], transfers, waits, linear_live;
static unsigned char framebuffer[400 * 240 * 3];
static bool fail_linear, stereo_enabled;
static inline bool gfxIs3D(void) { return stereo_enabled; }
static inline void *linearAlloc(size_t size) {
  if (fail_linear)
    return NULL;
  void *p = malloc(size);
  if (p)
    linear_live++;
  return p;
}
static inline void linearFree(void *p) {
  if (p)
    linear_live--;
  free(p);
}
static struct {
  uintptr_t from, to;
} flushes[8];
static unsigned flush_count;
static inline void GSPGPU_FlushDataCache(void *p, size_t n) {
  unsigned at = flush_count++ % 8;
  flushes[at].from = (uintptr_t)p;
  flushes[at].to = (uintptr_t)p + n;
}
static inline bool was_flushed(const void *p) {
  for (unsigned i = 0; i < 8 && i < flush_count; i++)
    if ((uintptr_t)p >= flushes[i].from && (uintptr_t)p < flushes[i].to)
      return true;
  return false;
}
static inline uint8_t *gfxGetFramebuffer(gfxScreen_t s, gfx3dSide_t side,
                                         uint16_t *w, uint16_t *h) {
  (void)side;
  *w = 240;
  *h = s == GFX_TOP ? 400 : 320;
  return framebuffer;
}
static inline void gfxScreenSwapBuffers(gfxScreen_t s, bool stereo) {
  (void)stereo;
  swaps[s]++;
}
#endif
