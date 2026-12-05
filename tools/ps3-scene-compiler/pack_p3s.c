/* Host PS3 Scene Packer (.p3s v1):
 * Reads exported raw geometry + RGBA/HDR textures from compile_scene.py,
 * generates mipmap chains, compresses textures to high-quality RSX Hardware
 * DXT1 / DXT5 (S3TC BC1/BC3) across multiple threads, and writes a native
 * Big-Endian .p3s file ready for direct SATA HDD streaming on PlayStation 3.
 *
 * Build: clang -O3 -pthread -Iplatforms/ps3 tools/ps3-scene-compiler/pack_p3s.c -lm -o .pocket-build/pack_p3s
 */
#include "p3s_format.h"
#include <math.h>
#include <pthread.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

/* Big-endian writers for native Cell PPU / RSX layout. */
static inline uint16_t be16(uint16_t v) { return (uint16_t)((v >> 8) | (v << 8)); }
static inline uint32_t be32(uint32_t v) {
  return ((v & 0x000000FFu) << 24) | ((v & 0x0000FF00u) << 8) |
         ((v & 0x00FF0000u) >> 8)  | ((v & 0xFF000000u) >> 24);
}
static inline float bef32(float f) {
  uint32_t u = 0;
  memcpy(&u, &f, 4);
  u = be32(u);
  float out = 0.0f;
  memcpy(&out, &u, 4);
  return out;
}

static inline uint8_t clamp_u8(int v) {
  return v < 0 ? 0 : (v > 255 ? 255 : (uint8_t)v);
}

static inline uint16_t pack_rgb565(int r, int g, int b) {
  int r5 = (r * 31 + 127) / 255;
  int g6 = (g * 63 + 127) / 255;
  int b5 = (b * 31 + 127) / 255;
  return (uint16_t)((r5 << 11) | (g6 << 5) | b5);
}

static inline void unpack_rgb565(uint16_t c, int *r, int *g, int *b) {
  int r5 = (c >> 11) & 31;
  int g6 = (c >> 5) & 63;
  int b5 = c & 31;
  *r = (r5 << 3) | (r5 >> 2);
  *g = (g6 << 2) | (g6 >> 4);
  *b = (b5 << 3) | (b5 >> 2);
}

