/* PlayStation 3 6-SPU Cell Heterogeneous Compute Pool (PPU Host Controller). */
#include "spu_engine.h"
#include "spu_protocol.h"
#include <lv2/spu.h>
#include <malloc.h>
#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/spu.h>
#include <sys/systime.h>
#include <unistd.h>

#define SPU_SLICE_MAX_VERTS  10000u /* 6 * 10000 = 60000 max verts (20000 tris) */
#define SPU_MAX_PARTICLES    16384u

static inline void ppu_sync(void) {
  __asm__ volatile("sync" ::: "memory");
}

static uint64_t spu_now_us(void) {
  u64 sec = 0, nsec = 0;
  sysGetCurrentTime(&sec, &nsec);
  return (uint64_t)sec * 1000000ull + (uint64_t)(nsec / 1000ull);
}

struct pocket_spu {
  sysSpuImage image;
  bool image_loaded;
  sys_spu_group_t group;
  bool group_created;
  bool group_started;
  sys_spu_thread_t threads[POCKET_SPU_WORKERS];
  uint32_t active_spus;

  volatile SpuJobSlot *jobs;         /* 6 * 128B cache-line aligned */
  SpuMcParams *mc_params;            /* 256B aligned */
  SpuVertex *out_staging;            /* 6 * SPU_SLICE_MAX_VERTS * 64B (~3.84 MB) */
  SpuParticleSeed *particles;        /* SPU_MAX_PARTICLES * 32B (512 KB) */
  uint32_t particle_count;

  uint32_t next_seq;
  PocketSpuStats stats;
};

pocket_spu *pocket_spu_create(const void *spu_elf, size_t spu_elf_size) {
  if (!spu_elf || spu_elf_size == 0) return NULL;
  pocket_spu *s = (pocket_spu *)calloc(1, sizeof *s);
  if (!s) return NULL;

  /* Initialize LV2 for 6 SPU threads (ignore already-initialized status). */
  sysSpuInitialize(POCKET_SPU_WORKERS, 0);

  if (sysSpuImageImport(&s->image, spu_elf, 0) != 0) {
    free(s);
    return NULL;
  }
  s->image_loaded = true;

  s->jobs = (volatile SpuJobSlot *)memalign(128, sizeof(SpuJobSlot) * POCKET_SPU_WORKERS);
  s->mc_params = (SpuMcParams *)memalign(128, sizeof(SpuMcParams));
  s->out_staging = (SpuVertex *)memalign(128, sizeof(SpuVertex) * POCKET_SPU_WORKERS * SPU_SLICE_MAX_VERTS);
  s->particles = (SpuParticleSeed *)memalign(128, sizeof(SpuParticleSeed) * SPU_MAX_PARTICLES);
  if (!s->jobs || !s->mc_params || !s->out_staging || !s->particles) {
    pocket_spu_destroy(s);
    return NULL;
  }
  memset((void *)s->jobs, 0, sizeof(SpuJobSlot) * POCKET_SPU_WORKERS);
  memset(s->mc_params, 0, sizeof(SpuMcParams));

  sysSpuThreadGroupAttribute gattr;
  sysSpuThreadGroupAttributeInitialize(gattr);
  sysSpuThreadGroupAttributeName(gattr, "PocketSPU");
  sysSpuThreadGroupAttributeType(gattr, SPU_THREAD_GROUP_TYPE_NORMAL);

  if (sysSpuThreadGroupCreate(&s->group, POCKET_SPU_WORKERS, 100, &gattr) != 0) {
    pocket_spu_destroy(s);
    return NULL;
  }
  s->group_created = true;

  for (uint32_t i = 0; i < POCKET_SPU_WORKERS; i++) {
    sysSpuThreadAttribute tattr;
    sysSpuThreadAttributeInitialize(tattr);
    sysSpuThreadAttributeName(tattr, "PocketSPUW");
    sysSpuThreadAttributeOption(tattr, SPU_THREAD_ATTR_NONE);

    sysSpuThreadArgument targ;
    sysSpuThreadArgumentInitialize(targ);
    targ.arg0 = (u64)(uintptr_t)&s->jobs[i];
    targ.arg1 = (u64)i;

    if (sysSpuThreadInitialize(&s->threads[i], s->group, i, &s->image, &tattr, &targ) != 0) {
      pocket_spu_destroy(s);
      return NULL;
    }
  }

  if (sysSpuThreadGroupStart(s->group) != 0) {
    pocket_spu_destroy(s);
    return NULL;
  }
  s->group_started = true;
  s->active_spus = POCKET_SPU_WORKERS;
  s->stats.active_spus = POCKET_SPU_WORKERS;
  s->next_seq = 1u;
  return s;
}

