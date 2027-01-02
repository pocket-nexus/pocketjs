/* Per-frame timing for the DSi host. Every phase is measured with the ARM9
 * cpu timer (cpuGetTiming, at the bus clock). Every PROFILE_WINDOW frames the
 * bottom screen shows each phase's average as a bar with its milliseconds, and
 * the loop rate in frames per second. */
#include "profile.h"

#ifdef POCKET_PROFILE
#include <nds.h>

#define PROFILE_WINDOW 30
#define BAR_US_PER_PIXEL 250
#define SCREEN_W 256
#define SCREEN_H 192

static const uint8_t DIGIT[11][5] = {
  {7, 5, 5, 5, 7}, {2, 6, 2, 2, 7}, {7, 1, 7, 4, 7}, {7, 1, 7, 1, 7}, {5, 5, 7, 1, 1},
  {7, 4, 7, 1, 7}, {7, 4, 7, 5, 7}, {7, 1, 1, 1, 1}, {7, 5, 7, 5, 7}, {7, 5, 7, 1, 7},
  {0, 0, 0, 0, 2}};
#define DOT 10

static const uint16_t PHASE_COLOR[PROFILE_PHASES] = {
  RGB15(8, 8, 12), RGB15(31, 31, 0), RGB15(0, 31, 0), RGB15(31, 0, 31), RGB15(0, 20, 31)};

static uint32_t last;
static uint32_t window_start;
static uint32_t sum[PROFILE_PHASES];
static uint32_t frames;
static uint32_t damage_sum;

static void glyph(uint16_t *screen, int x, int y, int glyph_index, int scale, uint16_t color) {
  for (int r = 0; r < 5; r++)
    for (int c = 0; c < 3; c++)
      if ((DIGIT[glyph_index][r] >> (2 - c)) & 1)
        for (int dy = 0; dy < scale; dy++)
          for (int dx = 0; dx < scale; dx++) {
            int px = x + c * scale + dx, py = y + r * scale + dy;
            if (px >= 0 && px < SCREEN_W && py >= 0 && py < SCREEN_H) screen[py * SCREEN_W + px] = color;
          }
}

/* Draws value (tenths of a unit) as digits with one decimal point. */
static void number(uint16_t *screen, int x, int y, uint32_t tenths, uint16_t color) {
  int digits[6], count = 0;
  do { digits[count++] = (int)(tenths % 10); tenths /= 10; } while (tenths && count < 6);
  if (count < 2) digits[count++] = 0;
  int cx = x;
  for (int i = count - 1; i >= 0; i--) {
    if (i == 0) {
      glyph(screen, cx, y, DOT, 2, color);
      cx += 4;
    }
    glyph(screen, cx, y, digits[i], 2, color);
    cx += 8;
  }
}

void profile_start(void) {
  cpuStartTiming(0);
  last = cpuGetTiming();
  window_start = last;
}

void profile_split(int phase) {
  uint32_t now = cpuGetTiming();
  sum[phase] += now - last;
  last = now;
}

void profile_damage(uint32_t pixels) {
  damage_sum += pixels;
}

void profile_frame(uint16_t *bottom) {
  frames += 1;
  if (frames < PROFILE_WINDOW) return;

  uint32_t now = cpuGetTiming();
  uint32_t elapsed_us = timerTicks2usec(now - window_start);
  uint32_t fps_tenths = elapsed_us ? (uint32_t)(((uint64_t)PROFILE_WINDOW * 10000000u) / elapsed_us) : 0;

  for (int i = 0; i < SCREEN_W * SCREEN_H; i++) bottom[i] = RGB15(2, 2, 6) | BIT(15);
  number(bottom, 8, 6, fps_tenths, RGB15(31, 31, 31));

  uint32_t total_us = 0;
  for (int i = 0; i < PROFILE_PHASES; i++) {
    uint32_t avg_us = timerTicks2usec(sum[i] / PROFILE_WINDOW);
    total_us += avg_us;
    int y = 34 + i * 26;
    uint32_t length = avg_us / BAR_US_PER_PIXEL;
    if (length > 160) length = 160;
    for (int dy = 0; dy < 12; dy++)
      for (uint32_t dx = 0; dx < length; dx++)
        bottom[(y + dy) * SCREEN_W + 8 + dx] = PHASE_COLOR[i] | BIT(15);
    number(bottom, 186, y + 2, (avg_us + 50) / 100, PHASE_COLOR[i] | BIT(15));
    sum[i] = 0;
  }
  number(bottom, 8, 34 + PROFILE_PHASES * 26, (total_us + 50) / 100, RGB15(31, 31, 31) | BIT(15));
  number(bottom, 8, 34 + PROFILE_PHASES * 26 + 20, (damage_sum / PROFILE_WINDOW) * 10, RGB15(31, 0, 0) | BIT(15));

  frames = 0;
  damage_sum = 0;
  window_start = cpuGetTiming();
  last = window_start;
}
#endif
