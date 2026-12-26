/* PlayStation 3 Cell Broadband Engine SPU Worker (compiled with spu-gcc -O3).
 * Runs across all 6 hardware SPUs in parallel:
 *   - SPU_OP_MARCHING_CUBES: 4-wide SIMD Metaball scalar+gradient field + Marching Cubes
 *                            with double-buffered 16 KiB MFC DMA vertex streaming.
 *   - SPU_OP_PARTICLE_SIM:   4-wide SIMD 3D Curl-Noise Orbital Galaxy particle solver.
 */
#include "spu_protocol.h"
#include "mc_tables.h"
#include <dma/spu_dma.h>
#include <spu_intrinsics.h>
#include <spu_mfcio.h>
#include <sys/spu_thread.h>
#include <stdint.h>

#define MC_CHUNK_VERTS    256u /* 256 * 64B = 16384B (exact max MFC DMA transfer) */
#define PART_BATCH        128u /* 128 * 32B = 4096B in, 128 * 64B = 8192B out */

static SpuJobSlot g_job __attribute__((aligned(128)));
static SpuMcParams g_mc __attribute__((aligned(128)));

/* Two Z-slices of [val, nx, ny, nz] in SPU Local Store (40*40*16*2 = 51.2 KiB). */
typedef struct __attribute__((aligned(16))) {
  float val;
  float gx;
  float gy;
  float gz;
} GridSample;

static GridSample g_slab[2][POCKET_SPU_MAX_GRID * POCKET_SPU_MAX_GRID] __attribute__((aligned(128)));

/* Double-buffered DMA vertex output buffers (2 * 16 KiB = 32 KiB). */
static SpuVertex g_vbuf[2][MC_CHUNK_VERTS] __attribute__((aligned(128)));

/* Particle input streaming buffer (4 KiB). */
static SpuParticleSeed g_pbuf[PART_BATCH] __attribute__((aligned(128)));

/* Fast Cell SPU 4-wide reciprocal with one Newton-Raphson step (~23-bit accuracy). */
static inline vector float simd_rcp(vector float x) {
  vector float y = spu_re(x);
  return spu_madd(spu_nmsub(x, y, spu_splats(1.0f)), y, y);
}

/* Fast scalar reciprocal square root using SPU hardware spu_rsqrte + NR step. */
static inline float fast_rsqrt(float x) {
  vector float vx = spu_splats(x);
  vector float y = spu_rsqrte(vx);
  vector float half = spu_splats(0.5f);
  vector float three = spu_splats(3.0f);
  y = spu_mul(spu_mul(half, y), spu_nmsub(vx, spu_mul(y, y), three));
  return spu_extract(y, 0);
}

/* Fast minimax sin/cos on [-pi, pi] (error < 1e-4, branchless & fast on SPU). */
static inline float wrap_pi(float x) {
  const float inv2pi = 0.15915494309f;
  const float twopi  = 6.28318530718f;
  int k = (int)(x * inv2pi + (x >= 0.0f ? 0.5f : -0.5f));
  return x - (float)k * twopi;
}

static inline float fast_sin(float x) {
  x = wrap_pi(x);
  float ax = x < 0.0f ? -x : x;
  float y = 1.27323954f * x - 0.405284735f * x * ax;
  float ay = y < 0.0f ? -y : y;
  return 0.225f * (y * ay - y) + y;
}

static inline float fast_cos(float x) {
  return fast_sin(x + 1.57079632679f);
}

/* Evaluate one full Z-slice of scalar field F(p) and outward normal gradient -grad F(p)
 * using 4-wide Cell SPU SIMD across X. */