void pocket_spu_destroy(pocket_spu *s) {
  if (!s) return;
  if (s->group_started) {
    for (uint32_t i = 0; i < POCKET_SPU_WORKERS; i++) {
      sysSpuThreadWriteMb(s->threads[i], POCKET_SPU_STOP_SEQ);
    }
    u32 cause = 0, status = 0;
    sysSpuThreadGroupJoin(s->group, &cause, &status);
    s->group_started = false;
  }
  if (s->group_created) {
    sysSpuThreadGroupDestroy(s->group);
    s->group_created = false;
  }
  if (s->image_loaded) {
    sysSpuImageClose(&s->image);
    s->image_loaded = false;
  }
  free((void *)s->jobs);
  free(s->mc_params);
  free(s->out_staging);
  free(s->particles);
  free(s);
}

static void dispatch_and_wait(pocket_spu *s, uint32_t active_mask, uint32_t seq) {
  ppu_sync();
  for (uint32_t i = 0; i < s->active_spus; i++) {
    if (active_mask & (1u << i)) {
      sysSpuThreadWriteMb(s->threads[i], seq);
    }
  }
  /* Spin-wait briefly, yielding if needed, until every dispatched SPU completes its fenced DMA. */
  for (uint32_t spin = 0; spin < 2000000u; spin++) {
    bool all_done = true;
    for (uint32_t i = 0; i < s->active_spus; i++) {
      if ((active_mask & (1u << i)) && s->jobs[i].done_seq != seq) {
        all_done = false;
        break;
      }
    }
    if (all_done) break;
    if ((spin & 4095u) == 4095u) usleep(20);
  }
  ppu_sync();
}

uint32_t pocket_spu_marching_cubes(pocket_spu *s,
                                   pocket_rsx3d *rsx3d,
                                   uint32_t geo_id,
                                   uint32_t grid_n,
                                   float bounds_half,
                                   float iso_level,
                                   float time,
                                   uint32_t color_mode,
                                   const float *balls_xyzw,
                                   uint32_t ball_count) {
  if (!s || !s->group_started || !rsx3d || geo_id == 0 || !balls_xyzw || ball_count == 0) return 0;
  if (grid_n < 8u) grid_n = 8u;
  if (grid_n > POCKET_SPU_MAX_GRID) grid_n = POCKET_SPU_MAX_GRID;
  if (ball_count > POCKET_SPU_MAX_BALLS) ball_count = POCKET_SPU_MAX_BALLS;

  uint32_t vb_cap = 0;
  Rsx3dVertex *vb = pocket_rsx3d_map_geometry_vb(rsx3d, geo_id, &vb_cap);
  if (!vb || vb_cap == 0) return 0;

  uint64_t t0 = spu_now_us();

  s->mc_params->grid_n = grid_n;
  s->mc_params->ball_count = ball_count;
  s->mc_params->bounds_min = -bounds_half;
  s->mc_params->bounds_step = (2.0f * bounds_half) / (float)(grid_n - 1u);
  s->mc_params->iso_level = iso_level;
  s->mc_params->time = time;
  s->mc_params->color_mode = color_mode;
  for (uint32_t i = 0; i < ball_count; i++) {
    s->mc_params->balls[i].x  = balls_xyzw[i * 4 + 0];
    s->mc_params->balls[i].y  = balls_xyzw[i * 4 + 1];
    s->mc_params->balls[i].z  = balls_xyzw[i * 4 + 2];
    s->mc_params->balls[i].r2 = balls_xyzw[i * 4 + 3];
  }

  uint32_t seq = s->next_seq++;
  if (seq == 0u || seq == POCKET_SPU_STOP_SEQ) seq = s->next_seq = 1u;

  const uint32_t total_z = grid_n - 1u;
  const uint32_t nspu = s->active_spus;
  uint32_t active_mask = 0;

  for (uint32_t i = 0; i < nspu; i++) {
    uint32_t z0 = (total_z * i) / nspu;
    uint32_t z1 = (total_z * (i + 1u)) / nspu;
    if (z0 >= z1) continue;
    volatile SpuJobSlot *j = &s->jobs[i];
    j->op = SPU_OP_MARCHING_CUBES;
    j->seq = seq;
    j->out_count = 0;
    j->slice_start = z0;
    j->slice_end = z1;
    j->max_out_verts = SPU_SLICE_MAX_VERTS;
    j->params_ea = (uint64_t)(uintptr_t)s->mc_params;
    j->out_ea = (uint64_t)(uintptr_t)(s->out_staging + (size_t)i * SPU_SLICE_MAX_VERTS);
    active_mask |= (1u << i);
  }

  dispatch_and_wait(s, active_mask, seq);

  /* Compact the 6 SPU output slices into the RSX VRAM dynamic vertex buffer. */
  uint32_t total_verts = 0;
  for (uint32_t i = 0; i < nspu; i++) {
    if (!(active_mask & (1u << i))) continue;
    uint32_t cnt = s->jobs[i].out_count;
    if (cnt > SPU_SLICE_MAX_VERTS) cnt = SPU_SLICE_MAX_VERTS;
    if (total_verts + cnt > vb_cap) {
      cnt = ((vb_cap - total_verts) / 3u) * 3u;
    }
    if (cnt > 0u) {
      memcpy(vb + total_verts,
             s->out_staging + (size_t)i * SPU_SLICE_MAX_VERTS,
             (size_t)cnt * sizeof(Rsx3dVertex));
      total_verts += cnt;
    }
  }
  pocket_rsx3d_commit_geometry_vb(rsx3d, geo_id, total_verts);

  uint64_t t1 = spu_now_us();
  s->stats.last_ms = (float)(t1 - t0) / 1000.0f;
  s->stats.last_verts = total_verts;
  s->stats.total_dispatches++;
  static bool logged_mc = false;
  if (!logged_mc) {
    logged_mc = true;
    FILE *fp = fopen("/dev_hdd0/tmp/pocketjs.log", "a");
    if (fp) {
      fprintf(fp, "[SPU-MC] verts=%u ms=%.2f seq=%u done=[%u,%u,%u,%u,%u,%u] cnt=[%u,%u,%u,%u,%u,%u]\n",
              total_verts, s->stats.last_ms, seq,
              s->jobs[0].done_seq, s->jobs[1].done_seq, s->jobs[2].done_seq,
              s->jobs[3].done_seq, s->jobs[4].done_seq, s->jobs[5].done_seq,
              s->jobs[0].out_count, s->jobs[1].out_count, s->jobs[2].out_count,
              s->jobs[3].out_count, s->jobs[4].out_count, s->jobs[5].out_count);
      if (total_verts >= 3) {
        fprintf(fp, "[SPU-MC] v0=(%.3f,%.3f,%.3f) n0=(%.3f,%.3f,%.3f) col=(%.2f,%.2f,%.2f)\n",
                vb[0].px, vb[0].py, vb[0].pz, vb[0].nx, vb[0].ny, vb[0].nz, vb[0].r, vb[0].g, vb[0].b);
        fprintf(fp, "[SPU-MC] v1=(%.3f,%.3f,%.3f) v2=(%.3f,%.3f,%.3f)\n",
                vb[1].px, vb[1].py, vb[1].pz, vb[2].px, vb[2].py, vb[2].pz);
      }
      fclose(fp);
    }
  }
  return total_verts;
}

