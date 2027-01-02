#ifndef POCKET_DSI_PRESENT_H
#define POCKET_DSI_PRESENT_H
#include <stdint.h>

/* The device runs present from ITCM: it copies every frame, and its code would
 * otherwise be fetched from main RAM. Host builds get a plain function. */
#ifdef __NDS__
#define POCKET_DSI_FAST __attribute__((section(".itcm"), noinline))
#else
#define POCKET_DSI_FAST
#endif

/* Copies the changed rectangle rect = {x0, y0, x1, y1} of a top-left BGRA frame
 * (stride bytes per row, width by height pixels) into 15-bit screen pixels, which
 * have width pixels per row. The rectangle is clamped to the frame. Pixels outside
 * it are left untouched, so the screen keeps the previous frame there. */
POCKET_DSI_FAST void pocket_dsi_present(uint16_t *screen, const uint8_t *bgra,
  uint32_t stride, uint32_t width, uint32_t height, const int32_t rect[4]);

#endif
