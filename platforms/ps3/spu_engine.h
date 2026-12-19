/* PlayStation 3 6-SPU Cell Heterogeneous Compute Pool (PPU Host Controller). */
#pragma once
#include "rsx3d.h"
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

typedef struct pocket_spu pocket_spu;

typedef struct {
  uint32_t active_spus;
  float last_ms;
  uint32_t last_verts;
  uint32_t total_dispatches;
} PocketSpuStats;

pocket_spu *pocket_spu_create(const void *spu_elf, size_t spu_elf_size);
void pocket_spu_destroy(pocket_spu *spu);

/* Dispatch 6 Cell SPUs in parallel to compute a 3D Metaball Marching Cubes mesh
 * with analytical smooth normals and copy directly into an RSX VRAM dynamic geometry. */
uint32_t pocket_spu_marching_cubes(pocket_spu *spu,
                                   pocket_rsx3d *rsx3d,
                                   uint32_t geo_id,
                                   uint32_t grid_n,
                                   float bounds_half,
                                   float iso_level,
                                   float time,
                                   uint32_t color_mode,
                                   const float *balls_xyzw,
                                   uint32_t ball_count);

/* Initialize deterministic orbital galaxy particle seeds (up to 16384 particles). */
bool pocket_spu_init_particles(pocket_spu *spu, uint32_t count, float inner_r, float outer_r);

/* Dispatch 6 Cell SPUs in parallel to simulate all particles and write directly into RSX VRAM. */
uint32_t pocket_spu_step_particles(pocket_spu *spu,
                                   pocket_rsx3d *rsx3d,
                                   uint32_t geo_id,
                                   uint32_t count,
                                   float time,
                                   float curl_amp,
                                   float swirl_speed);

void pocket_spu_get_stats(const pocket_spu *spu, PocketSpuStats *out);
