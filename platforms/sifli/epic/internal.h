/* State shared between the executor (device.c), its ring and its engines. */
#pragma once
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#include "chip.h"
#include "pocket/sifli.h"

/* newlib's sys/types.h defines quad as a legacy typedef alias. */
#ifdef quad
#undef quad
#endif

#define EPIC_PALETTE_BYTES 1024u
/* RGB565 with an alpha byte behind it: the format of a decoded stream in SRAM. */
#define EPIC_ARGB8565 16u

/* Engine results. */
#define EPIC_EXEC_OK 0
#define EPIC_EXEC_REJECT 1
#define EPIC_EXEC_ERROR (-1)

typedef struct {
  uint16_t *pixels;
  uint32_t width, height;
} epic_target;

typedef struct {
  bool used;
  uint32_t kind, format;
  const uint8_t *pixels;
  size_t pixel_bytes;
  const uint8_t *palette; /* 1024 bytes for L8 (BGRA) and INDEXED8 (RGBA) */
  uint32_t width, height;
  bool opaque;     /* no texel lets the target through */
  uint32_t layout; /* format of a copy in SRAM and its bytes in full size */
  uint32_t copy_bytes;
} epic_texture;

/* Executor state used by the ring and the engines. */
const epic_target *epic_bound_target(void);
const epic_texture *epic_texture_by_id(uint32_t id);
/* The form of a native texture that a turned or projected drawing of `pixels` pixels
 * reads: a copy in SRAM, or the texture itself. The jobs of the drawing come next. A
 * copy may be `shift` halvings smaller; without `shift` it has full size. NULL for a
 * stream that has no such copy. */
const epic_texture *epic_sram_texture(const epic_texture *texture, uint32_t pixels,
                                      uint32_t *shift);
uint8_t *epic_mask_plane(uint32_t id, size_t *length);
uint16_t *epic_tile_plane(uint32_t id, size_t *length);
/* Number of the command being submitted, from 1 at begin. */
uint32_t epic_command(void);
void epic_profile_transaction(void);
void epic_profile_wait(uint32_t started);
bool epic_rect_in_target(const pocket_epic_rect *rect);

/* The ring of drawings (ring.c). Counts of jobs start at epic_ring_open and
 * wrap. Every wait gives up on an engine that does not answer: it resets the
 * engine, drops the jobs and counts a failure. */
void epic_ring_open(void);
void epic_ring_close(void);
uint32_t epic_ring_pushed(void);
/* Return when the first `count` jobs have completed, or all there are. */
void epic_ring_wait(uint32_t count);
/* Return when the jobs of the first `commands` commands have completed. */
void epic_ring_wait_command(uint32_t commands);
/* epic_ring_wait for the thread that runs callbacks. */
void epic_ring_await(uint32_t count);
uint32_t epic_ring_failures(void);
/* The colors at `palette` may change. The engine is idle. */
void epic_ring_forget_palette(const uint8_t *palette);

/* EPIC engine (epic.c): each command becomes jobs in the ring. */
int epic_hw_fill(const pocket_epic_cmd *cmd);
int epic_hw_gradient(const pocket_epic_cmd *cmd);
int epic_hw_blend(const pocket_epic_cmd *cmd);
int epic_hw_blit(const pocket_epic_cmd *cmd);
#if EPIC_HAS_MATRIX
int epic_hw_quad(const pocket_epic_cmd *cmd);
#endif
int epic_hw_tile_out(const pocket_epic_cmd *cmd);
int epic_hw_tile_in(const pocket_epic_cmd *cmd);
/* Jobs that fill a copy in SRAM. */
void epic_hw_copy(const uint8_t *from, uint8_t *to, uint32_t texels, const uint32_t *palette);
void epic_hw_decode(const epic_texture *texture, uint8_t *to);
void epic_hw_decode_reduced(const epic_texture *texture, uint32_t shift, uint8_t *to);

/* VG Lite engine (vglite.c, SF32LB58 with USING_VGLITE). */
#if EPIC_HAS_VGLITE
bool epic_vglite_open(void);
void epic_vglite_close(void);
bool epic_vglite_ready(void);
void epic_vglite_wait(void);
void epic_vglite_bind(const epic_target *target);
/* A released texture's palette may be reused: drop the cached CLUT. */
void epic_vglite_forget_palette(const uint8_t *palette);
int epic_vglite_blit(const pocket_epic_cmd *cmd, bool quad);
#endif
