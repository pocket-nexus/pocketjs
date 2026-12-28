/* Shared PPU <-> Cell SPU protocol (16/128-byte aligned, big-endian). */
#pragma once
#include <stdint.h>

#define POCKET_SPU_WORKERS      6u
#define POCKET_SPU_MAX_BALLS    12u
#define POCKET_SPU_MAX_GRID     40u
#define POCKET_SPU_STOP_SEQ     0xFFFFFFFFu

enum {
  SPU_OP_MARCHING_CUBES = 1u,
  SPU_OP_PARTICLE_SIM   = 2u,
};

typedef struct __attribute__((aligned(16))) {
  float px, py, pz;
  float nx, ny, nz;
  float u, v;
  float r, g, b, a;
  float tx, ty, tz, tw;
} SpuVertex; /* Exact 64-byte match with Rsx3dVertex! */

typedef struct __attribute__((aligned(16))) {
  float x, y, z, r2;
} SpuMetaball;

typedef struct __attribute__((aligned(128))) {
  uint32_t grid_n;
  uint32_t ball_count;
  float bounds_min;
  float bounds_step;
  float iso_level;
  float time;
  uint32_t color_mode; /* 0=liquid mercury, 1=molten gold, 2=iridescent plasma */
  uint32_t pad0;
  SpuMetaball balls[POCKET_SPU_MAX_BALLS];
  uint32_t pad_tail[8];
} SpuMcParams; /* 256 bytes */

typedef struct __attribute__((aligned(16))) {
  float angle;
  float radius;
  float height;
  float speed;
  float arm_phase;
  float size;
  float temp;
  float seed;
} SpuParticleSeed; /* 32 bytes */

typedef struct __attribute__((aligned(128))) {
  uint32_t op;
  uint32_t seq;
  uint32_t done_seq;
  uint32_t out_count;
  uint32_t slice_start;
  uint32_t slice_end;
  uint32_t max_out_verts;
  uint32_t flags;
  uint64_t params_ea;
  uint64_t out_ea;
  float f0, f1, f2, f3;
  float f4, f5, f6, f7;
  uint32_t pad[12];
} SpuJobSlot; /* Exact 128-byte Cell cache line */

_Static_assert(sizeof(SpuVertex) == 64, "SpuVertex must be 64 bytes");
_Static_assert(sizeof(SpuMcParams) == 256, "SpuMcParams must be 256 bytes");
_Static_assert(sizeof(SpuParticleSeed) == 32, "SpuParticleSeed must be 32 bytes");
_Static_assert(sizeof(SpuJobSlot) == 128, "SpuJobSlot must be 128 bytes");
