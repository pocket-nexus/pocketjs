#ifndef POCKET_DSI_PROFILE_H
#define POCKET_DSI_PROFILE_H
#include <stdint.h>

/* Frame phases, in loop order. PROFILE=1 builds show them on the bottom screen. */
enum {
  PROFILE_WAIT,
  PROFILE_INPUT,
  PROFILE_TICK,
  PROFILE_RENDER,
  PROFILE_PRESENT,
  PROFILE_PHASES
};

#ifdef POCKET_PROFILE
void profile_start(void);
void profile_split(int phase);
void profile_frame(uint16_t *bottom);
void profile_damage(uint32_t pixels);
#else
#define profile_start() ((void)0)
#define profile_split(phase) ((void)0)
#define profile_frame(bottom) ((void)0)
#define profile_damage(pixels) ((void)0)
#endif

#endif