static uint32_t xorshift32(uint32_t *st) {
  uint32_t x = *st;
  x ^= x << 13;
  x ^= x >> 17;
  x ^= x << 5;
  *st = x;
  return x;
}

static float rand01(uint32_t *st) {
  return (float)(xorshift32(st) & 0x00FFFFFFu) / 16777216.0f;
}

bool pocket_spu_init_particles(pocket_spu *s, uint32_t count, float inner_r, float outer_r) {
  if (!s || !s->particles || count == 0) return false;
  if (count > SPU_MAX_PARTICLES) count = SPU_MAX_PARTICLES;

  uint32_t rng = 0x50533355u; /* "PS3U" */
  const float span = outer_r - inner_r;
  const uint32_t nebula_n = (count * 7u) / 8u;
  for (uint32_t i = 0; i < count; i++) {
    SpuParticleSeed *p = &s->particles[i];
    if (i < nebula_n) {
      /* 4-arm swirling fluid spiral nebula around the exoplanet */
      float u = rand01(&rng);
      float r = inner_r + powf(u, 1.25f) * span;
      int arm = (int)(i % 4u);
      float arm_ang = (float)arm * (3.14159265f * 0.5f) + r * 0.44f;
      float spread = (rand01(&rng) - 0.5f) * (0.38f + 0.07f * r);
      float thick = (rand01(&rng) - 0.5f) * (0.55f + 0.14f * r) * rand01(&rng);
      p->angle = arm_ang + spread;
      p->radius = r;
      p->height = thick;
      p->speed = 1.65f / sqrtf(r + 0.85f);
      p->arm_phase = (float)arm * 1.5707963f;
      p->size = 2.5f + rand01(&rng) * 2.5f;
      p->temp = (u < 0.30f) ? (rand01(&rng) * 0.32f) : rand01(&rng);
      p->seed = rand01(&rng);
    } else {
      /* Deep-space 3D spherical starfield backdrop */
      float a = rand01(&rng) * 6.2831853f;
      float elev = (rand01(&rng) - 0.5f) * 2.0f;
      float rr = outer_r * 1.25f + rand01(&rng) * 14.0f;
      float horiz = sqrtf(fmaxf(0.05f, 1.0f - elev * elev));
      p->angle = a;
      p->radius = rr * horiz;
      p->height = rr * elev;
      p->speed = 0.08f;
      p->arm_phase = 0.0f;
      p->size = 2.0f;
      p->temp = rand01(&rng) * 0.32f;
      p->seed = rand01(&rng);
    }
  }
  s->particle_count = count;
  ppu_sync();
  return true;
}