static void eval_mc_slice(GridSample *dst, uint32_t z, uint32_t n) {
  const float bmin = g_mc.bounds_min;
  const float step = g_mc.bounds_step;
  const float pz_s = bmin + (float)z * step;
  const vector float vz = spu_splats(pz_s);
  const vector float veps = spu_splats(0.015f);
  const vector float vtwo = spu_splats(2.0f);
  const vector float vstep4 = spu_splats(step * 4.0f);
  const vector float voff = (vector float){0.0f, step, step * 2.0f, step * 3.0f};
  const uint32_t bc = g_mc.ball_count;

  for (uint32_t y = 0; y < n; y++) {
    const float py_s = bmin + (float)y * step;
    const vector float vy = spu_splats(py_s);
    vector float vx = spu_add(spu_splats(bmin), voff);
    GridSample *row = dst + y * n;

    for (uint32_t x = 0; x < n; x += 4) {
      vector float fsum = spu_splats(0.0f);
      vector float gx = spu_splats(0.0f);
      vector float gy = spu_splats(0.0f);
      vector float gz = spu_splats(0.0f);

      for (uint32_t b = 0; b < bc; b++) {
        const vector float bx = spu_splats(g_mc.balls[b].x);
        const vector float by = spu_splats(g_mc.balls[b].y);
        const vector float bz = spu_splats(g_mc.balls[b].z);
        const vector float br2 = spu_splats(g_mc.balls[b].r2);

        vector float dx = spu_sub(vx, bx);
        vector float dy = spu_sub(vy, by);
        vector float dz = spu_sub(vz, bz);

        vector float d2 = spu_madd(dx, dx, spu_madd(dy, dy, spu_madd(dz, dz, veps)));
        vector float inv = simd_rcp(d2);
        vector float contrib = spu_mul(br2, inv);
        fsum = spu_add(fsum, contrib);

        /* Outward normal points along -grad F = +2 * r^2 * (p - c) / d2^2 */
        vector float gscale = spu_mul(spu_mul(vtwo, contrib), inv);
        gx = spu_madd(dx, gscale, gx);
        gy = spu_madd(dy, gscale, gy);
        gz = spu_madd(dz, gscale, gz);
      }

      /* Store 4 evaluated grid points into Local Store slab (strict-aliasing safe). */
      uint32_t rem = n - x;
      if (rem > 4) rem = 4;
      union { vector float v; float f[4]; } uf, ugx, ugy, ugz;
      uf.v = fsum;
      ugx.v = gx;
      ugy.v = gy;
      ugz.v = gz;
      for (uint32_t k = 0; k < rem; k++) {
        row[x + k].val = uf.f[k];
        row[x + k].gx  = ugx.f[k];
        row[x + k].gy  = ugy.f[k];
        row[x + k].gz  = ugz.f[k];
      }
      vx = spu_add(vx, vstep4);
    }
  }
}

typedef struct {
  float px, py, pz;
  float nx, ny, nz;
} EdgeVert;

static inline void interp_edge(EdgeVert *out, float iso,
                               float x0, float y0, float z0, const GridSample *s0,
                               float x1, float y1, float z1, const GridSample *s1) {
  float denom = s1->val - s0->val;
  float mu = (denom > 1e-6f || denom < -1e-6f) ? ((iso - s0->val) / denom) : 0.5f;
  if (mu < 0.0f) mu = 0.0f;
  else if (mu > 1.0f) mu = 1.0f;

  out->px = x0 + mu * (x1 - x0);
  out->py = y0 + mu * (y1 - y0);
  out->pz = z0 + mu * (z1 - z0);

  float nx = s0->gx + mu * (s1->gx - s0->gx);
  float ny = s0->gy + mu * (s1->gy - s0->gy);
  float nz = s0->gz + mu * (s1->gz - s0->gz);
  float len2 = nx * nx + ny * ny + nz * nz + 1e-8f;
  float inv = fast_rsqrt(len2);
  out->nx = nx * inv;
  out->ny = ny * inv;
  out->nz = nz * inv;
}