/* High-quality fast PCA + least-squares refinement DXT1 color block encoder (8 bytes). */
static void encode_dxt1_block(const uint8_t rgba[64], uint8_t out[8]) {
  int min_r = 255, min_g = 255, min_b = 255;
  int max_r = 0,   max_g = 0,   max_b = 0;
  float mean_r = 0.0f, mean_g = 0.0f, mean_b = 0.0f;

  for (int i = 0; i < 16; i++) {
    int r = rgba[i * 4 + 0], g = rgba[i * 4 + 1], b = rgba[i * 4 + 2];
    if (r < min_r) min_r = r; if (r > max_r) max_r = r;
    if (g < min_g) min_g = g; if (g > max_g) max_g = g;
    if (b < min_b) min_b = b; if (b > max_b) max_b = b;
    mean_r += (float)r; mean_g += (float)g; mean_b += (float)b;
  }
  mean_r *= (1.0f / 16.0f);
  mean_g *= (1.0f / 16.0f);
  mean_b *= (1.0f / 16.0f);

  /* Power iteration for principal covariance axis (captures color diagonal accurately!). */
  float cov[6] = {0};
  for (int i = 0; i < 16; i++) {
    float dr = (float)rgba[i * 4 + 0] - mean_r;
    float dg = (float)rgba[i * 4 + 1] - mean_g;
    float db = (float)rgba[i * 4 + 2] - mean_b;
    cov[0] += dr * dr; cov[1] += dr * dg; cov[2] += dr * db;
    cov[3] += dg * dg; cov[4] += dg * db; cov[5] += db * db;
  }
  float ax = (float)(max_r - min_r), ay = (float)(max_g - min_g), az = (float)(max_b - min_b);
  for (int it = 0; it < 4; it++) {
    float nx = cov[0] * ax + cov[1] * ay + cov[2] * az;
    float ny = cov[1] * ax + cov[3] * ay + cov[4] * az;
    float nz = cov[2] * ax + cov[4] * ay + cov[5] * az;
    float len = sqrtf(nx * nx + ny * ny + nz * nz);
    if (len < 1e-5f) break;
    ax = nx / len; ay = ny / len; az = nz / len;
  }

  float min_proj = 1e30f, max_proj = -1e30f;
  int idx_min = 0, idx_max = 0;
  for (int i = 0; i < 16; i++) {
    float p = ((float)rgba[i * 4 + 0] - mean_r) * ax +
              ((float)rgba[i * 4 + 1] - mean_g) * ay +
              ((float)rgba[i * 4 + 2] - mean_b) * az;
    if (p < min_proj) { min_proj = p; idx_min = i; }
    if (p > max_proj) { max_proj = p; idx_max = i; }
  }

  uint16_t c0 = pack_rgb565(rgba[idx_max * 4 + 0], rgba[idx_max * 4 + 1], rgba[idx_max * 4 + 2]);
  uint16_t c1 = pack_rgb565(rgba[idx_min * 4 + 0], rgba[idx_min * 4 + 1], rgba[idx_min * 4 + 2]);
  if (c0 < c1) { uint16_t t = c0; c0 = c1; c1 = t; }

  uint32_t mask = 0;
  /* 2 rounds of endpoint least-squares refinement for crisp gradients & lightmaps. */
  for (int round = 0; round < 2; round++) {
    int pal[4][3];
    unpack_rgb565(c0, &pal[0][0], &pal[0][1], &pal[0][2]);
    unpack_rgb565(c1, &pal[1][0], &pal[1][1], &pal[1][2]);
    if (c0 > c1) {
      for (int c = 0; c < 3; c++) {
        pal[2][c] = (2 * pal[0][c] + pal[1][c] + 1) / 3;
        pal[3][c] = (pal[0][c] + 2 * pal[1][c] + 1) / 3;
      }
    } else {
      for (int c = 0; c < 3; c++) {
        pal[2][c] = (pal[0][c] + pal[1][c]) / 2;
        pal[3][c] = 0;
      }
    }
    mask = 0;
    static const float w0_tab[4] = {1.0f, 0.0f, 2.0f / 3.0f, 1.0f / 3.0f};
    static const float w1_tab[4] = {0.0f, 1.0f, 1.0f / 3.0f, 2.0f / 3.0f};
    float a00 = 0, a01 = 0, a11 = 0;
    float b0[3] = {0}, b1[3] = {0};

    int n_codes = (c0 > c1) ? 4 : 3;
    for (int i = 0; i < 16; i++) {
      int r = rgba[i * 4 + 0], g = rgba[i * 4 + 1], b = rgba[i * 4 + 2];
      int best = 0;
      int best_d = 0x7FFFFFFF;
      for (int k = 0; k < n_codes; k++) {
        int dr = r - pal[k][0], dg = g - pal[k][1], db = b - pal[k][2];
        int d = dr * dr * 3 + dg * dg * 6 + db * db * 1;
        if (d < best_d) { best_d = d; best = k; }
      }
      mask |= ((uint32_t)best << (i * 2));
      float u = w0_tab[best], v = w1_tab[best];
      a00 += u * u; a01 += u * v; a11 += v * v;
      b0[0] += u * (float)r; b0[1] += u * (float)g; b0[2] += u * (float)b;
      b1[0] += v * (float)r; b1[1] += v * (float)g; b1[2] += v * (float)b;
    }

    if (round == 0 && c0 > c1) {
      float det = a00 * a11 - a01 * a01;
      if (fabsf(det) > 1e-4f) {
        float inv = 1.0f / det;
        int nr0 = clamp_u8((int)lroundf((a11 * b0[0] - a01 * b1[0]) * inv));
        int ng0 = clamp_u8((int)lroundf((a11 * b0[1] - a01 * b1[1]) * inv));
        int nb0 = clamp_u8((int)lroundf((a11 * b0[2] - a01 * b1[2]) * inv));
        int nr1 = clamp_u8((int)lroundf((a00 * b1[0] - a01 * b0[0]) * inv));
        int ng1 = clamp_u8((int)lroundf((a00 * b1[1] - a01 * b0[1]) * inv));
        int nb1 = clamp_u8((int)lroundf((a00 * b1[2] - a01 * b0[2]) * inv));
        uint16_t nc0 = pack_rgb565(nr0, ng0, nb0);
        uint16_t nc1 = pack_rgb565(nr1, ng1, nb1);
        if (nc0 < nc1) { uint16_t t = nc0; nc0 = nc1; nc1 = t; }
        c0 = nc0; c1 = nc1;
      }
    }
  }

  /* Little-endian S3TC block layout (hardware decoded by RSX NV40). */
  out[0] = (uint8_t)(c0 & 0xFF);
  out[1] = (uint8_t)(c0 >> 8);
  out[2] = (uint8_t)(c1 & 0xFF);
  out[3] = (uint8_t)(c1 >> 8);
  out[4] = (uint8_t)(mask & 0xFF);
  out[5] = (uint8_t)((mask >> 8) & 0xFF);
  out[6] = (uint8_t)((mask >> 16) & 0xFF);
  out[7] = (uint8_t)((mask >> 24) & 0xFF);
}