uint32_t pocket_spu_step_particles(pocket_spu *s,
                                   pocket_rsx3d *rsx3d,
                                   uint32_t geo_id,
                                   uint32_t count,
                                   float time,
                                   float curl_amp,
                                   float swirl_speed) {
  if (!s || !s->group_started || !rsx3d || geo_id == 0 || s->particle_count == 0) return 0;
  if (count > s->particle_count) count = s->particle_count;

  uint32_t vb_cap = 0;
  Rsx3dVertex *vb = pocket_rsx3d_map_geometry_vb(rsx3d, geo_id, &vb_cap);
  if (!vb || vb_cap == 0) return 0;
  if (count > vb_cap) count = vb_cap;

  uint64_t t0 = spu_now_us();

  uint32_t seq = s->next_seq++;
  if (seq == 0u || seq == POCKET_SPU_STOP_SEQ) seq = s->next_seq = 1u;

  const uint32_t nspu = s->active_spus;
  uint32_t active_mask = 0;

  for (uint32_t i = 0; i < nspu; i++) {
    uint32_t p0 = (count * i) / nspu;
    uint32_t p1 = (count * (i + 1u)) / nspu;
    if (p0 >= p1) continue;
    volatile SpuJobSlot *j = &s->jobs[i];
    j->op = SPU_OP_PARTICLE_SIM;
    j->seq = seq;
    j->out_count = 0;
    j->slice_start = p0;
    j->slice_end = p1;
    j->max_out_verts = p1 - p0;
    j->params_ea = (uint64_t)(uintptr_t)s->particles;
    j->out_ea = (uint64_t)(uintptr_t)(s->out_staging + (size_t)p0);
    j->f0 = time;
    j->f1 = 0.016f;
    j->f2 = curl_amp;
    j->f3 = swirl_speed;
    active_mask |= (1u << i);
  }

  dispatch_and_wait(s, active_mask, seq);

  memcpy(vb, s->out_staging, (size_t)count * sizeof(Rsx3dVertex));
  pocket_rsx3d_commit_geometry_vb(rsx3d, geo_id, count);

  uint64_t t1 = spu_now_us();
  s->stats.last_ms = (float)(t1 - t0) / 1000.0f;
  s->stats.last_verts = count;
  s->stats.total_dispatches++;
  static bool logged_pt = false;
  if (!logged_pt) {
    logged_pt = true;
    FILE *fp = fopen("/dev_hdd0/tmp/pocketjs.log", "a");
    if (fp) {
      fprintf(fp, "[SPU-PT] verts=%u ms=%.2f seq=%u done=[%u,%u,%u,%u,%u,%u] cnt=[%u,%u,%u,%u,%u,%u]\n",
              count, s->stats.last_ms, seq,
              s->jobs[0].done_seq, s->jobs[1].done_seq, s->jobs[2].done_seq,
              s->jobs[3].done_seq, s->jobs[4].done_seq, s->jobs[5].done_seq,
              s->jobs[0].out_count, s->jobs[1].out_count, s->jobs[2].out_count,
              s->jobs[3].out_count, s->jobs[4].out_count, s->jobs[5].out_count);
      if (count >= 2) {
        fprintf(fp, "[SPU-PT] v0=(%.3f,%.3f,%.3f) col=(%.2f,%.2f,%.2f,%.2f) v1=(%.3f,%.3f,%.3f)\n",
                vb[0].px, vb[0].py, vb[0].pz, vb[0].r, vb[0].g, vb[0].b, vb[0].a,
                vb[1].px, vb[1].py, vb[1].pz);
      }
      fclose(fp);
    }
  }
  return count;
}

void pocket_spu_get_stats(const pocket_spu *s, PocketSpuStats *out) {
  if (!out) return;
  if (!s) { memset(out, 0, sizeof *out); return; }
  *out = s->stats;
}