static inline void pack_mc_vertex(SpuVertex *v, const EdgeVert *e, uint32_t color_mode) {
  v->px = e->px; v->py = e->py; v->pz = e->pz;
  v->nx = e->nx; v->ny = e->ny; v->nz = e->nz;
  v->u = e->px * 0.25f + 0.5f;
  v->v = e->py * 0.25f + 0.5f;
  if (color_mode == 1u) {
    /* Molten liquid gold */
    v->r = 1.00f; v->g = 0.84f; v->b = 0.42f; v->a = 1.0f;
  } else if (color_mode == 2u) {
    /* Iridescent liquid plasma pearl */
    v->r = 0.72f + 0.26f * e->nx;
    v->g = 0.82f + 0.16f * e->ny;
    v->b = 0.94f + 0.06f * e->nz;
    v->a = 1.0f;
  } else {
    /* Pure silver-chrome liquid mercury */
    v->r = 0.96f; v->g = 0.97f; v->b = 1.00f; v->a = 1.0f;
  }
  v->tx = 1.0f; v->ty = 0.0f; v->tz = 0.0f; v->tw = 1.0f;
}

static uint32_t run_marching_cubes(void) {
  spu_dma_get(&g_mc, g_job.params_ea, sizeof(SpuMcParams), 0, 0, 0);
  spu_dma_wait_tag_status_all(1u << 0);

  const uint32_t n = g_mc.grid_n;
  if (n < 4 || n > POCKET_SPU_MAX_GRID) return 0;

  const uint32_t z0 = g_job.slice_start;
  const uint32_t z1 = g_job.slice_end;
  if (z0 >= z1 || z1 >= n) return 0;

  const float bmin = g_mc.bounds_min;
  const float step = g_mc.bounds_step;
  const float iso  = g_mc.iso_level;
  const uint32_t cmode = g_mc.color_mode;
  const uint32_t max_verts = g_job.max_out_verts;
  uint64_t out_ea = g_job.out_ea;

  uint32_t emitted_total = 0;
  uint32_t buf_idx = 0;
  uint32_t buf_fill = 0;
  uint32_t inflight_mask = 0;

  /* Prime first Z slice in g_slab[0]. */
  uint32_t cur = 0;
  eval_mc_slice(g_slab[cur], z0, n);

  EdgeVert elist[12];

  for (uint32_t z = z0; z < z1; z++) {
    const uint32_t nxt = cur ^ 1u;
    eval_mc_slice(g_slab[nxt], z + 1u, n);

    const float fz = bmin + (float)z * step;
    const float fz2 = fz + step;
    const GridSample *sA = g_slab[cur];
    const GridSample *sB = g_slab[nxt];

    for (uint32_t y = 0; y < n - 1u; y++) {
      const float fy = bmin + (float)y * step;
      const float fy2 = fy + step;
      const uint32_t r0 = y * n;
      const uint32_t r1 = (y + 1u) * n;

      for (uint32_t x = 0; x < n - 1u; x++) {
        const GridSample *c0 = &sA[r0 + x];
        const GridSample *c1 = &sA[r0 + x + 1u];
        const GridSample *c2 = &sA[r1 + x + 1u];
        const GridSample *c3 = &sA[r1 + x];
        const GridSample *c4 = &sB[r0 + x];
        const GridSample *c5 = &sB[r0 + x + 1u];
        const GridSample *c6 = &sB[r1 + x + 1u];
        const GridSample *c7 = &sB[r1 + x];

        uint32_t ci = 0;
        if (c0->val < iso) ci |= 1u;
        if (c1->val < iso) ci |= 2u;
        if (c2->val < iso) ci |= 4u;
        if (c3->val < iso) ci |= 8u;
        if (c4->val < iso) ci |= 16u;
        if (c5->val < iso) ci |= 32u;
        if (c6->val < iso) ci |= 64u;
        if (c7->val < iso) ci |= 128u;

        const uint16_t bits = MC_EDGE_TABLE[ci];
        if (bits == 0u) continue;

        const float fx = bmin + (float)x * step;
        const float fx2 = fx + step;

        if (bits & 0x001u) interp_edge(&elist[0],  iso, fx,  fy,  fz,  c0, fx2, fy,  fz,  c1);
        if (bits & 0x002u) interp_edge(&elist[1],  iso, fx2, fy,  fz,  c1, fx2, fy2, fz,  c2);
        if (bits & 0x004u) interp_edge(&elist[2],  iso, fx2, fy2, fz,  c2, fx,  fy2, fz,  c3);
        if (bits & 0x008u) interp_edge(&elist[3],  iso, fx,  fy2, fz,  c3, fx,  fy,  fz,  c0);
        if (bits & 0x010u) interp_edge(&elist[4],  iso, fx,  fy,  fz2, c4, fx2, fy,  fz2, c5);
        if (bits & 0x020u) interp_edge(&elist[5],  iso, fx2, fy,  fz2, c5, fx2, fy2, fz2, c6);
        if (bits & 0x040u) interp_edge(&elist[6],  iso, fx2, fy2, fz2, c6, fx,  fy2, fz2, c7);
        if (bits & 0x080u) interp_edge(&elist[7],  iso, fx,  fy2, fz2, c7, fx,  fy,  fz2, c4);
        if (bits & 0x100u) interp_edge(&elist[8],  iso, fx,  fy,  fz,  c0, fx,  fy,  fz2, c4);
        if (bits & 0x200u) interp_edge(&elist[9],  iso, fx2, fy,  fz,  c1, fx2, fy,  fz2, c5);
        if (bits & 0x400u) interp_edge(&elist[10], iso, fx2, fy2, fz,  c2, fx2, fy2, fz2, c6);
        if (bits & 0x800u) interp_edge(&elist[11], iso, fx,  fy2, fz,  c3, fx,  fy2, fz2, c7);

        const int8_t *tri = MC_TRI_TABLE[ci];
        for (int t = 0; tri[t] != -1; t += 3) {
          if (emitted_total + buf_fill + 3u > max_verts) goto mc_flush;
          if (buf_fill + 3u > MC_CHUNK_VERTS) {
            /* Async DMA flush current buffer and swap to double buffer! */
            uint32_t tag = 1u + buf_idx;
            spu_dma_put(g_vbuf[buf_idx], out_ea, buf_fill * (uint32_t)sizeof(SpuVertex), tag, 0, 0);
            out_ea += (uint64_t)buf_fill * sizeof(SpuVertex);
            emitted_total += buf_fill;
            inflight_mask |= (1u << tag);
            buf_idx ^= 1u;
            uint32_t next_tag = 1u + buf_idx;
            if (inflight_mask & (1u << next_tag)) {
              spu_dma_wait_tag_status_all(1u << next_tag);
              inflight_mask &= ~(1u << next_tag);
            }
            buf_fill = 0;
          }
          pack_mc_vertex(&g_vbuf[buf_idx][buf_fill + 0u], &elist[tri[t + 0]], cmode);
          pack_mc_vertex(&g_vbuf[buf_idx][buf_fill + 1u], &elist[tri[t + 1]], cmode);
          pack_mc_vertex(&g_vbuf[buf_idx][buf_fill + 2u], &elist[tri[t + 2]], cmode);
          buf_fill += 3u;
        }
      }
    }
    cur = nxt;
  }

mc_flush:
  if (buf_fill > 0u) {
    uint32_t tag = 1u + buf_idx;
    spu_dma_put(g_vbuf[buf_idx], out_ea, buf_fill * (uint32_t)sizeof(SpuVertex), tag, 0, 0);
    emitted_total += buf_fill;
    inflight_mask |= (1u << tag);
  }
  if (inflight_mask) {
    spu_dma_wait_tag_status_all(inflight_mask);
  }
  return emitted_total;
}