/* DXT5 alpha block encoder (8 bytes, precedes 8-byte color block). */
static void encode_dxt5_alpha(const uint8_t rgba[64], uint8_t out[8]) {
  int a_min = 255, a_max = 0;
  for (int i = 0; i < 16; i++) {
    int a = rgba[i * 4 + 3];
    if (a < a_min) a_min = a;
    if (a > a_max) a_max = a;
  }
  uint8_t a0 = (uint8_t)a_max;
  uint8_t a1 = (uint8_t)a_min;
  int pal[8];
  pal[0] = a0;
  pal[1] = a1;
  if (a0 > a1) {
    for (int k = 1; k <= 6; k++) pal[k + 1] = ((7 - k) * a0 + k * a1 + 3) / 7;
  } else {
    for (int k = 1; k <= 4; k++) pal[k + 1] = ((5 - k) * a0 + k * a1 + 2) / 5;
    pal[6] = 0;
    pal[7] = 255;
  }
  uint64_t bits = 0;
  for (int i = 0; i < 16; i++) {
    int a = rgba[i * 4 + 3];
    int best = 0, best_d = 9999;
    for (int k = 0; k < 8; k++) {
      int d = abs(a - pal[k]);
      if (d < best_d) { best_d = d; best = k; }
    }
    bits |= ((uint64_t)best << (i * 3));
  }
  out[0] = a0;
  out[1] = a1;
  for (int b = 0; b < 6; b++) out[2 + b] = (uint8_t)((bits >> (b * 8)) & 0xFF);
}

static size_t dxt_mip_bytes(int w, int h, bool dxt5) {
  int bx = (w + 3) / 4; if (bx < 1) bx = 1;
  int by = (h + 3) / 4; if (by < 1) by = 1;
  return (size_t)bx * (size_t)by * (dxt5 ? 16u : 8u);
}

static void encode_dxt_level(const uint8_t *rgba, int w, int h, bool dxt5, uint8_t *dst) {
  int bx = (w + 3) / 4; if (bx < 1) bx = 1;
  int by = (h + 3) / 4; if (by < 1) by = 1;
  size_t bsz = dxt5 ? 16u : 8u;
  for (int y = 0; y < by; y++) {
    for (int x = 0; x < bx; x++) {
      uint8_t blk[64];
      for (int py = 0; py < 4; py++) {
        int sy = y * 4 + py; if (sy >= h) sy = h - 1;
        for (int px = 0; px < 4; px++) {
          int sx = x * 4 + px; if (sx >= w) sx = w - 1;
          const uint8_t *p = rgba + ((size_t)sy * (size_t)w + (size_t)sx) * 4u;
          uint8_t *d = blk + (py * 4 + px) * 4;
          d[0] = p[0]; d[1] = p[1]; d[2] = p[2]; d[3] = p[3];
        }
      }
      uint8_t *o = dst + ((size_t)y * (size_t)bx + (size_t)x) * bsz;
      if (dxt5) {
        encode_dxt5_alpha(blk, o);
        encode_dxt1_block(blk, o + 8);
      } else {
        encode_dxt1_block(blk, o);
      }
    }
  }
}