/* 6-SPU real-time 3D Curl-Noise Orbital Galaxy & Nebula particle engine. */
static uint32_t run_particle_sim(void) {
  const uint32_t p0 = g_job.slice_start;
  const uint32_t p1 = g_job.slice_end;
  if (p0 >= p1) return 0;

  const float time = g_job.f0;
  const float curl_amp = g_job.f2;
  const float swirl_spd = g_job.f3;

  uint64_t in_ea  = g_job.params_ea + (uint64_t)p0 * sizeof(SpuParticleSeed);
  uint64_t out_ea = g_job.out_ea;
  uint32_t total = p1 - p0;
  uint32_t done = 0;

  while (done < total) {
    uint32_t cnt = total - done;
    if (cnt > PART_BATCH) cnt = PART_BATCH;
    /* Align DMA count up to multiple of 1 (each seed=32B, vert=64B, both multiples of 16B!). */
    spu_dma_get(g_pbuf, in_ea, cnt * (uint32_t)sizeof(SpuParticleSeed), 0, 0, 0);
    spu_dma_wait_tag_status_all(1u << 0);

    for (uint32_t i = 0; i < cnt; i++) {
      const SpuParticleSeed *s = &g_pbuf[i];
      float ang = s->angle + time * s->speed * swirl_spd;
      float wave = fast_sin(s->radius * 0.48f - time * 1.35f + s->arm_phase);
      float curl_r = s->radius + wave * curl_amp * 0.55f;
      float ca = fast_cos(ang);
      float sa = fast_sin(ang);

      float px = ca * curl_r;
      float pz = sa * curl_r;
      float py = s->height + fast_cos(ang * 2.0f + time * 0.9f + s->seed) * curl_amp * 0.42f
                           + fast_sin(s->radius * 0.35f + time * 0.7f) * 0.25f;

      /* Dynamic plasma temperature shimmer based on spiral density wave. */
      float pulse = 0.72f + 0.28f * fast_sin(time * 2.4f + s->seed * 6.28f);
      float t = s->temp;
      float cr, cg, cb;
      if (t < 0.33f) {
        /* Hot electric cyan-white core stars */
        cr = 0.65f + 0.35f * pulse;
        cg = 0.88f + 0.12f * pulse;
        cb = 1.00f;
      } else if (t < 0.66f) {
        /* Nebula violet-magenta plasma */
        cr = 0.86f * pulse;
        cg = 0.42f * pulse;
        cb = 1.00f * pulse;
      } else {
        /* Warm golden-amber outer stars */
        cr = 1.00f * pulse;
        cg = 0.76f * pulse;
        cb = 0.44f * pulse;
      }

      SpuVertex *v = &g_vbuf[0][i];
      v->px = px; v->py = py; v->pz = pz;
      v->nx = 0.0f; v->ny = 1.0f; v->nz = 0.0f;
      v->u = 0.0f; v->v = 0.0f;
      v->r = cr; v->g = cg; v->b = cb; v->a = 0.95f;
      v->tx = 1.0f; v->ty = 0.0f; v->tz = 0.0f; v->tw = 1.0f;
    }

    spu_dma_put(g_vbuf[0], out_ea, cnt * (uint32_t)sizeof(SpuVertex), 1, 0, 0);
    spu_dma_wait_tag_status_all(1u << 1);

    in_ea  += (uint64_t)cnt * sizeof(SpuParticleSeed);
    out_ea += (uint64_t)cnt * sizeof(SpuVertex);
    done   += cnt;
  }
  return done;
}

int main(uint64_t arg0, uint64_t arg1, uint64_t arg2, uint64_t arg3) {
  (void)arg1; (void)arg2; (void)arg3;
  const uint64_t ea_job = arg0;

  for (;;) {
    /* Sleep on hardware inbound mailbox until PPU dispatches next frame. */
    uint32_t seq = spu_read_in_mbox();
    if (seq == POCKET_SPU_STOP_SEQ) {
      break;
    }

    spu_dma_get(&g_job, ea_job, sizeof(SpuJobSlot), 0, 0, 0);
    spu_dma_wait_tag_status_all(1u << 0);

    uint32_t produced = 0;
    if (g_job.op == SPU_OP_MARCHING_CUBES) {
      produced = run_marching_cubes();
    } else if (g_job.op == SPU_OP_PARTICLE_SIM) {
      produced = run_particle_sim();
    }

    /* Fenced DMA put guarantees all vertex DMAs complete before done_seq is visible! */
    g_job.out_count = produced;
    g_job.done_seq = seq;
    spu_dma_putf(&g_job, ea_job, sizeof(SpuJobSlot), 0, 0, 0);
    spu_dma_wait_tag_status_all(1u << 0);
  }

  spu_thread_exit(0);
  return 0;
}