static void downsample_2x(const uint8_t *src, int sw, int sh, uint8_t *dst, int dw, int dh, bool is_srgb) {
  for (int y = 0; y < dh; y++) {
    int y0 = y * 2;
    int y1 = (y0 + 1 < sh) ? y0 + 1 : y0;
    for (int x = 0; x < dw; x++) {
      int x0 = x * 2;
      int x1 = (x0 + 1 < sw) ? x0 + 1 : x0;
      const uint8_t *p00 = src + ((size_t)y0 * sw + x0) * 4;
      const uint8_t *p10 = src + ((size_t)y0 * sw + x1) * 4;
      const uint8_t *p01 = src + ((size_t)y1 * sw + x0) * 4;
      const uint8_t *p11 = src + ((size_t)y1 * sw + x1) * 4;
      uint8_t *d = dst + ((size_t)y * dw + x) * 4;
      if (is_srgb) {
        for (int c = 0; c < 3; c++) {
          float s = ((float)p00[c] * p00[c] + (float)p10[c] * p10[c] +
                     (float)p01[c] * p01[c] + (float)p11[c] * p11[c]) * 0.25f;
          d[c] = clamp_u8((int)lroundf(sqrtf(s)));
        }
      } else {
        for (int c = 0; c < 3; c++) {
          d[c] = (uint8_t)(((int)p00[c] + p10[c] + p01[c] + p11[c] + 2) >> 2);
        }
      }
      d[3] = (uint8_t)(((int)p00[3] + p10[3] + p01[3] + p11[3] + 2) >> 2);
    }
  }
}

/* Raw staging input descriptor from compile_scene.py (all native host little-endian). */
typedef struct {
  uint16_t width;
  uint16_t height;
  uint8_t  format;   /* P3S_TEX_DXT1, P3S_TEX_DXT5, or P3S_TEX_ARGB */
  uint8_t  gen_mips; /* 1 = generate full mip chain, 0 = single level */
  uint8_t  repeat;
  uint8_t  is_srgb;
  char     raw_path[256];
} StageTex;

typedef struct {
  StageTex *st;
  uint8_t  *encoded;
  size_t    encoded_size;
  uint8_t   mip_count;
  bool      ok;
} TexJob;

static void *tex_worker(void *arg) {
  TexJob *job = (TexJob *)arg;
  const StageTex *st = job->st;
  size_t raw_bytes = (size_t)st->width * (size_t)st->height * 4u;
  uint8_t *rgba = (uint8_t *)malloc(raw_bytes);
  if (!rgba) return NULL;
  FILE *f = fopen(st->raw_path, "rb");
  if (!f || fread(rgba, 1, raw_bytes, f) != raw_bytes) {
    if (f) fclose(f);
    free(rgba);
    return NULL;
  }
  fclose(f);

  if (st->format == P3S_TEX_ARGB) {
    uint32_t pitch = ((uint32_t)st->width * 4u + 63u) & ~63u;
    size_t out_sz = (size_t)pitch * (size_t)st->height;
    uint8_t *out = (uint8_t *)calloc(1, out_sz);
    if (!out) { free(rgba); return NULL; }
    for (int y = 0; y < st->height; y++) {
      uint8_t *d = out + (size_t)y * pitch;
      const uint8_t *s = rgba + (size_t)y * st->width * 4u;
      for (int x = 0; x < st->width; x++) {
        d[x * 4 + 0] = s[x * 4 + 3]; /* A */
        d[x * 4 + 1] = s[x * 4 + 0]; /* R */
        d[x * 4 + 2] = s[x * 4 + 1]; /* G */
        d[x * 4 + 3] = s[x * 4 + 2]; /* B */
      }
    }
    free(rgba);
    job->encoded = out;
    job->encoded_size = out_sz;
    job->mip_count = 1;
    job->ok = true;
    return NULL;
  }

  bool dxt5 = (st->format == P3S_TEX_DXT5);
  int w = st->width, h = st->height;
  int mips = 1;
  size_t total = dxt_mip_bytes(w, h, dxt5);
  if (st->gen_mips) {
    int mw = w, mh = h;
    while (mw > 1 || mh > 1) {
      mw = mw > 1 ? mw >> 1 : 1;
      mh = mh > 1 ? mh >> 1 : 1;
      total += dxt_mip_bytes(mw, mh, dxt5);
      mips++;
    }
  }
  uint8_t *out = (uint8_t *)malloc(total);
  if (!out) { free(rgba); return NULL; }

  uint8_t *cur = rgba;
  int cw = w, ch = h;
  size_t off = 0;
  for (int m = 0; m < mips; m++) {
    encode_dxt_level(cur, cw, ch, dxt5, out + off);
    off += dxt_mip_bytes(cw, ch, dxt5);
    if (m + 1 < mips) {
      int nw = cw > 1 ? cw >> 1 : 1;
      int nh = ch > 1 ? ch >> 1 : 1;
      uint8_t *nxt = (uint8_t *)malloc((size_t)nw * (size_t)nh * 4u);
      downsample_2x(cur, cw, ch, nxt, nw, nh, st->is_srgb != 0);
      free(cur);
      cur = nxt;
      cw = nw; ch = nh;
    }
  }
  free(cur);
  job->encoded = out;
  job->encoded_size = total;
  job->mip_count = (uint8_t)mips;
  job->ok = true;
  return NULL;
}

typedef struct {
  TexJob *jobs;
  int count;
  int next_idx;
  pthread_mutex_t mu;
} WorkQueue;

static void *pool_thread(void *arg) {
  WorkQueue *q = (WorkQueue *)arg;
  for (;;) {
    pthread_mutex_lock(&q->mu);
    int i = q->next_idx++;
    pthread_mutex_unlock(&q->mu);
    if (i >= q->count) break;
    tex_worker(&q->jobs[i]);
  }
  return NULL;
}

int main(int argc, char **argv) {
  if (argc < 3) {
    fprintf(stderr, "usage: %s <stage.bin> <out.p3s>\n", argv[0]);
    return 1;
  }
  FILE *in = fopen(argv[1], "rb");
  if (!in) { perror("fopen stage.bin"); return 1; }

  P3sHeader hdr;
  if (fread(&hdr, sizeof hdr, 1, in) != 1 || hdr.magic != P3S_MAGIC) {
    fprintf(stderr, "invalid stage header\n");
    fclose(in);
    return 1;
  }

  StageTex *stex = (StageTex *)calloc(hdr.num_textures, sizeof *stex);
  P3sBatchDesc *batches = (P3sBatchDesc *)calloc(hdr.num_batches, sizeof *batches);
  P3sVertex *verts = (P3sVertex *)malloc((size_t)hdr.num_verts * sizeof *verts);
  uint32_t *indices = (uint32_t *)malloc((size_t)hdr.num_indices * sizeof *indices);

  if ((hdr.num_textures && fread(stex, sizeof *stex, hdr.num_textures, in) != hdr.num_textures) ||
      fread(batches, sizeof *batches, hdr.num_batches, in) != hdr.num_batches ||
      fread(verts, sizeof *verts, hdr.num_verts, in) != hdr.num_verts ||
      fread(indices, sizeof *indices, hdr.num_indices, in) != hdr.num_indices) {
    fprintf(stderr, "truncated stage.bin\n");
    fclose(in);
    return 1;
  }
  fclose(in);

  printf("pack_p3s: encoding %u textures (%u batches, %u verts, %u tris) with 12 threads...\n",
         hdr.num_textures, hdr.num_batches, hdr.num_verts, hdr.num_indices / 3u);
  fflush(stdout);

  TexJob *jobs = (TexJob *)calloc(hdr.num_textures, sizeof *jobs);
  for (uint32_t i = 0; i < hdr.num_textures; i++) jobs[i].st = &stex[i];

  WorkQueue q = { .jobs = jobs, .count = (int)hdr.num_textures, .next_idx = 0 };
  pthread_mutex_init(&q.mu, NULL);
  const int NTHREADS = 12;
  pthread_t th[12];
  for (int t = 0; t < NTHREADS; t++) pthread_create(&th[t], NULL, pool_thread, &q);
  for (int t = 0; t < NTHREADS; t++) pthread_join(th[t], NULL);

  P3sTexDesc *tdescs = (P3sTexDesc *)calloc(hdr.num_textures, sizeof *tdescs);
  uint32_t tex_off = 0;
  for (uint32_t i = 0; i < hdr.num_textures; i++) {
    if (!jobs[i].ok) {
      fprintf(stderr, "ERROR: texture %u (%s) failed\n", i, stex[i].raw_path);
      return 1;
    }
    tdescs[i].width     = be16(stex[i].width);
    tdescs[i].height    = be16(stex[i].height);
    tdescs[i].format    = stex[i].format;
    tdescs[i].mip_count = jobs[i].mip_count;
    tdescs[i].repeat    = stex[i].repeat;
    tdescs[i].is_srgb   = stex[i].is_srgb;
    tdescs[i].data_size = be32((uint32_t)jobs[i].encoded_size);
    tdescs[i].data_off  = be32(tex_off);
    tex_off += (uint32_t)jobs[i].encoded_size;
  }

  /* Byte-swap header, batches, vertices, and indices to Big-Endian for PS3 Cell PPU! */
  P3sHeader bh = hdr;
  bh.magic            = be32(hdr.magic);
  bh.version          = be32(hdr.version);
  bh.num_textures     = be32(hdr.num_textures);
  bh.num_batches      = be32(hdr.num_batches);
  bh.num_verts        = be32(hdr.num_verts);
  bh.num_indices      = be32(hdr.num_indices);
  bh.lightmap_tex_idx = be32(hdr.lightmap_tex_idx);
  bh.envmap_tex_idx   = be32(hdr.envmap_tex_idx);
  bh.lightmap_max     = bef32(hdr.lightmap_max);
  bh.exposure         = bef32(hdr.exposure);
  for (int i = 0; i < 4; i++) {
    bh.fog_color[i]    = bef32(hdr.fog_color[i]);
    bh.sky_zenith[i]   = bef32(hdr.sky_zenith[i]);
    bh.sky_horizon[i]  = bef32(hdr.sky_horizon[i]);
    bh.sky_ground[i]   = bef32(hdr.sky_ground[i]);
    bh.bloom_params[i] = bef32(hdr.bloom_params[i]);
  }
  bh.num_lights = be32(hdr.num_lights);
  for (uint32_t l = 0; l < P3S_MAX_LIGHTS; l++) {
    for (int k = 0; k < 4; k++) {
      bh.pt_pos[l][k] = bef32(hdr.pt_pos[l][k]);
      bh.pt_col[l][k] = bef32(hdr.pt_col[l][k]);
    }
  }
  bh.num_cameras = be32(hdr.num_cameras);
  for (uint32_t c = 0; c < P3S_MAX_CAMERAS; c++) {
    for (int k = 0; k < 4; k++) {
      bh.cam_pos[c][k]    = bef32(hdr.cam_pos[c][k]);
      bh.cam_target[c][k] = bef32(hdr.cam_target[c][k]);
    }
  }

  for (uint32_t i = 0; i < hdr.num_batches; i++) {
    P3sBatchDesc *b = &batches[i];
    b->first_index  = be32(b->first_index);
    b->index_count  = be32(b->index_count);
    b->albedo_tex   = be32(b->albedo_tex);
    b->mr_tex       = be32(b->mr_tex);
    b->emissive_tex = be32(b->emissive_tex);
    b->normal_tex   = be32(b->normal_tex);
    for (int k = 0; k < 4; k++) {
      b->base_color[k] = bef32(b->base_color[k]);
      b->emissive[k]   = bef32(b->emissive[k]);
      b->material[k]   = bef32(b->material[k]);
    }
    for (int k = 0; k < 3; k++) {
      b->aabb_min[k] = bef32(b->aabb_min[k]);
      b->aabb_max[k] = bef32(b->aabb_max[k]);
    }
    b->flags = be32(b->flags);
  }

  for (uint32_t i = 0; i < hdr.num_verts; i++) {
    P3sVertex *v = &verts[i];
    v->px = bef32(v->px); v->py = bef32(v->py); v->pz = bef32(v->pz);
    v->nx = bef32(v->nx); v->ny = bef32(v->ny); v->nz = bef32(v->nz);
    v->tx = bef32(v->tx); v->ty = bef32(v->ty); v->tz = bef32(v->tz); v->tw = bef32(v->tw);
    v->u0 = bef32(v->u0); v->v0 = bef32(v->v0);
    v->u1 = bef32(v->u1); v->v1 = bef32(v->v1);
  }
  for (uint32_t i = 0; i < hdr.num_indices; i++) indices[i] = be32(indices[i]);

  FILE *out = fopen(argv[2], "wb");
  if (!out) { perror("fopen out.p3s"); return 1; }
  fwrite(&bh, sizeof bh, 1, out);
  if (hdr.num_textures) fwrite(tdescs, sizeof *tdescs, hdr.num_textures, out);
  fwrite(batches, sizeof *batches, hdr.num_batches, out);
  fwrite(verts, sizeof *verts, hdr.num_verts, out);
  fwrite(indices, sizeof *indices, hdr.num_indices, out);
  for (uint32_t i = 0; i < hdr.num_textures; i++) {
    fwrite(jobs[i].encoded, 1, jobs[i].encoded_size, out);
    free(jobs[i].encoded);
  }
  long total_sz = ftell(out);
  fclose(out);

  printf("pack_p3s: wrote %s (%.2f MB: geom=%.2f MB, dxt_tex=%.2f MB)\n",
         argv[2], (double)total_sz / (1024.0 * 1024.0),
         (double)(hdr.num_verts * sizeof(P3sVertex) + hdr.num_indices * 4u) / (1024.0 * 1024.0),
         (double)tex_off / (1024.0 * 1024.0));
  return 0;
}
