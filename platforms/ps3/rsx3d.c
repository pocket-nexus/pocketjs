/* PlayStation 3 RSX Hardware 3D Engine (NV40 PBR, IBL, Planar Reflections, Instancing, Points). */
#include "rsx3d.h"
#include "p3s_format.h"
#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/systime.h>
#include <unistd.h>

#define RSX3D_MAX_GEOMS      256u
#define RSX3D_MAX_TEXS       128u
#define RSX3D_MAX_DRAWS      2048u
#define RSX3D_MAX_INSTANCES  4096u
#define RSX3D_BLOOM_W        480u
#define RSX3D_BLOOM_H        270u
#define RSX3D_720_W          1280u
#define RSX3D_720_H          720u

static inline u32 align_up(u32 v, u32 a) {
  return (v + a - 1u) & ~(a - 1u);
}

static inline void rsx3d_barrier(void) {
  __asm__ volatile("eieio" ::: "memory");
}

static inline float clampf(float x, float lo, float hi) {
  return x < lo ? lo : (x > hi ? hi : x);
}

static uint64_t now_us(void) {
  u64 sec = 0, nsec = 0;
  sysGetCurrentTime(&sec, &nsec);
  return (uint64_t)sec * 1000000ull + (uint64_t)(nsec / 1000ull);
}

/* Column-major 4x4 multiply: out = a * b (Three.js convention). */
static void mat4_mul_cm(float out[16], const float a[16], const float b[16]) {
  for (int col = 0; col < 4; col++) {
    const float b0 = b[col * 4 + 0];
    const float b1 = b[col * 4 + 1];
    const float b2 = b[col * 4 + 2];
    const float b3 = b[col * 4 + 3];
    for (int row = 0; row < 4; row++) {
      out[col * 4 + row] =
        a[0 * 4 + row] * b0 +
        a[1 * 4 + row] * b1 +
        a[2 * 4 + row] * b2 +
        a[3 * 4 + row] * b3;
    }
  }
}

/* Transpose column-major 4x4 into row-major 4x4 for NV40 DP4 constants. */
static void mat4_cm_to_rm(float rm[16], const float cm[16]) {
  for (int r = 0; r < 4; r++) {
    for (int c = 0; c < 4; c++) {
      rm[r * 4 + c] = cm[c * 4 + r];
    }
  }
}

/* Compute row-major 3x3 normal matrix (inverse transpose of upper 3x3 of column-major model)
 * stored into 3 vec4 rows (12 floats). */
static void mat3_normal_rows(float rows[12], const float cm[16]) {
  float a00 = cm[0], a01 = cm[4], a02 = cm[8];
  float a10 = cm[1], a11 = cm[5], a12 = cm[9];
  float a20 = cm[2], a21 = cm[6], a22 = cm[10];

  float c00 = a11 * a22 - a12 * a21;
  float c01 = -(a10 * a22 - a12 * a20);
  float c02 = a10 * a21 - a11 * a20;

  float c10 = -(a01 * a22 - a02 * a21);
  float c11 = a00 * a22 - a02 * a20;
  float c12 = -(a00 * a21 - a01 * a20);

  float c20 = a01 * a12 - a02 * a11;
  float c21 = -(a00 * a12 - a02 * a10);
  float c22 = a00 * a11 - a01 * a10;

  float det = a00 * c00 + a01 * c01 + a02 * c02;
  if (fabsf(det) > 1e-8f) {
    float inv = 1.0f / det;
    rows[0] = c00 * inv; rows[1] = c01 * inv; rows[2] = c02 * inv; rows[3] = 0.0f;
    rows[4] = c10 * inv; rows[5] = c11 * inv; rows[6] = c12 * inv; rows[7] = 0.0f;
    rows[8] = c20 * inv; rows[9] = c21 * inv; rows[10] = c22 * inv; rows[11] = 0.0f;
  } else {
    rows[0] = a00; rows[1] = a01; rows[2] = a02; rows[3] = 0.0f;
    rows[4] = a10; rows[5] = a11; rows[6] = a12; rows[7] = 0.0f;
    rows[8] = a20; rows[9] = a21; rows[10] = a22; rows[11] = 0.0f;
  }
}

typedef struct {
  void *vp_copy;
  const rsxVertexProgram *vp;
  void *vp_ucode;
  u32 vp_ucode_size;
  void *fp_copy;
  const rsxFragmentProgram *fp;
  void *fp_ucode;
  u32 fp_offset;
} Rsx3dProgram;

typedef struct {
  bool used;
  Rsx3dVertex *vb;
  u32 vb_offset;
  uint32_t vert_count;
  uint32_t vert_cap;
  void *ib;
  u32 ib_offset;
  uint32_t index_count;
  u8 index_type;
  size_t vram_bytes;
} Rsx3dGeom;

typedef struct {
  bool used;
  gcmTexture gcm;
  void *vram;
  size_t vram_bytes;
  bool repeat;
  bool linear;
} Rsx3dTexture;

typedef struct {
  float model[16];
  float color[4];
} Rsx3dInstance;

enum {
  CMD_MESH = 0,
  CMD_INSTANCED = 1,
  CMD_UNLIT = 2,
};

typedef struct {
  uint8_t kind;
  uint8_t prim_type;
  uint32_t geo_id;
  uint32_t tex_id;
  uint32_t mr_tex_id;
  uint32_t emissive_tex_id;
  uint32_t normal_tex_id;
  uint32_t flags;
  float model[16];
  float base_color[4];
  float emissive[4];
  float material[4];
  float uv_xform[4];
  uint32_t inst_offset;
  uint32_t inst_count;
  float point_size;
  float atten_scale;
} Rsx3dDrawCmd;

typedef struct {
  float x, y, z, w;
} SkyVert;

typedef struct {
  bool loaded;
  P3sHeader hdr;
  Rsx3dTexture *texs;
  P3sBatchDesc *batches;
  uint32_t *order_buf;
  float *dist_buf;
  P3sVertex *vb;
  u32 vb_offset;
  size_t vb_bytes;
  uint32_t *ib;
  u32 ib_offset;
  size_t ib_bytes;
  uint32_t vram_bytes;
  float load_ms;
} Rsx3dScene;

struct pocket_rsx3d {
  Rsx3dProgram pbr;
  Rsx3dProgram sky;
  Rsx3dProgram unlit;
  Rsx3dProgram bloom_extract;
  Rsx3dProgram bloom_blur;
  Rsx3dProgram bloom_comp;
  Rsx3dProgram earth;
  Rsx3dProgram atmo;
  Rsx3dProgram scene;
  Rsx3dProgram scene_fast;
  bool has_bloom;
  bool has_earth;
  bool has_atmo;
  bool has_scene;
  bool has_scene_fast;
  bool has_scene720;

  /* Cached FP constant handles for zero-overhead uniform updates. */
  const rsxProgramConst *pbr_cam_pos;
  const rsxProgramConst *pbr_dir_dir;
  const rsxProgramConst *pbr_dir_col;
  const rsxProgramConst *pbr_pt0_pos;
  const rsxProgramConst *pbr_pt0_col;
  const rsxProgramConst *pbr_pt1_pos;
  const rsxProgramConst *pbr_pt1_col;
  const rsxProgramConst *pbr_pt2_pos;
  const rsxProgramConst *pbr_pt2_col;
  const rsxProgramConst *pbr_hemi_sky;
  const rsxProgramConst *pbr_hemi_gnd;
  const rsxProgramConst *pbr_fog_col;
  const rsxProgramConst *pbr_k0;
  const rsxProgramConst *pbr_k1;
  const rsxProgramConst *pbr_k2;
  const rsxProgramConst *pbr_k3;
  const rsxProgramConst *pbr_k4;

  const rsxProgramConst *sky_zenith;
  const rsxProgramConst *sky_horizon;
  const rsxProgramConst *sky_ground;
  const rsxProgramConst *sky_sun_dir;
  const rsxProgramConst *sky_sun_col;
  const rsxProgramConst *sky_k0;
  const rsxProgramConst *sky_k1;

  const rsxProgramConst *unlit_params;
  const rsxProgramConst *unlit_k0;

  const rsxProgramConst *be_params;
  const rsxProgramConst *be_k0;
  const rsxProgramConst *be_k1;
  const rsxProgramConst *bb_step;
  const rsxProgramConst *bb_w0;
  const rsxProgramConst *bb_w1;
  const rsxProgramConst *bc_bloom;

  const rsxProgramConst *e_cam_pos;
  const rsxProgramConst *e_sun_dir;
  const rsxProgramConst *e_sun_col;
  const rsxProgramConst *e_atmo_day;
  const rsxProgramConst *e_atmo_twi;
  const rsxProgramConst *e_k0;
  const rsxProgramConst *e_k1;
  const rsxProgramConst *e_k2;
  const rsxProgramConst *e_k3;
  const rsxProgramConst *e_k4;

  const rsxProgramConst *a_cam_pos;
  const rsxProgramConst *a_sun_dir;
  const rsxProgramConst *a_atmo_day;
  const rsxProgramConst *a_atmo_twi;
  const rsxProgramConst *a_k0;
  const rsxProgramConst *a_k1;

  const rsxProgramConst *sc_cam_pos;
  const rsxProgramConst *sc_pt0_pos;
  const rsxProgramConst *sc_pt0_col;
  const rsxProgramConst *sc_pt1_pos;
  const rsxProgramConst *sc_pt1_col;
  const rsxProgramConst *sc_pt2_pos;
  const rsxProgramConst *sc_pt2_col;
  const rsxProgramConst *sc_fog_col;
  const rsxProgramConst *sc_lm_params;
  const rsxProgramConst *sc_k0;
  const rsxProgramConst *sc_k1;
  const rsxProgramConst *sc_k2;
  const rsxProgramConst *sc_k3;
  const rsxProgramConst *sc_hemi;

  const rsxProgramConst *sf_cam_pos;
  const rsxProgramConst *sf_fog_col;
  const rsxProgramConst *sf_lm_params;
  const rsxProgramConst *sf_k0;
  const rsxProgramConst *sf_k1;
  const rsxProgramConst *sf_k3;
  const rsxProgramConst *sf_hemi;

  Rsx3dTexture scene720_color;
  void *scene720_depth;
  u32 scene720_depth_offset;
  u32 scene720_depth_pitch;

  Rsx3dScene p3s;
  bool p3s_draw;
  bool p3s_gi_enabled;
  bool p3s_frustum_cull;
  bool p3s_render_720p;
  float p3s_exposure_scale;
  float p3s_emissive_scale;

  SkyVert *sky_vb;
  u32 sky_vb_offset;
  SkyVert *bloom_vb;
  u32 bloom_vb_offset;

  Rsx3dTexture bloom_a;
  Rsx3dTexture bloom_b;
  bool bloom_enabled;
  float bloom_threshold;
  float bloom_intensity;

  Rsx3dGeom geoms[RSX3D_MAX_GEOMS];
  Rsx3dTexture texs[RSX3D_MAX_TEXS];
  Rsx3dTexture white_tex;
  Rsx3dTexture flat_normal_tex;
  Rsx3dTexture default_env_tex;
  bool tex_dirty;

  Rsx3dDrawCmd *draws;
  uint32_t draw_count;
  Rsx3dInstance *instances;
  uint32_t instance_count;

  /* Frame state recorded from JS. */
  bool frame_ready;
  bool recording;
  uint32_t clear_argb;

  bool sky_enabled;
  float sky_zenith_val[4];
  float sky_horizon_val[4];
  float sky_ground_val[4];
  float sky_sun_dir_val[4];
  float sky_sun_col_val[4];

  float view_proj_cm[16];
  float cam_pos[4];     /* xyz, exposure */
  float cam_right[4];
  float cam_up[4];
  float cam_fwd[4];
  float tan_half_fov;
  float aspect;

  float dir_dir[4];
  float dir_col[4];
  float pt_pos[3][4];
  float pt_col[3][4];
  float hemi_sky[4];
  float hemi_gnd[4];
  float fog_col[4];
  uint32_t env_tex_id;

  bool mirror_enabled;
  float mirror_y;
  float mirror_reflectivity;
  uint32_t mirror_geo_id;
  uint32_t mirror_tex_id;
  float mirror_model[16];
  float mirror_color[4];
  float mirror_material[4];
  float mirror_uv[4];

  u32 mid_finish_ref;
  Rsx3dStats stats;
};

/* Safely drain & rewind the RSX command buffer mid-frame whenever remaining space
 * drops below min_words so large instanced batches never hit PSL1GHT's FIFO callback. */
static void ensure_fifo_space(gcmContextData *ctx, u32 *ref_counter, size_t min_words) {
  if (!ctx || !ctx->end || !ctx->current || !ctx->begin) return;
  if (ctx->end > ctx->current && (size_t)(ctx->end - ctx->current) >= min_words) return;

  u32 ref = ++(*ref_counter);
  if (ref == 0) ref = ++(*ref_counter);
  ref |= 0x80000000u; /* Distinct ref namespace from rsx_driver's end-of-frame rsxFinish. */
  rsxFinish(ctx, ref);

  u32 begin_off = 0;
  if (gcmAddressToOffset(ctx->begin, &begin_off) == 0) {
    rsxSetJumpCommand(ctx, begin_off);
    ctx->current = ctx->begin;
    rsxFlushBuffer(ctx);
    gcmControlRegister *ctrl = gcmGetControlRegister();
    for (unsigned i = 0; i < 10000 && ctrl->get != begin_off; i++) {
      usleep(10);
    }
  }
}

static bool load_program(Rsx3dProgram *p,
                         const void *vp_data, size_t vp_size,
                         const void *fp_data, size_t fp_size) {
  p->vp_copy = malloc(vp_size);
  p->fp_copy = malloc(fp_size);
  if (!p->vp_copy || !p->fp_copy) return false;
  memcpy(p->vp_copy, vp_data, vp_size);
  memcpy(p->fp_copy, fp_data, fp_size);

  p->vp = (const rsxVertexProgram *)p->vp_copy;
  rsxVertexProgramGetUCode(p->vp, &p->vp_ucode, &p->vp_ucode_size);

  p->fp = (const rsxFragmentProgram *)p->fp_copy;
  void *fp_src = NULL;
  u32 fp_len = 0;
  rsxFragmentProgramGetUCode(p->fp, &fp_src, &fp_len);
  if (!p->vp_ucode || !fp_src || !fp_len) return false;

  p->fp_ucode = rsxMemalign(64, fp_len);
  if (!p->fp_ucode) return false;
  memcpy(p->fp_ucode, fp_src, fp_len);
  rsx3d_barrier();
  rsxAddressToOffset(p->fp_ucode, &p->fp_offset);
  return true;
}

static void destroy_program(Rsx3dProgram *p) {
  if (p->fp_ucode) rsxFree(p->fp_ucode);
  free(p->vp_copy);
  free(p->fp_copy);
  memset(p, 0, sizeof *p);
}

static bool upload_pixel_tex(Rsx3dTexture *t, const uint8_t *pixels, u32 w, u32 h,
                             u32 channels, bool repeat, bool linear) {
  u32 pitch = align_up(w * 4u, 64u);
  size_t bytes = (size_t)pitch * h;
  uint8_t *vram = (uint8_t *)rsxMemalign(128, bytes);
  if (!vram) return false;
  for (u32 y = 0; y < h; y++) {
    uint8_t *dst = vram + (size_t)y * pitch;
    const uint8_t *src = pixels + (size_t)y * w * channels;
    if (channels == 4u) {
      for (u32 x = 0; x < w; x++) {
        dst[x * 4 + 0] = src[x * 4 + 3]; /* A */
        dst[x * 4 + 1] = src[x * 4 + 0]; /* R */
        dst[x * 4 + 2] = src[x * 4 + 1]; /* G */
        dst[x * 4 + 3] = src[x * 4 + 2]; /* B */
      }
    } else {
      for (u32 x = 0; x < w; x++) {
        dst[x * 4 + 0] = 255;            /* A */
        dst[x * 4 + 1] = src[x * 3 + 0]; /* R */
        dst[x * 4 + 2] = src[x * 3 + 1]; /* G */
        dst[x * 4 + 3] = src[x * 3 + 2]; /* B */
      }
    }
  }
  rsx3d_barrier();
  u32 offset = 0;
  rsxAddressToOffset(vram, &offset);
  memset(&t->gcm, 0, sizeof t->gcm);
  t->gcm.format = GCM_TEXTURE_FORMAT_A8R8G8B8 | GCM_TEXTURE_FORMAT_LIN | GCM_TEXTURE_FORMAT_NRM;
  t->gcm.mipmap = 1;
  t->gcm.dimension = GCM_TEXTURE_DIMS_2D;
  t->gcm.cubemap = GCM_FALSE;
  t->gcm.remap = GCM_TEXTURE_REMAP_MODE(
    GCM_TEXTURE_REMAP_ORDER_XYXY,
    GCM_TEXTURE_REMAP_COLOR_A,
    GCM_TEXTURE_REMAP_COLOR_R,
    GCM_TEXTURE_REMAP_COLOR_G,
    GCM_TEXTURE_REMAP_COLOR_B,
    GCM_TEXTURE_REMAP_TYPE_REMAP,
    GCM_TEXTURE_REMAP_TYPE_REMAP,
    GCM_TEXTURE_REMAP_TYPE_REMAP,
    GCM_TEXTURE_REMAP_TYPE_REMAP);
  t->gcm.width = (u16)w;
  t->gcm.height = (u16)h;
  t->gcm.depth = 1;
  t->gcm.location = GCM_LOCATION_RSX;
  t->gcm.pitch = pitch;
  t->gcm.offset = offset;
  t->vram = vram;
  t->vram_bytes = bytes;
  t->repeat = repeat;
  t->linear = linear;
  t->used = true;
  return true;
}

static bool upload_dxt_tex(Rsx3dTexture *t, const uint8_t *data, size_t data_size,
                           u32 w, u32 h, u8 format, u8 mip_count, bool repeat) {
  if (!data || data_size == 0 || w == 0 || h == 0) return false;
  size_t alloc_bytes = align_up((u32)data_size, 128u);
  uint8_t *vram = (uint8_t *)rsxMemalign(128, alloc_bytes);
  if (!vram) return false;
  memcpy(vram, data, data_size);
  rsx3d_barrier();
  u32 offset = 0;
  rsxAddressToOffset(vram, &offset);
  memset(&t->gcm, 0, sizeof t->gcm);
  if (format == P3S_TEX_DXT1 || format == P3S_TEX_DXT5) {
    u8 fmt = (format == P3S_TEX_DXT5) ? GCM_TEXTURE_FORMAT_DXT45 : GCM_TEXTURE_FORMAT_DXT1;
    t->gcm.format = fmt | GCM_TEXTURE_FORMAT_SWZ | GCM_TEXTURE_FORMAT_NRM;
    t->gcm.pitch = 0;
    t->gcm.mipmap = mip_count > 0 ? mip_count : 1;
  } else {
    u32 pitch = align_up(w * 4u, 64u);
    t->gcm.format = GCM_TEXTURE_FORMAT_A8R8G8B8 | GCM_TEXTURE_FORMAT_LIN | GCM_TEXTURE_FORMAT_NRM;
    t->gcm.pitch = pitch;
    t->gcm.mipmap = 1;
  }
  t->gcm.dimension = GCM_TEXTURE_DIMS_2D;
  t->gcm.cubemap = GCM_FALSE;
  t->gcm.remap = GCM_TEXTURE_REMAP_MODE(
    GCM_TEXTURE_REMAP_ORDER_XYXY,
    GCM_TEXTURE_REMAP_COLOR_A,
    GCM_TEXTURE_REMAP_COLOR_R,
    GCM_TEXTURE_REMAP_COLOR_G,
    GCM_TEXTURE_REMAP_COLOR_B,
    GCM_TEXTURE_REMAP_TYPE_REMAP,
    GCM_TEXTURE_REMAP_TYPE_REMAP,
    GCM_TEXTURE_REMAP_TYPE_REMAP,
    GCM_TEXTURE_REMAP_TYPE_REMAP);
  t->gcm.width = (u16)w;
  t->gcm.height = (u16)h;
  t->gcm.depth = 1;
  t->gcm.location = GCM_LOCATION_RSX;
  t->gcm.offset = offset;
  t->vram = vram;
  t->vram_bytes = alloc_bytes;
  t->repeat = repeat;
  t->linear = true;
  t->used = true;
  return true;
}

static void free_tex(Rsx3dTexture *t) {
  if (t->vram) rsxFree(t->vram);
  memset(t, 0, sizeof *t);
}

/* Generate a rich 256x128 studio HDR-style reflection map (softbox ceiling lights,
 * glowing cyan/gold horizon rim strips, warm/cool studio bounce) for crisp chrome & gold PBR. */
static bool create_default_env_map(Rsx3dTexture *t) {
  const u32 W = 256, H = 128;
  uint8_t *rgba = (uint8_t *)malloc((size_t)W * H * 4u);
  if (!rgba) return false;

  for (u32 y = 0; y < H; y++) {
    float v = ((float)y + 0.5f) / (float)H;
    float elev = 1.0f - 2.0f * v; /* +1 zenith, 0 horizon, -1 nadir */
    for (u32 x = 0; x < W; x++) {
      float u = ((float)x + 0.5f) / (float)W;
      float r, g, b;

      if (elev >= 0.0f) {
        float h = powf(1.0f - elev, 2.2f);
        r = 0.08f + 0.24f * h;
        g = 0.14f + 0.30f * h;
        b = 0.28f + 0.36f * h;
      } else {
        float gnd = powf(1.0f + elev, 2.5f);
        r = 0.05f + 0.12f * gnd;
        g = 0.06f + 0.13f * gnd;
        b = 0.09f + 0.18f * gnd;
      }

      /* Studio softbox 1: bright warm key panel (upper right-front). */
      float du1 = fabsf(u - 0.32f); if (du1 > 0.5f) du1 = 1.0f - du1;
      float dv1 = fabsf(elev - 0.55f);
      if (du1 < 0.11f && dv1 < 0.18f) {
        float e = clampf((0.11f - du1) * 18.0f, 0.0f, 1.0f) *
                  clampf((0.18f - dv1) * 12.0f, 0.0f, 1.0f);
        r += 1.05f * e; g += 0.96f * e; b += 0.85f * e;
      }

      /* Studio softbox 2: cool cyan rim strip (opposite side). */
      float du2 = fabsf(u - 0.78f); if (du2 > 0.5f) du2 = 1.0f - du2;
      float dv2 = fabsf(elev - 0.26f);
      if (du2 < 0.09f && dv2 < 0.22f) {
        float e = clampf((0.09f - du2) * 20.0f, 0.0f, 1.0f) *
                  clampf((0.22f - dv2) * 10.0f, 0.0f, 1.0f);
        r += 0.38f * e; g += 0.82f * e; b += 1.05f * e;
      }

      /* Overhead zenith ring light for crisp top specular reflections. */
      if (elev > 0.72f) {
        float e = clampf((elev - 0.72f) * 4.5f, 0.0f, 1.0f);
        r += 0.70f * e; g += 0.75f * e; b += 0.88f * e;
      }

      /* Subtle magenta/gold studio accent near horizon. */
      float hor = expf(-elev * elev * 42.0f);
      float wave = 0.5f + 0.5f * sinf(u * 6.2831853f * 2.0f);
      r += hor * (0.28f + 0.25f * wave);
      g += hor * (0.22f + 0.14f * (1.0f - wave));
      b += hor * (0.36f + 0.22f * (1.0f - wave));

      size_t idx = ((size_t)y * W + x) * 4u;
      rgba[idx + 0] = (uint8_t)(clampf(r, 0.0f, 1.0f) * 255.0f);
      rgba[idx + 1] = (uint8_t)(clampf(g, 0.0f, 1.0f) * 255.0f);
      rgba[idx + 2] = (uint8_t)(clampf(b, 0.0f, 1.0f) * 255.0f);
      rgba[idx + 3] = 255;
    }
  }

  bool ok = upload_pixel_tex(t, rgba, W, H, 4u, true, true);
  free(rgba);
  return ok;
}

pocket_rsx3d *pocket_rsx3d_create(const pocket_rsx3d_shaders *sh) {
  if (!sh || !sh->pbr_vp || !sh->pbr_fp || !sh->sky_vp || !sh->sky_fp ||
      !sh->unlit_vp || !sh->unlit_fp) {
    return NULL;
  }
  pocket_rsx3d *e = (pocket_rsx3d *)calloc(1, sizeof *e);
  if (!e) return NULL;

  if (!load_program(&e->pbr, sh->pbr_vp, sh->pbr_vp_size, sh->pbr_fp, sh->pbr_fp_size) ||
      !load_program(&e->sky, sh->sky_vp, sh->sky_vp_size, sh->sky_fp, sh->sky_fp_size) ||
      !load_program(&e->unlit, sh->unlit_vp, sh->unlit_vp_size, sh->unlit_fp, sh->unlit_fp_size)) {
    pocket_rsx3d_destroy(e);
    return NULL;
  }

  e->pbr_cam_pos  = rsxFragmentProgramGetConst(e->pbr.fp, "uCamPos");
  e->pbr_dir_dir  = rsxFragmentProgramGetConst(e->pbr.fp, "uDirDir");
  e->pbr_dir_col  = rsxFragmentProgramGetConst(e->pbr.fp, "uDirCol");
  e->pbr_pt0_pos  = rsxFragmentProgramGetConst(e->pbr.fp, "uPt0Pos");
  e->pbr_pt0_col  = rsxFragmentProgramGetConst(e->pbr.fp, "uPt0Col");
  e->pbr_pt1_pos  = rsxFragmentProgramGetConst(e->pbr.fp, "uPt1Pos");
  e->pbr_pt1_col  = rsxFragmentProgramGetConst(e->pbr.fp, "uPt1Col");
  e->pbr_pt2_pos  = rsxFragmentProgramGetConst(e->pbr.fp, "uPt2Pos");
  e->pbr_pt2_col  = rsxFragmentProgramGetConst(e->pbr.fp, "uPt2Col");
  e->pbr_hemi_sky = rsxFragmentProgramGetConst(e->pbr.fp, "uHemiSky");
  e->pbr_hemi_gnd = rsxFragmentProgramGetConst(e->pbr.fp, "uHemiGnd");
  e->pbr_fog_col  = rsxFragmentProgramGetConst(e->pbr.fp, "uFogCol");
  e->pbr_k0       = rsxFragmentProgramGetConst(e->pbr.fp, "uK0");
  e->pbr_k1       = rsxFragmentProgramGetConst(e->pbr.fp, "uK1");
  e->pbr_k2       = rsxFragmentProgramGetConst(e->pbr.fp, "uK2");
  e->pbr_k3       = rsxFragmentProgramGetConst(e->pbr.fp, "uK3");
  e->pbr_k4       = rsxFragmentProgramGetConst(e->pbr.fp, "uK4");

  e->sky_zenith   = rsxFragmentProgramGetConst(e->sky.fp, "uSkyZenith");
  e->sky_horizon  = rsxFragmentProgramGetConst(e->sky.fp, "uSkyHorizon");
  e->sky_ground   = rsxFragmentProgramGetConst(e->sky.fp, "uSkyGround");
  e->sky_sun_dir  = rsxFragmentProgramGetConst(e->sky.fp, "uSunDir");
  e->sky_sun_col  = rsxFragmentProgramGetConst(e->sky.fp, "uSunCol");
  e->sky_k0       = rsxFragmentProgramGetConst(e->sky.fp, "uSkyK0");
  e->sky_k1       = rsxFragmentProgramGetConst(e->sky.fp, "uSkyK1");

  e->unlit_params = rsxFragmentProgramGetConst(e->unlit.fp, "uUnlitParams");
  e->unlit_k0     = rsxFragmentProgramGetConst(e->unlit.fp, "uUnlitK0");

  e->sky_vb = (SkyVert *)rsxMemalign(64, 6 * sizeof(SkyVert));
  e->bloom_vb = (SkyVert *)rsxMemalign(64, 6 * sizeof(SkyVert));
  e->draws = (Rsx3dDrawCmd *)calloc(RSX3D_MAX_DRAWS, sizeof(Rsx3dDrawCmd));
  e->instances = (Rsx3dInstance *)calloc(RSX3D_MAX_INSTANCES, sizeof(Rsx3dInstance));
  if (!e->sky_vb || !e->bloom_vb || !e->draws || !e->instances) {
    pocket_rsx3d_destroy(e);
    return NULL;
  }
  const SkyVert quad[6] = {
    {-1.0f, -1.0f, 0.9999f, 1.0f},
    { 1.0f, -1.0f, 0.9999f, 1.0f},
    { 1.0f,  1.0f, 0.9999f, 1.0f},
    {-1.0f, -1.0f, 0.9999f, 1.0f},
    { 1.0f,  1.0f, 0.9999f, 1.0f},
    {-1.0f,  1.0f, 0.9999f, 1.0f},
  };
  memcpy(e->sky_vb, quad, sizeof quad);
  const SkyVert bquad[6] = {
    {-1.0f, -1.0f, 0.0f, 1.0f},
    { 1.0f, -1.0f, 1.0f, 1.0f},
    { 1.0f,  1.0f, 1.0f, 0.0f},
    {-1.0f, -1.0f, 0.0f, 1.0f},
    { 1.0f,  1.0f, 1.0f, 0.0f},
    {-1.0f,  1.0f, 0.0f, 0.0f},
  };
  memcpy(e->bloom_vb, bquad, sizeof bquad);
  rsx3d_barrier();
  rsxAddressToOffset(e->sky_vb, &e->sky_vb_offset);
  rsxAddressToOffset(e->bloom_vb, &e->bloom_vb_offset);

  /* Optional quarter-resolution (480x270) HDR Bloom pipeline. */
  if (sh->bloom_vp && sh->bloom_extract_fp && sh->bloom_blur_fp && sh->bloom_comp_fp) {
    if (load_program(&e->bloom_extract, sh->bloom_vp, sh->bloom_vp_size,
                     sh->bloom_extract_fp, sh->bloom_extract_fp_size) &&
        load_program(&e->bloom_blur, sh->bloom_vp, sh->bloom_vp_size,
                     sh->bloom_blur_fp, sh->bloom_blur_fp_size) &&
        load_program(&e->bloom_comp, sh->bloom_vp, sh->bloom_vp_size,
                     sh->bloom_comp_fp, sh->bloom_comp_fp_size)) {
      e->be_params = rsxFragmentProgramGetConst(e->bloom_extract.fp, "uParams");
      e->be_k0     = rsxFragmentProgramGetConst(e->bloom_extract.fp, "uK0");
      e->be_k1     = rsxFragmentProgramGetConst(e->bloom_extract.fp, "uK1");
      e->bb_step   = rsxFragmentProgramGetConst(e->bloom_blur.fp,    "uStep");
      e->bb_w0     = rsxFragmentProgramGetConst(e->bloom_blur.fp,    "uW0");
      e->bb_w1     = rsxFragmentProgramGetConst(e->bloom_blur.fp,    "uW1");
      e->bc_bloom  = rsxFragmentProgramGetConst(e->bloom_comp.fp,    "uBloom");

      u32 bpitch = align_up(RSX3D_BLOOM_W * 4u, 64u);
      size_t bbytes = (size_t)bpitch * RSX3D_BLOOM_H;
      Rsx3dTexture *bts[2] = {&e->bloom_a, &e->bloom_b};
      bool bok = true;
      for (int i = 0; i < 2; i++) {
        void *mem = rsxMemalign(128, bbytes);
        if (!mem) { bok = false; break; }
        memset(mem, 0, bbytes);
        u32 off = 0;
        rsxAddressToOffset(mem, &off);
        memset(&bts[i]->gcm, 0, sizeof bts[i]->gcm);
        bts[i]->gcm.format = GCM_TEXTURE_FORMAT_A8R8G8B8 | GCM_TEXTURE_FORMAT_LIN | GCM_TEXTURE_FORMAT_NRM;
        bts[i]->gcm.mipmap = 1;
        bts[i]->gcm.dimension = GCM_TEXTURE_DIMS_2D;
        bts[i]->gcm.cubemap = GCM_FALSE;
        bts[i]->gcm.remap = GCM_TEXTURE_REMAP_MODE(
          GCM_TEXTURE_REMAP_ORDER_XYXY,
          GCM_TEXTURE_REMAP_COLOR_A, GCM_TEXTURE_REMAP_COLOR_R,
          GCM_TEXTURE_REMAP_COLOR_G, GCM_TEXTURE_REMAP_COLOR_B,
          GCM_TEXTURE_REMAP_TYPE_REMAP, GCM_TEXTURE_REMAP_TYPE_REMAP,
          GCM_TEXTURE_REMAP_TYPE_REMAP, GCM_TEXTURE_REMAP_TYPE_REMAP);
        bts[i]->gcm.width = RSX3D_BLOOM_W;
        bts[i]->gcm.height = RSX3D_BLOOM_H;
        bts[i]->gcm.depth = 1;
        bts[i]->gcm.location = GCM_LOCATION_RSX;
        bts[i]->gcm.pitch = bpitch;
        bts[i]->gcm.offset = off;
        bts[i]->vram = mem;
        bts[i]->vram_bytes = bbytes;
        bts[i]->repeat = false;
        bts[i]->linear = true;
        bts[i]->used = true;
      }
      e->has_bloom = bok;
    }
  }
  e->bloom_enabled = false;
  e->bloom_threshold = 0.58f;
  e->bloom_intensity = 0.55f;

  if (sh->earth_fp && sh->earth_fp_size > 0 &&
      load_program(&e->earth, sh->pbr_vp, sh->pbr_vp_size, sh->earth_fp, sh->earth_fp_size)) {
    e->e_cam_pos  = rsxFragmentProgramGetConst(e->earth.fp, "uCamPos");
    e->e_sun_dir  = rsxFragmentProgramGetConst(e->earth.fp, "uSunDir");
    e->e_sun_col  = rsxFragmentProgramGetConst(e->earth.fp, "uSunCol");
    e->e_atmo_day = rsxFragmentProgramGetConst(e->earth.fp, "uAtmoDay");
    e->e_atmo_twi = rsxFragmentProgramGetConst(e->earth.fp, "uAtmoTwi");
    e->e_k0       = rsxFragmentProgramGetConst(e->earth.fp, "uK0");
    e->e_k1       = rsxFragmentProgramGetConst(e->earth.fp, "uK1");
    e->e_k2       = rsxFragmentProgramGetConst(e->earth.fp, "uK2");
    e->e_k3       = rsxFragmentProgramGetConst(e->earth.fp, "uK3");
    e->e_k4       = rsxFragmentProgramGetConst(e->earth.fp, "uK4");
    e->has_earth = true;
  }
  if (sh->atmo_fp && sh->atmo_fp_size > 0 &&
      load_program(&e->atmo, sh->pbr_vp, sh->pbr_vp_size, sh->atmo_fp, sh->atmo_fp_size)) {
    e->a_cam_pos  = rsxFragmentProgramGetConst(e->atmo.fp, "uCamPos");
    e->a_sun_dir  = rsxFragmentProgramGetConst(e->atmo.fp, "uSunDir");
    e->a_atmo_day = rsxFragmentProgramGetConst(e->atmo.fp, "uAtmoDay");
    e->a_atmo_twi = rsxFragmentProgramGetConst(e->atmo.fp, "uAtmoTwi");
    e->a_k0       = rsxFragmentProgramGetConst(e->atmo.fp, "uK0");
    e->a_k1       = rsxFragmentProgramGetConst(e->atmo.fp, "uK1");
    e->has_atmo = true;
  }
  if (sh->scene_vp && sh->scene_vp_size > 0 && sh->scene_fp && sh->scene_fp_size > 0 &&
      load_program(&e->scene, sh->scene_vp, sh->scene_vp_size, sh->scene_fp, sh->scene_fp_size)) {
    e->sc_cam_pos   = rsxFragmentProgramGetConst(e->scene.fp, "uCamPos");
    e->sc_pt0_pos   = rsxFragmentProgramGetConst(e->scene.fp, "uPt0Pos");
    e->sc_pt0_col   = rsxFragmentProgramGetConst(e->scene.fp, "uPt0Col");
    e->sc_pt1_pos   = rsxFragmentProgramGetConst(e->scene.fp, "uPt1Pos");
    e->sc_pt1_col   = rsxFragmentProgramGetConst(e->scene.fp, "uPt1Col");
    e->sc_pt2_pos   = rsxFragmentProgramGetConst(e->scene.fp, "uPt2Pos");
    e->sc_pt2_col   = rsxFragmentProgramGetConst(e->scene.fp, "uPt2Col");
    e->sc_fog_col   = rsxFragmentProgramGetConst(e->scene.fp, "uFogCol");
    e->sc_lm_params = rsxFragmentProgramGetConst(e->scene.fp, "uLmParams");
    e->sc_k0        = rsxFragmentProgramGetConst(e->scene.fp, "uK0");
    e->sc_k1        = rsxFragmentProgramGetConst(e->scene.fp, "uK1");
    e->sc_k2        = rsxFragmentProgramGetConst(e->scene.fp, "uK2");
    e->sc_k3        = rsxFragmentProgramGetConst(e->scene.fp, "uK3");
    e->sc_hemi      = rsxFragmentProgramGetConst(e->scene.fp, "uHemi");
    e->has_scene = true;
  }
  if (sh->scene_vp && sh->scene_vp_size > 0 && sh->scene_fast_fp && sh->scene_fast_fp_size > 0 &&
      load_program(&e->scene_fast, sh->scene_vp, sh->scene_vp_size, sh->scene_fast_fp, sh->scene_fast_fp_size)) {
    e->sf_cam_pos   = rsxFragmentProgramGetConst(e->scene_fast.fp, "uCamPos");
    e->sf_fog_col   = rsxFragmentProgramGetConst(e->scene_fast.fp, "uFogCol");
    e->sf_lm_params = rsxFragmentProgramGetConst(e->scene_fast.fp, "uLmParams");
    e->sf_k0        = rsxFragmentProgramGetConst(e->scene_fast.fp, "uK0");
    e->sf_k1        = rsxFragmentProgramGetConst(e->scene_fast.fp, "uK1");
    e->sf_k3        = rsxFragmentProgramGetConst(e->scene_fast.fp, "uK3");
    e->sf_hemi      = rsxFragmentProgramGetConst(e->scene_fast.fp, "uHemi");
    e->has_scene_fast = true;
  }
  /* Allocate native 1280x720 offscreen color + Z24S8 target for 2.25x faster PS3 3D rendering
   * with RSX hardware bilinear upscale to 1080p TV + crisp 1080p Retina 2D HUD! */
  {
    u32 p720 = align_up(RSX3D_720_W * 4u, 64u);
    size_t sz720 = (size_t)p720 * RSX3D_720_H;
    void *c720 = rsxMemalign(128, sz720);
    void *z720 = rsxMemalign(128, sz720);
    if (c720 && z720) {
      memset(c720, 0, sz720);
      memset(z720, 0, sz720);
      u32 coff = 0, zoff = 0;
      rsxAddressToOffset(c720, &coff);
      rsxAddressToOffset(z720, &zoff);
      memset(&e->scene720_color.gcm, 0, sizeof e->scene720_color.gcm);
      e->scene720_color.gcm.format = GCM_TEXTURE_FORMAT_A8R8G8B8 | GCM_TEXTURE_FORMAT_LIN | GCM_TEXTURE_FORMAT_NRM;
      e->scene720_color.gcm.mipmap = 1;
      e->scene720_color.gcm.dimension = GCM_TEXTURE_DIMS_2D;
      e->scene720_color.gcm.cubemap = GCM_FALSE;
      e->scene720_color.gcm.remap = GCM_TEXTURE_REMAP_MODE(
        GCM_TEXTURE_REMAP_ORDER_XYXY,
        GCM_TEXTURE_REMAP_COLOR_A, GCM_TEXTURE_REMAP_COLOR_R,
        GCM_TEXTURE_REMAP_COLOR_G, GCM_TEXTURE_REMAP_COLOR_B,
        GCM_TEXTURE_REMAP_TYPE_REMAP, GCM_TEXTURE_REMAP_TYPE_REMAP,
        GCM_TEXTURE_REMAP_TYPE_REMAP, GCM_TEXTURE_REMAP_TYPE_REMAP);
      e->scene720_color.gcm.width = RSX3D_720_W;
      e->scene720_color.gcm.height = RSX3D_720_H;
      e->scene720_color.gcm.depth = 1;
      e->scene720_color.gcm.location = GCM_LOCATION_RSX;
      e->scene720_color.gcm.pitch = p720;
      e->scene720_color.gcm.offset = coff;
      e->scene720_color.vram = c720;
      e->scene720_color.vram_bytes = sz720;
      e->scene720_color.repeat = false;
      e->scene720_color.linear = true;
      e->scene720_color.used = true;
      e->scene720_depth = z720;
      e->scene720_depth_offset = zoff;
      e->scene720_depth_pitch = p720;
      e->has_scene720 = true;
    } else {
      if (c720) rsxFree(c720);
      if (z720) rsxFree(z720);
    }
  }
  e->p3s_draw = true;
  e->p3s_gi_enabled = true;
  e->p3s_frustum_cull = true;
  e->p3s_render_720p = true;
  e->p3s_exposure_scale = 1.0f;
  e->p3s_emissive_scale = 1.0f;

  uint8_t white[4 * 4 * 4];
  memset(white, 0xFF, sizeof white);
  uint8_t flat_nrm[4 * 4 * 4];
  for (int i = 0; i < 16; i++) {
    flat_nrm[i * 4 + 0] = 128;
    flat_nrm[i * 4 + 1] = 128;
    flat_nrm[i * 4 + 2] = 255;
    flat_nrm[i * 4 + 3] = 255;
  }
  if (!upload_pixel_tex(&e->white_tex, white, 4, 4, 4u, true, false) ||
      !upload_pixel_tex(&e->flat_normal_tex, flat_nrm, 4, 4, 4u, true, false) ||
      !create_default_env_map(&e->default_env_tex)) {
    pocket_rsx3d_destroy(e);
    return NULL;
  }
  e->tex_dirty = true;
  return e;
}

void pocket_rsx3d_reset(pocket_rsx3d *e) {
  if (!e) return;
  for (uint32_t i = 0; i < RSX3D_MAX_GEOMS; i++) {
    if (e->geoms[i].used) {
      if (e->geoms[i].vb) rsxFree(e->geoms[i].vb);
      if (e->geoms[i].ib) rsxFree(e->geoms[i].ib);
      memset(&e->geoms[i], 0, sizeof e->geoms[i]);
    }
  }
  for (uint32_t i = 0; i < RSX3D_MAX_TEXS; i++) {
    if (e->texs[i].used) free_tex(&e->texs[i]);
  }
  pocket_rsx3d_unload_scene(e);
  e->draw_count = 0;
  e->instance_count = 0;
  e->frame_ready = false;
  e->recording = false;
  e->mirror_enabled = false;
  e->sky_enabled = false;
  e->env_tex_id = 0;
  e->tex_dirty = true;
  memset(&e->stats, 0, sizeof e->stats);
}

void pocket_rsx3d_destroy(pocket_rsx3d *e) {
  if (!e) return;
  pocket_rsx3d_reset(e);
  free_tex(&e->white_tex);
  free_tex(&e->flat_normal_tex);
  free_tex(&e->default_env_tex);
  free_tex(&e->bloom_a);
  free_tex(&e->bloom_b);
  free_tex(&e->scene720_color);
  if (e->scene720_depth) rsxFree(e->scene720_depth);
  if (e->sky_vb) rsxFree(e->sky_vb);
  if (e->bloom_vb) rsxFree(e->bloom_vb);
  free(e->draws);
  free(e->instances);
  destroy_program(&e->pbr);
  destroy_program(&e->sky);
  destroy_program(&e->unlit);
  destroy_program(&e->bloom_extract);
  destroy_program(&e->bloom_blur);
  destroy_program(&e->bloom_comp);
  destroy_program(&e->earth);
  destroy_program(&e->atmo);
  destroy_program(&e->scene);
  destroy_program(&e->scene_fast);
  free(e);
}

uint32_t pocket_rsx3d_create_geometry(pocket_rsx3d *e,
                                      const Rsx3dVertex *verts, uint32_t vert_count,
                                      const uint32_t *indices32, const uint16_t *indices16,
                                      uint32_t index_count) {
  if (!e || !verts || vert_count == 0) return 0;
  uint32_t slot = 0;
  for (uint32_t i = 1; i < RSX3D_MAX_GEOMS; i++) {
    if (!e->geoms[i].used) { slot = i; break; }
  }
  if (!slot) return 0;

  size_t vb_bytes = align_up((u32)(vert_count * sizeof(Rsx3dVertex)), 64u);
  Rsx3dVertex *vb = (Rsx3dVertex *)rsxMemalign(64, vb_bytes);
  if (!vb) return 0;
  memcpy(vb, verts, vert_count * sizeof(Rsx3dVertex));

  void *ib = NULL;
  u32 ib_offset = 0;
  u8 ib_type = GCM_INDEX_TYPE_16B;
  size_t ib_bytes = 0;

  if (index_count > 0 && (indices16 || indices32)) {
    if (indices16) {
      ib_type = GCM_INDEX_TYPE_16B;
      ib_bytes = align_up(index_count * 2u, 64u);
      ib = rsxMemalign(64, ib_bytes);
      if (!ib) { rsxFree(vb); return 0; }
      memcpy(ib, indices16, index_count * 2u);
    } else {
      ib_type = GCM_INDEX_TYPE_32B;
      ib_bytes = align_up(index_count * 4u, 64u);
      ib = rsxMemalign(64, ib_bytes);
      if (!ib) { rsxFree(vb); return 0; }
      memcpy(ib, indices32, index_count * 4u);
    }
    rsxAddressToOffset(ib, &ib_offset);
  }
  rsx3d_barrier();

  Rsx3dGeom *g = &e->geoms[slot];
  memset(g, 0, sizeof *g);
  g->used = true;
  g->vb = vb;
  rsxAddressToOffset(vb, &g->vb_offset);
  g->vert_count = vert_count;
  g->vert_cap = vert_count;
  g->ib = ib;
  g->ib_offset = ib_offset;
  g->index_count = ib ? index_count : 0;
  g->index_type = ib_type;
  g->vram_bytes = vb_bytes + ib_bytes;
  return slot;
}

bool pocket_rsx3d_update_geometry(pocket_rsx3d *e, uint32_t geo_id,
                                  const Rsx3dVertex *verts, uint32_t vert_count) {
  if (!e || geo_id == 0 || geo_id >= RSX3D_MAX_GEOMS || !verts || vert_count == 0) return false;
  Rsx3dGeom *g = &e->geoms[geo_id];
  if (!g->used) return false;
  if (vert_count > g->vert_cap) {
    size_t vb_bytes = align_up((u32)(vert_count * sizeof(Rsx3dVertex)), 64u);
    Rsx3dVertex *vb = (Rsx3dVertex *)rsxMemalign(64, vb_bytes);
    if (!vb) return false;
    size_t old_vb_bytes = align_up((u32)(g->vert_cap * sizeof(Rsx3dVertex)), 64u);
    rsxFree(g->vb);
    g->vb = vb;
    rsxAddressToOffset(vb, &g->vb_offset);
    g->vert_cap = vert_count;
    g->vram_bytes = (g->vram_bytes - old_vb_bytes) + vb_bytes;
  }
  memcpy(g->vb, verts, vert_count * sizeof(Rsx3dVertex));
  g->vert_count = vert_count;
  rsx3d_barrier();
  return true;
}

uint32_t pocket_rsx3d_create_dynamic_geometry(pocket_rsx3d *e, uint32_t max_verts) {
  if (!e || max_verts == 0) return 0;
  uint32_t slot = 0;
  for (uint32_t i = 1; i < RSX3D_MAX_GEOMS; i++) {
    if (!e->geoms[i].used) { slot = i; break; }
  }
  if (!slot) return 0;
  size_t vb_bytes = align_up((u32)(max_verts * sizeof(Rsx3dVertex)), 64u);
  Rsx3dVertex *vb = (Rsx3dVertex *)rsxMemalign(64, vb_bytes);
  if (!vb) return 0;
  memset(vb, 0, vb_bytes);
  rsx3d_barrier();
  Rsx3dGeom *g = &e->geoms[slot];
  memset(g, 0, sizeof *g);
  g->used = true;
  g->vb = vb;
  rsxAddressToOffset(vb, &g->vb_offset);
  g->vert_count = 0;
  g->vert_cap = max_verts;
  g->vram_bytes = vb_bytes;
  return slot;
}

Rsx3dVertex *pocket_rsx3d_map_geometry_vb(pocket_rsx3d *e, uint32_t geo_id, uint32_t *out_cap) {
  if (!e || geo_id == 0 || geo_id >= RSX3D_MAX_GEOMS || !e->geoms[geo_id].used) return NULL;
  if (out_cap) *out_cap = e->geoms[geo_id].vert_cap;
  return e->geoms[geo_id].vb;
}

void pocket_rsx3d_commit_geometry_vb(pocket_rsx3d *e, uint32_t geo_id, uint32_t vert_count) {
  if (!e || geo_id == 0 || geo_id >= RSX3D_MAX_GEOMS || !e->geoms[geo_id].used) return;
  Rsx3dGeom *g = &e->geoms[geo_id];
  if (vert_count > g->vert_cap) vert_count = g->vert_cap;
  g->vert_count = vert_count;
  rsx3d_barrier();
}

void pocket_rsx3d_dispose_geometry(pocket_rsx3d *e, uint32_t geo_id) {
  if (!e || geo_id == 0 || geo_id >= RSX3D_MAX_GEOMS) return;
  Rsx3dGeom *g = &e->geoms[geo_id];
  if (!g->used) return;
  if (g->vb) rsxFree(g->vb);
  if (g->ib) rsxFree(g->ib);
  memset(g, 0, sizeof *g);
}

uint32_t pocket_rsx3d_create_texture(pocket_rsx3d *e,
                                     const uint8_t *pixels, uint32_t width, uint32_t height,
                                     uint32_t channels, bool repeat, bool linear) {
  if (!e || !pixels || width == 0 || height == 0 || width > 2048 || height > 2048 ||
      (channels != 3u && channels != 4u)) return 0;
  uint32_t slot = 0;
  for (uint32_t i = 1; i < RSX3D_MAX_TEXS; i++) {
    if (!e->texs[i].used) { slot = i; break; }
  }
  if (!slot) return 0;
  if (!upload_pixel_tex(&e->texs[slot], pixels, width, height, channels, repeat, linear)) return 0;
  e->tex_dirty = true;
  return slot;
}

void pocket_rsx3d_dispose_texture(pocket_rsx3d *e, uint32_t tex_id) {
  if (!e || tex_id == 0 || tex_id >= RSX3D_MAX_TEXS) return;
  if (e->texs[tex_id].used) {
    free_tex(&e->texs[tex_id]);
    e->tex_dirty = true;
  }
}

void pocket_rsx3d_begin_frame(pocket_rsx3d *e, float r, float g, float b, float a) {
  if (!e) return;
  e->recording = true;
  e->draw_count = 0;
  e->instance_count = 0;
  e->sky_enabled = false;
  e->mirror_enabled = false;
  e->env_tex_id = 0;

  u32 cr = (u32)(clampf(r, 0.0f, 1.0f) * 255.0f);
  u32 cg = (u32)(clampf(g, 0.0f, 1.0f) * 255.0f);
  u32 cb = (u32)(clampf(b, 0.0f, 1.0f) * 255.0f);
  u32 ca = (u32)(clampf(a, 0.0f, 1.0f) * 255.0f);
  e->clear_argb = (ca << 24) | (cr << 16) | (cg << 8) | cb;

  /* Safe default lighting & fog. */
  e->dir_dir[0] = 0.577f; e->dir_dir[1] = 0.577f; e->dir_dir[2] = 0.577f; e->dir_dir[3] = 0.0f;
  e->dir_col[0] = 1.0f;   e->dir_col[1] = 0.98f;  e->dir_col[2] = 0.95f;  e->dir_col[3] = 0.0f;
  memset(e->pt_pos, 0, sizeof e->pt_pos);
  memset(e->pt_col, 0, sizeof e->pt_col);
  e->hemi_sky[0] = 0.25f; e->hemi_sky[1] = 0.30f; e->hemi_sky[2] = 0.40f; e->hemi_sky[3] = 0.0f;
  e->hemi_gnd[0] = 0.08f; e->hemi_gnd[1] = 0.08f; e->hemi_gnd[2] = 0.10f; e->hemi_gnd[3] = 0.0f;
  e->fog_col[0]  = r;     e->fog_col[1]  = g;     e->fog_col[2]  = b;     e->fog_col[3]  = 0.0f;
}

void pocket_rsx3d_set_sky(pocket_rsx3d *e, bool enabled,
                          const float zenith[3], const float horizon[3], const float ground[3],
                          const float sun_dir[3], const float sun_col[3]) {
  if (!e) return;
  e->sky_enabled = enabled;
  if (!enabled) return;
  memcpy(e->sky_zenith_val, zenith, 12);   e->sky_zenith_val[3] = 1.0f;
  memcpy(e->sky_horizon_val, horizon, 12); e->sky_horizon_val[3] = 1.0f;
  memcpy(e->sky_ground_val, ground, 12);   e->sky_ground_val[3] = 1.0f;
  memcpy(e->sky_sun_dir_val, sun_dir, 12); e->sky_sun_dir_val[3] = 0.0f;
  memcpy(e->sky_sun_col_val, sun_col, 12); e->sky_sun_col_val[3] = 0.0f;
}

void pocket_rsx3d_set_camera(pocket_rsx3d *e,
                             const float view_proj_cm[16],
                             const float cam_pos[3],
                             const float cam_right[3],
                             const float cam_up[3],
                             const float cam_fwd[3],
                             float tan_half_fov, float aspect, float exposure) {
  if (!e) return;
  memcpy(e->view_proj_cm, view_proj_cm, 64);
  e->cam_pos[0] = cam_pos[0]; e->cam_pos[1] = cam_pos[1]; e->cam_pos[2] = cam_pos[2];
  e->cam_pos[3] = exposure > 0.01f ? exposure : 1.0f;
  e->cam_right[0] = cam_right[0]; e->cam_right[1] = cam_right[1]; e->cam_right[2] = cam_right[2]; e->cam_right[3] = 0.0f;
  e->cam_up[0] = cam_up[0]; e->cam_up[1] = cam_up[1]; e->cam_up[2] = cam_up[2]; e->cam_up[3] = 0.0f;
  e->cam_fwd[0] = cam_fwd[0]; e->cam_fwd[1] = cam_fwd[1]; e->cam_fwd[2] = cam_fwd[2]; e->cam_fwd[3] = 0.0f;
  e->tan_half_fov = tan_half_fov;
  e->aspect = aspect;
}

void pocket_rsx3d_set_lights(pocket_rsx3d *e,
                             const float dir_dir[3], const float dir_col[3],
                             const float pt_pos[3][4], const float pt_col[3][4],
                             const float hemi_sky[3], const float hemi_gnd[3]) {
  if (!e) return;
  memcpy(e->dir_dir, dir_dir, 12); e->dir_dir[3] = 0.0f;
  memcpy(e->dir_col, dir_col, 12); e->dir_col[3] = 0.0f;
  memcpy(e->pt_pos, pt_pos, sizeof e->pt_pos);
  memcpy(e->pt_col, pt_col, sizeof e->pt_col);
  memcpy(e->hemi_sky, hemi_sky, 12); e->hemi_sky[3] = 0.0f;
  memcpy(e->hemi_gnd, hemi_gnd, 12); e->hemi_gnd[3] = 0.0f;
}

void pocket_rsx3d_set_fog(pocket_rsx3d *e, const float fog_rgb[3], float exp2_density) {
  if (!e) return;
  e->fog_col[0] = fog_rgb[0];
  e->fog_col[1] = fog_rgb[1];
  e->fog_col[2] = fog_rgb[2];
  e->fog_col[3] = exp2_density >= 0.0f ? exp2_density : 0.0f;
}

void pocket_rsx3d_set_environment(pocket_rsx3d *e, uint32_t env_tex_id) {
  if (!e) return;
  e->env_tex_id = env_tex_id;
}

void pocket_rsx3d_set_bloom(pocket_rsx3d *e, bool enabled, float threshold, float intensity) {
  if (!e) return;
  e->bloom_enabled = enabled;
  e->bloom_threshold = clampf(threshold, 0.05f, 2.0f);
  e->bloom_intensity = clampf(intensity, 0.0f, 3.0f);
}

void pocket_rsx3d_set_mirror(pocket_rsx3d *e, bool enabled,
                             float plane_y, float reflectivity,
                             uint32_t geo_id, uint32_t tex_id,
                             const float model_cm[16],
                             const float base_color[4],
                             const float material[4],
                             const float uv_xform[4]) {
  if (!e) return;
  e->mirror_enabled = enabled;
  if (!enabled) return;
  e->mirror_y = plane_y;
  e->mirror_reflectivity = clampf(reflectivity, 0.0f, 0.95f);
  e->mirror_geo_id = geo_id;
  e->mirror_tex_id = tex_id;
  memcpy(e->mirror_model, model_cm, 64);
  memcpy(e->mirror_color, base_color, 16);
  memcpy(e->mirror_material, material, 16);
  memcpy(e->mirror_uv, uv_xform, 16);
}

void pocket_rsx3d_draw_mesh(pocket_rsx3d *e,
                            uint32_t geo_id, uint32_t tex_id,
                            uint32_t mr_tex_id, uint32_t emissive_tex_id,
                            uint32_t normal_tex_id,
                            const float model_cm[16],
                            const float base_color[4],
                            const float emissive[3],
                            float roughness, float metalness, float env_intensity,
                            const float uv_xform[4],
                            uint32_t flags) {
  if (!e || !e->recording || e->draw_count >= RSX3D_MAX_DRAWS) return;
  if (geo_id == 0 || geo_id >= RSX3D_MAX_GEOMS || !e->geoms[geo_id].used) return;
  Rsx3dDrawCmd *c = &e->draws[e->draw_count++];
  memset(c, 0, sizeof *c);
  c->kind = CMD_MESH;
  c->prim_type = RSX3D_PRIM_TRIANGLES;
  c->geo_id = geo_id;
  c->tex_id = tex_id;
  c->mr_tex_id = mr_tex_id;
  c->emissive_tex_id = emissive_tex_id;
  c->normal_tex_id = normal_tex_id;
  c->flags = flags;
  memcpy(c->model, model_cm, 64);
  memcpy(c->base_color, base_color, 16);
  c->emissive[0] = emissive[0];
  c->emissive[1] = emissive[1];
  c->emissive[2] = emissive[2];
  c->emissive[3] = (flags & RSX3D_FLAG_UNLIT) ? 1.0f : 0.0f;
  c->material[0] = roughness;
  c->material[1] = metalness;
  c->material[2] = env_intensity;
  c->material[3] = (flags & RSX3D_FLAG_NORMAL_VIS) ? 1.0f : 0.0f;
  memcpy(c->uv_xform, uv_xform, 16);
}

void pocket_rsx3d_draw_instanced(pocket_rsx3d *e,
                                 uint32_t geo_id, uint32_t tex_id,
                                 const float *matrices_cm, const float *colors_rgb,
                                 uint32_t count,
                                 const float base_color[4],
                                 const float emissive[3],
                                 float roughness, float metalness, float env_intensity,
                                 const float uv_xform[4],
                                 uint32_t flags) {
  if (!e || !e->recording || !matrices_cm || count == 0) return;
  if (e->draw_count >= RSX3D_MAX_DRAWS) return;
  if (geo_id == 0 || geo_id >= RSX3D_MAX_GEOMS || !e->geoms[geo_id].used) return;

  uint32_t avail = RSX3D_MAX_INSTANCES - e->instance_count;
  if (count > avail) count = avail;
  if (count == 0) return;

  uint32_t start = e->instance_count;
  for (uint32_t i = 0; i < count; i++) {
    Rsx3dInstance *inst = &e->instances[start + i];
    memcpy(inst->model, matrices_cm + (size_t)i * 16u, 64);
    if (colors_rgb) {
      inst->color[0] = colors_rgb[i * 3 + 0] * base_color[0];
      inst->color[1] = colors_rgb[i * 3 + 1] * base_color[1];
      inst->color[2] = colors_rgb[i * 3 + 2] * base_color[2];
      inst->color[3] = base_color[3];
    } else {
      memcpy(inst->color, base_color, 16);
    }
  }
  e->instance_count += count;

  Rsx3dDrawCmd *c = &e->draws[e->draw_count++];
  memset(c, 0, sizeof *c);
  c->kind = CMD_INSTANCED;
  c->prim_type = RSX3D_PRIM_TRIANGLES;
  c->geo_id = geo_id;
  c->tex_id = tex_id;
  c->flags = flags;
  memcpy(c->base_color, base_color, 16);
  c->emissive[0] = emissive[0];
  c->emissive[1] = emissive[1];
  c->emissive[2] = emissive[2];
  c->emissive[3] = (flags & RSX3D_FLAG_UNLIT) ? 1.0f : 0.0f;
  c->material[0] = roughness;
  c->material[1] = metalness;
  c->material[2] = env_intensity;
  c->material[3] = (flags & RSX3D_FLAG_NORMAL_VIS) ? 1.0f : 0.0f;
  memcpy(c->uv_xform, uv_xform, 16);
  c->inst_offset = start;
  c->inst_count = count;
}

void pocket_rsx3d_draw_unlit(pocket_rsx3d *e,
                             uint32_t geo_id, uint32_t prim_type,
                             const float model_cm[16],
                             const float base_color[4],
                             float point_size, float atten_scale,
                             uint32_t flags) {
  if (!e || !e->recording || e->draw_count >= RSX3D_MAX_DRAWS) return;
  if (geo_id == 0 || geo_id >= RSX3D_MAX_GEOMS || !e->geoms[geo_id].used) return;
  Rsx3dDrawCmd *c = &e->draws[e->draw_count++];
  memset(c, 0, sizeof *c);
  c->kind = CMD_UNLIT;
  c->prim_type = (uint8_t)prim_type;
  c->geo_id = geo_id;
  c->flags = flags;
  memcpy(c->model, model_cm, 64);
  memcpy(c->base_color, base_color, 16);
  c->point_size = point_size;
  c->atten_scale = atten_scale;
}

void pocket_rsx3d_end_frame(pocket_rsx3d *e) {
  if (!e) return;
  e->recording = false;
  e->frame_ready = true;
}

static void bind_texture_unit(gcmContextData *ctx, u8 unit, const Rsx3dTexture *t) {
  bool is_albedo = (unit == 0);
  u8 min_filt = t->linear
                  ? (t->gcm.mipmap > 1
                       ? (is_albedo ? GCM_TEXTURE_LINEAR_MIPMAP_LINEAR : GCM_TEXTURE_LINEAR_MIPMAP_NEAREST)
                       : GCM_TEXTURE_LINEAR)
                  : GCM_TEXTURE_NEAREST;
  u8 mag_filt = t->linear ? GCM_TEXTURE_LINEAR : GCM_TEXTURE_NEAREST;
  u16 max_lod = (t->gcm.mipmap > 1) ? (u16)((t->gcm.mipmap - 1) << 8) : 0;
  /* Restrict 4x anisotropic filtering strictly to Albedo (unit 0): 5x less RSX texture bandwidth! */
  u8 aniso = (is_albedo && t->gcm.mipmap > 1) ? GCM_TEXTURE_MAX_ANISO_4 : GCM_TEXTURE_MAX_ANISO_1;
  u8 wrap_s = t->repeat ? GCM_TEXTURE_REPEAT : GCM_TEXTURE_CLAMP_TO_EDGE;
  u8 wrap_t = t->repeat ? GCM_TEXTURE_REPEAT : GCM_TEXTURE_CLAMP_TO_EDGE;
  if (unit == 1) {
    wrap_s = GCM_TEXTURE_REPEAT;
    wrap_t = GCM_TEXTURE_CLAMP_TO_EDGE;
  }
  rsxLoadTexture(ctx, unit, &t->gcm);
  rsxTextureControl(ctx, unit, GCM_TRUE, 0, max_lod, aniso);
  rsxTextureFilter(ctx, unit, 0, min_filt, mag_filt, GCM_TEXTURE_CONVOLUTION_QUINCUNX);
  rsxTextureWrapMode(ctx, unit, wrap_s, wrap_t, GCM_TEXTURE_CLAMP_TO_EDGE,
                     GCM_TEXTURE_UNSIGNED_REMAP_NORMAL, GCM_TEXTURE_ZFUNC_NEVER, 0);
}

static void bind_geom_pbr(gcmContextData *ctx, const Rsx3dGeom *g) {
  rsxBindVertexArrayAttrib(ctx, GCM_VERTEX_ATTRIB_POS, 0,
                           g->vb_offset + (u32)offsetof(Rsx3dVertex, px),
                           sizeof(Rsx3dVertex), 3, GCM_VERTEX_DATA_TYPE_F32, GCM_LOCATION_RSX);
  rsxBindVertexArrayAttrib(ctx, GCM_VERTEX_ATTRIB_NORMAL, 0,
                           g->vb_offset + (u32)offsetof(Rsx3dVertex, nx),
                           sizeof(Rsx3dVertex), 3, GCM_VERTEX_DATA_TYPE_F32, GCM_LOCATION_RSX);
  rsxBindVertexArrayAttrib(ctx, GCM_VERTEX_ATTRIB_COLOR0, 0,
                           g->vb_offset + (u32)offsetof(Rsx3dVertex, r),
                           sizeof(Rsx3dVertex), 4, GCM_VERTEX_DATA_TYPE_F32, GCM_LOCATION_RSX);
  rsxBindVertexArrayAttrib(ctx, GCM_VERTEX_ATTRIB_TEX0, 0,
                           g->vb_offset + (u32)offsetof(Rsx3dVertex, u),
                           sizeof(Rsx3dVertex), 2, GCM_VERTEX_DATA_TYPE_F32, GCM_LOCATION_RSX);
  rsxBindVertexArrayAttrib(ctx, GCM_VERTEX_ATTRIB_TEX1, 0,
                           g->vb_offset + (u32)offsetof(Rsx3dVertex, tx),
                           sizeof(Rsx3dVertex), 4, GCM_VERTEX_DATA_TYPE_F32, GCM_LOCATION_RSX);
}

static void emit_geom_draw(gcmContextData *ctx, const Rsx3dGeom *g, u8 prim, Rsx3dStats *st) {
  uint32_t n = g->ib ? g->index_count : g->vert_count;
  if (g->ib) {
    rsxDrawIndexArray(ctx, prim, g->ib_offset, g->index_count, g->index_type, GCM_LOCATION_RSX);
  } else {
    rsxDrawVertexArray(ctx, prim, 0, g->vert_count);
  }
  st->draw_calls++;
  if (prim == GCM_TYPE_TRIANGLES) st->triangles += n / 3u;
  else if (prim == GCM_TYPE_POINTS) st->points += n;
  else if (prim == GCM_TYPE_LINES) st->lines += n / 2u;
  else if (prim == GCM_TYPE_LINE_STRIP && n > 1) st->lines += n - 1u;
}

/* Strict-aliasing-safe replacement for PSL1GHT's rsxSetFragmentProgramParameter
 * (which ppu-gcc 13 miscompiles for PARAM_FLOAT4, transferring all zeros).
 * Halfword-swaps each float and patches all microcode constant slots GPU-in-order. */
static void set_fp_vec4(gcmContextData *ctx, const rsxFragmentProgram *fp,
                        const rsxProgramConst *param, const float val[4],
                        u32 fp_offset) {
  if (!param || param->index == 0xFFFFFFFFu) return;
  rsxConstOffsetTable *tab = rsxFragmentProgramGetConstOffsetTable(fp, param->index);
  if (!tab || tab->num == 0) return;
  u32 swapped[4];
  for (int i = 0; i < 4; i++) {
    u32 bits = 0;
    memcpy(&bits, &val[i], 4);
    swapped[i] = (bits >> 16) | (bits << 16);
  }
  for (u32 i = 0; i < tab->num; i++) {
    rsxInlineTransfer(ctx, fp_offset + tab->offset[i], swapped, 4, GCM_LOCATION_RSX);
  }
}

static void upload_pbr_uniforms(gcmContextData *ctx, pocket_rsx3d *e,
                                const float cam_pos[4],
                                const float dir_dir[4],
                                const float pt_pos[3][4]) {
  set_fp_vec4(ctx, e->pbr.fp, e->pbr_cam_pos,  cam_pos,     e->pbr.fp_offset);
  set_fp_vec4(ctx, e->pbr.fp, e->pbr_dir_dir,  dir_dir,     e->pbr.fp_offset);
  set_fp_vec4(ctx, e->pbr.fp, e->pbr_dir_col,  e->dir_col,  e->pbr.fp_offset);
  set_fp_vec4(ctx, e->pbr.fp, e->pbr_pt0_pos,  pt_pos[0],   e->pbr.fp_offset);
  set_fp_vec4(ctx, e->pbr.fp, e->pbr_pt0_col,  e->pt_col[0],e->pbr.fp_offset);
  set_fp_vec4(ctx, e->pbr.fp, e->pbr_pt1_pos,  pt_pos[1],   e->pbr.fp_offset);
  set_fp_vec4(ctx, e->pbr.fp, e->pbr_pt1_col,  e->pt_col[1],e->pbr.fp_offset);
  set_fp_vec4(ctx, e->pbr.fp, e->pbr_pt2_pos,  pt_pos[2],   e->pbr.fp_offset);
  set_fp_vec4(ctx, e->pbr.fp, e->pbr_pt2_col,  e->pt_col[2],e->pbr.fp_offset);
  set_fp_vec4(ctx, e->pbr.fp, e->pbr_hemi_sky, e->hemi_sky, e->pbr.fp_offset);
  set_fp_vec4(ctx, e->pbr.fp, e->pbr_hemi_gnd, e->hemi_gnd, e->pbr.fp_offset);
  set_fp_vec4(ctx, e->pbr.fp, e->pbr_fog_col,  e->fog_col,  e->pbr.fp_offset);
  static const float k0[4] = {0.0f, 1.0f, 0.5f, 0.0001f};
  static const float k1[4] = {0.05f, 2.0f, -1.5f, 192.0f};
  static const float k2[4] = {4.0f, 8.0f, 0.0398f, 0.04f};
  static const float k3[4] = {0.25f, 0.75f, -0.48f, 0.14f};
  static const float k4[4] = {2.51f, 0.03f, 2.43f, 0.59f};
  set_fp_vec4(ctx, e->pbr.fp, e->pbr_k0, k0, e->pbr.fp_offset);
  set_fp_vec4(ctx, e->pbr.fp, e->pbr_k1, k1, e->pbr.fp_offset);
  set_fp_vec4(ctx, e->pbr.fp, e->pbr_k2, k2, e->pbr.fp_offset);
  set_fp_vec4(ctx, e->pbr.fp, e->pbr_k3, k3, e->pbr.fp_offset);
  set_fp_vec4(ctx, e->pbr.fp, e->pbr_k4, k4, e->pbr.fp_offset);
  rsxLoadFragmentProgramLocation(ctx, e->pbr.fp, e->pbr.fp_offset, GCM_LOCATION_RSX);
}

static void apply_draw_state(gcmContextData *ctx, uint32_t flags, bool mirrored) {
  if (flags & RSX3D_FLAG_DOUBLE_SIDED) {
    rsxSetCullFaceEnable(ctx, GCM_FALSE);
  } else {
    rsxSetCullFaceEnable(ctx, GCM_TRUE);
    rsxSetFrontFace(ctx, mirrored ? GCM_FRONTFACE_CW : GCM_FRONTFACE_CCW);
    rsxSetCullFace(ctx, (flags & RSX3D_FLAG_BACK_SIDE) ? GCM_CULL_FRONT : GCM_CULL_BACK);
  }

  u32 pmode = (flags & RSX3D_FLAG_WIREFRAME) ? GCM_POLYGON_MODE_LINE : GCM_POLYGON_MODE_FILL;
  rsxSetFrontPolygonMode(ctx, pmode);
  rsxSetBackPolygonMode(ctx, pmode);

  rsxSetDepthTestEnable(ctx, (flags & RSX3D_FLAG_DEPTH_TEST) ? GCM_TRUE : GCM_FALSE);
  rsxSetDepthWriteEnable(ctx, (flags & RSX3D_FLAG_DEPTH_WRITE) ? GCM_TRUE : GCM_FALSE);

  if (flags & RSX3D_FLAG_ADDITIVE) {
    rsxSetBlendEnable(ctx, GCM_TRUE);
    rsxSetBlendFunc(ctx, GCM_SRC_ALPHA, GCM_ONE, GCM_SRC_ALPHA, GCM_ONE);
    rsxSetBlendEquation(ctx, GCM_FUNC_ADD, GCM_FUNC_ADD);
  } else if (flags & RSX3D_FLAG_TRANSPARENT) {
    rsxSetBlendEnable(ctx, GCM_TRUE);
    rsxSetBlendFunc(ctx, GCM_SRC_ALPHA, GCM_ONE_MINUS_SRC_ALPHA,
                    GCM_SRC_ALPHA, GCM_ONE_MINUS_SRC_ALPHA);
    rsxSetBlendEquation(ctx, GCM_FUNC_ADD, GCM_FUNC_ADD);
  } else {
    rsxSetBlendEnable(ctx, GCM_FALSE);
  }
}

static void draw_pbr_list(gcmContextData *ctx, pocket_rsx3d *e,
                          const float vp_cm[16], const float *pre_mul_cm,
                          bool only_reflectable, bool mirrored, bool draw_transparent) {
  uint32_t bound_geo = 0;
  const Rsx3dTexture *bound_tex0 = NULL;
  const Rsx3dTexture *bound_tex2 = NULL;
  const Rsx3dTexture *bound_tex3 = NULL;
  const Rsx3dTexture *bound_tex4 = NULL;
  int active_prog = 0; /* 0 = pbr, 1 = earth, 2 = atmo */

  for (uint32_t i = 0; i < e->draw_count; i++) {
    const Rsx3dDrawCmd *c = &e->draws[i];
    if (c->kind != CMD_MESH && c->kind != CMD_INSTANCED) continue;
    bool is_trans = (c->flags & (RSX3D_FLAG_TRANSPARENT | RSX3D_FLAG_ADDITIVE)) != 0;
    if (is_trans != draw_transparent) continue;
    if (only_reflectable && !(c->flags & RSX3D_FLAG_REFLECTABLE)) continue;

    const Rsx3dGeom *g = &e->geoms[c->geo_id];
    if (!g->used) continue;

    int want_prog = 0;
    if ((c->flags & RSX3D_FLAG_EARTH) && e->has_earth) want_prog = 1;
    else if ((c->flags & RSX3D_FLAG_ATMO) && e->has_atmo) want_prog = 2;

    if (want_prog != active_prog) {
      active_prog = want_prog;
      if (want_prog == 1) {
        static const float ek0[4] = {0.0f, 1.0f, 0.0f, 0.0001f};
        static const float ek1[4] = {2.0f, 0.14f, 0.14f, 2.4f};
        static const float ek2[4] = {3.40f, 2.15f, 1.08f, 0.012f};
        static const float ek3[4] = {2.51f, 0.03f, 2.43f, 0.59f};
        static const float ek4[4] = {0.15f, 0.08f, 3.2f, 140.0f};
        static const float atmo_day[4] = {0.26f, 0.68f, 1.00f, 0.85f};
        static const float atmo_twi[4] = {1.00f, 0.40f, 0.16f, 0.92f};
        set_fp_vec4(ctx, e->earth.fp, e->e_cam_pos,  e->cam_pos, e->earth.fp_offset);
        set_fp_vec4(ctx, e->earth.fp, e->e_sun_dir,  e->dir_dir, e->earth.fp_offset);
        set_fp_vec4(ctx, e->earth.fp, e->e_sun_col,  e->dir_col, e->earth.fp_offset);
        set_fp_vec4(ctx, e->earth.fp, e->e_atmo_day, atmo_day,   e->earth.fp_offset);
        set_fp_vec4(ctx, e->earth.fp, e->e_atmo_twi, atmo_twi,   e->earth.fp_offset);
        set_fp_vec4(ctx, e->earth.fp, e->e_k0,       ek0,        e->earth.fp_offset);
        set_fp_vec4(ctx, e->earth.fp, e->e_k1,       ek1,        e->earth.fp_offset);
        set_fp_vec4(ctx, e->earth.fp, e->e_k2,       ek2,        e->earth.fp_offset);
        set_fp_vec4(ctx, e->earth.fp, e->e_k3,       ek3,        e->earth.fp_offset);
        set_fp_vec4(ctx, e->earth.fp, e->e_k4,       ek4,        e->earth.fp_offset);
        rsxLoadFragmentProgramLocation(ctx, e->earth.fp, e->earth.fp_offset, GCM_LOCATION_RSX);
      } else if (want_prog == 2) {
        static const float ak0[4] = {0.0f, 1.0f, 0.5f, 0.0001f};
        static const float ak1[4] = {2.55f, 0.30f, 1.45f, 1.45f};
        static const float atmo_day[4] = {0.26f, 0.68f, 1.00f, 1.0f};
        static const float atmo_twi[4] = {1.00f, 0.40f, 0.16f, 0.68f};
        set_fp_vec4(ctx, e->atmo.fp, e->a_cam_pos,  e->cam_pos, e->atmo.fp_offset);
        set_fp_vec4(ctx, e->atmo.fp, e->a_sun_dir,  e->dir_dir, e->atmo.fp_offset);
        set_fp_vec4(ctx, e->atmo.fp, e->a_atmo_day, atmo_day,   e->atmo.fp_offset);
        set_fp_vec4(ctx, e->atmo.fp, e->a_atmo_twi, atmo_twi,   e->atmo.fp_offset);
        set_fp_vec4(ctx, e->atmo.fp, e->a_k0,       ak0,        e->atmo.fp_offset);
        set_fp_vec4(ctx, e->atmo.fp, e->a_k1,       ak1,        e->atmo.fp_offset);
        rsxLoadFragmentProgramLocation(ctx, e->atmo.fp, e->atmo.fp_offset, GCM_LOCATION_RSX);
      } else {
        rsxLoadFragmentProgramLocation(ctx, e->pbr.fp, e->pbr.fp_offset, GCM_LOCATION_RSX);
      }
    }

    const Rsx3dTexture *t0 = (c->tex_id > 0 && c->tex_id < RSX3D_MAX_TEXS && e->texs[c->tex_id].used)
                               ? &e->texs[c->tex_id]
                               : &e->white_tex;
    const Rsx3dTexture *t2 = (c->mr_tex_id > 0 && c->mr_tex_id < RSX3D_MAX_TEXS && e->texs[c->mr_tex_id].used)
                               ? &e->texs[c->mr_tex_id]
                               : &e->white_tex;
    const Rsx3dTexture *t3 = (c->emissive_tex_id > 0 && c->emissive_tex_id < RSX3D_MAX_TEXS && e->texs[c->emissive_tex_id].used)
                               ? &e->texs[c->emissive_tex_id]
                               : &e->white_tex;
    const Rsx3dTexture *t4 = (c->normal_tex_id > 0 && c->normal_tex_id < RSX3D_MAX_TEXS && e->texs[c->normal_tex_id].used)
                               ? &e->texs[c->normal_tex_id]
                               : &e->flat_normal_tex;
    if (t0 != bound_tex0) { bound_tex0 = t0; bind_texture_unit(ctx, 0, t0); }
    if (t2 != bound_tex2) { bound_tex2 = t2; bind_texture_unit(ctx, 2, t2); }
    if (t3 != bound_tex3) { bound_tex3 = t3; bind_texture_unit(ctx, 3, t3); }
    if (t4 != bound_tex4) { bound_tex4 = t4; bind_texture_unit(ctx, 4, t4); }
    if (c->geo_id != bound_geo) {
      bound_geo = c->geo_id;
      bind_geom_pbr(ctx, g);
    }

    apply_draw_state(ctx, c->flags, mirrored);

    if (c->kind == CMD_MESH) {
      ensure_fifo_space(ctx, &e->mid_finish_ref, 256u);
      float world_cm[16];
      if (pre_mul_cm) mat4_mul_cm(world_cm, pre_mul_cm, c->model);
      else memcpy(world_cm, c->model, 64);

      float mvp_cm[16];
      mat4_mul_cm(mvp_cm, vp_cm, world_cm);

      float vp_consts[15 * 4];
      mat4_cm_to_rm(vp_consts + 0, mvp_cm);
      mat4_cm_to_rm(vp_consts + 16, world_cm);
      mat3_normal_rows(vp_consts + 32, world_cm);
      memcpy(vp_consts + 44, c->base_color, 16);
      memcpy(vp_consts + 48, c->emissive, 16);
      memcpy(vp_consts + 52, c->material, 16);
      memcpy(vp_consts + 56, c->uv_xform, 16);

      rsxLoadVertexProgramParameterBlock(ctx, 0, 15, vp_consts);
      emit_geom_draw(ctx, g, GCM_TYPE_TRIANGLES, &e->stats);
    } else {
      /* Upload shared material/emissive/uv constants c[12..14] once for all instances! */
      float shared_consts[3 * 4];
      memcpy(shared_consts + 0, c->emissive, 16);
      memcpy(shared_consts + 4, c->material, 16);
      memcpy(shared_consts + 8, c->uv_xform, 16);
      rsxLoadVertexProgramParameterBlock(ctx, 12, 3, shared_consts);

      for (uint32_t k = 0; k < c->inst_count; k++) {
        ensure_fifo_space(ctx, &e->mid_finish_ref, 256u);
        const Rsx3dInstance *inst = &e->instances[c->inst_offset + k];
        float world_cm[16];
        if (pre_mul_cm) mat4_mul_cm(world_cm, pre_mul_cm, inst->model);
        else memcpy(world_cm, inst->model, 64);

        float mvp_cm[16];
        mat4_mul_cm(mvp_cm, vp_cm, world_cm);

        float inst_consts[12 * 4];
        mat4_cm_to_rm(inst_consts + 0, mvp_cm);
        mat4_cm_to_rm(inst_consts + 16, world_cm);
        mat3_normal_rows(inst_consts + 32, world_cm);
        memcpy(inst_consts + 44, inst->color, 16);

        rsxLoadVertexProgramParameterBlock(ctx, 0, 12, inst_consts);
        emit_geom_draw(ctx, g, GCM_TYPE_TRIANGLES, &e->stats);
      }
    }
  }
  if (active_prog != 0) {
    rsxLoadFragmentProgramLocation(ctx, e->pbr.fp, e->pbr.fp_offset, GCM_LOCATION_RSX);
  }
}

static void extract_frustum_planes(const float m[16], float planes[6][4]) {
  float r0[4] = {m[0], m[4], m[8],  m[12]};
  float r1[4] = {m[1], m[5], m[9],  m[13]};
  float r2[4] = {m[2], m[6], m[10], m[14]};
  float r3[4] = {m[3], m[7], m[11], m[15]};
  for (int i = 0; i < 4; i++) {
    planes[0][i] = r3[i] + r0[i]; /* left */
    planes[1][i] = r3[i] - r0[i]; /* right */
    planes[2][i] = r3[i] + r1[i]; /* bottom */
    planes[3][i] = r3[i] - r1[i]; /* top */
    planes[4][i] = r3[i] + r2[i]; /* near */
    planes[5][i] = r3[i] - r2[i]; /* far */
  }
}

static bool aabb_in_frustum(const float planes[6][4], const float mn[3], const float mx[3]) {
  for (int p = 0; p < 6; p++) {
    float a = planes[p][0], b = planes[p][1], c = planes[p][2], d = planes[p][3];
    float px = (a >= 0.0f) ? mx[0] : mn[0];
    float py = (b >= 0.0f) ? mx[1] : mn[1];
    float pz = (c >= 0.0f) ? mx[2] : mn[2];
    if (a * px + b * py + c * pz + d < 0.0f) return false;
  }
  return true;
}

static void draw_p3s_scene(gcmContextData *ctx, pocket_rsx3d *e) {
  Rsx3dScene *sc = &e->p3s;
  if (!sc->loaded || !e->has_scene || !e->p3s_draw || sc->hdr.num_batches == 0) return;

  float planes[6][4];
  extract_frustum_planes(e->view_proj_cm, planes);

  uint32_t vis_opaque = 0;
  uint32_t vis_trans = 0;
  uint32_t total = sc->hdr.num_batches;
  e->stats.total_batches = total;

  /* Partition visible batches: opaque at [0..vis_opaque), transparent at [total-vis_trans..total). */
  for (uint32_t i = 0; i < total; i++) {
    const P3sBatchDesc *b = &sc->batches[i];
    if (b->index_count == 0) continue;
    if (e->p3s_frustum_cull && !aabb_in_frustum(planes, b->aabb_min, b->aabb_max)) {
      e->stats.culled_batches++;
      continue;
    }
    float cx = 0.5f * (b->aabb_min[0] + b->aabb_max[0]) - e->cam_pos[0];
    float cy = 0.5f * (b->aabb_min[1] + b->aabb_max[1]) - e->cam_pos[1];
    float cz = 0.5f * (b->aabb_min[2] + b->aabb_max[2]) - e->cam_pos[2];
    sc->dist_buf[i] = cx * cx + cy * cy + cz * cz;
    if (b->flags & P3S_BATCH_TRANSPARENT) {
      sc->order_buf[total - 1u - vis_trans] = i;
      vis_trans++;
    } else {
      sc->order_buf[vis_opaque++] = i;
    }
  }

  /* Insertion-sort opaque batches front-to-back for RSX Early-Z rejection! */
  for (uint32_t i = 1; i < vis_opaque; i++) {
    uint32_t key = sc->order_buf[i];
    float kd = sc->dist_buf[key];
    uint32_t j = i;
    while (j > 0 && sc->dist_buf[sc->order_buf[j - 1u]] > kd) {
      sc->order_buf[j] = sc->order_buf[j - 1u];
      j--;
    }
    sc->order_buf[j] = key;
  }
  /* Sort transparent batches back-to-front! */
  uint32_t t_base = total - vis_trans;
  for (uint32_t i = 1; i < vis_trans; i++) {
    uint32_t key = sc->order_buf[t_base + i];
    float kd = sc->dist_buf[key];
    uint32_t j = i;
    while (j > 0 && sc->dist_buf[sc->order_buf[t_base + j - 1u]] < kd) {
      sc->order_buf[t_base + j] = sc->order_buf[t_base + j - 1u];
      j--;
    }
    sc->order_buf[t_base + j] = key;
  }

  /* Bind shared scene VP + FP + static vertex buffer once! */
  rsxLoadVertexProgram(ctx, e->scene.vp, e->scene.vp_ucode);

  float cam_u[4] = {
    e->cam_pos[0], e->cam_pos[1], e->cam_pos[2],
    e->cam_pos[3] * e->p3s_exposure_scale
  };
  float lm_scale = e->p3s_gi_enabled ? sc->hdr.lightmap_max : 0.0f;
  float lm_u[4] = {
    lm_scale,
    0.0f,
    e->p3s_gi_enabled ? 1.15f : 0.0f,
    e->p3s_gi_enabled ? 0.06f : 0.55f
  };
  float hemi_u[4] = {
    e->p3s_gi_enabled ? 0.004f : 0.085f,
    e->p3s_gi_enabled ? 0.005f : 0.095f,
    e->p3s_gi_enabled ? 0.008f : 0.125f,
    e->p3s_gi_enabled ? 0.15f  : 0.85f
  };
  static const float k0[4] = {0.0f, 1.0f, 0.5f, 0.0001f};
  static const float k1[4] = {0.05f, 2.0f, 0.04f, 0.14f};
  static const float k2[4] = {0.25f, 0.75f, -0.48f, 1.25f};
  static const float k3[4] = {2.51f, 0.03f, 2.43f, 0.59f};

  set_fp_vec4(ctx, e->scene.fp, e->sc_cam_pos,   cam_u,      e->scene.fp_offset);
  set_fp_vec4(ctx, e->scene.fp, e->sc_fog_col,   e->fog_col, e->scene.fp_offset);
  set_fp_vec4(ctx, e->scene.fp, e->sc_lm_params, lm_u,       e->scene.fp_offset);
  set_fp_vec4(ctx, e->scene.fp, e->sc_k0,        k0,         e->scene.fp_offset);
  set_fp_vec4(ctx, e->scene.fp, e->sc_k1,        k1,         e->scene.fp_offset);
  set_fp_vec4(ctx, e->scene.fp, e->sc_k2,        k2,         e->scene.fp_offset);
  set_fp_vec4(ctx, e->scene.fp, e->sc_k3,        k3,         e->scene.fp_offset);
  set_fp_vec4(ctx, e->scene.fp, e->sc_hemi,      hemi_u,     e->scene.fp_offset);

  if (e->has_scene_fast) {
    set_fp_vec4(ctx, e->scene_fast.fp, e->sf_cam_pos,   cam_u,      e->scene_fast.fp_offset);
    set_fp_vec4(ctx, e->scene_fast.fp, e->sf_fog_col,   e->fog_col, e->scene_fast.fp_offset);
    set_fp_vec4(ctx, e->scene_fast.fp, e->sf_lm_params, lm_u,       e->scene_fast.fp_offset);
    set_fp_vec4(ctx, e->scene_fast.fp, e->sf_k0,        k0,         e->scene_fast.fp_offset);
    set_fp_vec4(ctx, e->scene_fast.fp, e->sf_k1,        k1,         e->scene_fast.fp_offset);
    set_fp_vec4(ctx, e->scene_fast.fp, e->sf_k3,        k3,         e->scene_fast.fp_offset);
    set_fp_vec4(ctx, e->scene_fast.fp, e->sf_hemi,      hemi_u,     e->scene_fast.fp_offset);
  }
  rsxLoadFragmentProgramLocation(ctx, e->scene.fp, e->scene.fp_offset, GCM_LOCATION_RSX);
  int cur_fast = 0;

  /* Upload VP matrix c[0..3] ONCE for the entire scene! */
  float vp_rm[16];
  mat4_cm_to_rm(vp_rm, e->view_proj_cm);
  rsxLoadVertexProgramParameterBlock(ctx, 0, 4, vp_rm);

  /* Bind shared world-space P3sVertex stream ONCE! */
  rsxBindVertexArrayAttrib(ctx, GCM_VERTEX_ATTRIB_POS, 0,
                           sc->vb_offset + (u32)offsetof(P3sVertex, px),
                           sizeof(P3sVertex), 3, GCM_VERTEX_DATA_TYPE_F32, GCM_LOCATION_RSX);
  rsxBindVertexArrayAttrib(ctx, GCM_VERTEX_ATTRIB_NORMAL, 0,
                           sc->vb_offset + (u32)offsetof(P3sVertex, nx),
                           sizeof(P3sVertex), 3, GCM_VERTEX_DATA_TYPE_F32, GCM_LOCATION_RSX);
  rsxBindVertexArrayAttrib(ctx, GCM_VERTEX_ATTRIB_TEX0, 0,
                           sc->vb_offset + (u32)offsetof(P3sVertex, u0),
                           sizeof(P3sVertex), 2, GCM_VERTEX_DATA_TYPE_F32, GCM_LOCATION_RSX);
  rsxBindVertexArrayAttrib(ctx, GCM_VERTEX_ATTRIB_TEX1, 0,
                           sc->vb_offset + (u32)offsetof(P3sVertex, tx),
                           sizeof(P3sVertex), 4, GCM_VERTEX_DATA_TYPE_F32, GCM_LOCATION_RSX);
  rsxBindVertexArrayAttrib(ctx, GCM_VERTEX_ATTRIB_TEX2, 0,
                           sc->vb_offset + (u32)offsetof(P3sVertex, u1),
                           sizeof(P3sVertex), 2, GCM_VERTEX_DATA_TYPE_F32, GCM_LOCATION_RSX);

  /* Bind shared scene Reflection Probe (unit 1) and Cycles Path-Traced Lightmap (unit 5). */
  const Rsx3dTexture *env_t =
    (sc->hdr.envmap_tex_idx < sc->hdr.num_textures && sc->texs[sc->hdr.envmap_tex_idx].used)
      ? &sc->texs[sc->hdr.envmap_tex_idx]
      : &e->default_env_tex;
  const Rsx3dTexture *lm_t =
    (sc->hdr.lightmap_tex_idx < sc->hdr.num_textures && sc->texs[sc->hdr.lightmap_tex_idx].used)
      ? &sc->texs[sc->hdr.lightmap_tex_idx]
      : &e->white_tex;
  bind_texture_unit(ctx, 1, env_t);
  bind_texture_unit(ctx, 5, lm_t);

  const Rsx3dTexture *b0 = NULL, *b2 = NULL, *b3 = NULL, *b4 = NULL;
  int cur_ds = -1, cur_at = -1;
  rsxSetFrontPolygonMode(ctx, GCM_POLYGON_MODE_FILL);
  rsxSetBackPolygonMode(ctx, GCM_POLYGON_MODE_FILL);
  rsxSetDepthTestEnable(ctx, GCM_TRUE);
  rsxSetStencilTestEnable(ctx, GCM_FALSE);
  rsxSetFrontFace(ctx, GCM_FRONTFACE_CCW);
  rsxSetCullFace(ctx, GCM_CULL_BACK);
  rsxSetAlphaFunc(ctx, GCM_GREATER, 0x70);

  for (int pass = 0; pass < 2; pass++) {
    uint32_t start = (pass == 0) ? 0u : t_base;
    uint32_t count = (pass == 0) ? vis_opaque : vis_trans;
    rsxSetDepthWriteEnable(ctx, (pass == 0) ? GCM_TRUE : GCM_FALSE);
    if (pass == 0) {
      rsxSetBlendEnable(ctx, GCM_FALSE);
    } else {
      rsxSetBlendEnable(ctx, GCM_TRUE);
      rsxSetBlendFunc(ctx, GCM_SRC_ALPHA, GCM_ONE_MINUS_SRC_ALPHA,
                      GCM_SRC_ALPHA, GCM_ONE_MINUS_SRC_ALPHA);
      rsxSetBlendEquation(ctx, GCM_FUNC_ADD, GCM_FUNC_ADD);
    }

    for (uint32_t k = 0; k < count; k++) {
      ensure_fifo_space(ctx, &e->mid_finish_ref, 160u);
      const P3sBatchDesc *b = &sc->batches[sc->order_buf[start + k]];

      int ds = (b->flags & P3S_BATCH_DOUBLE_SIDED) ? 1 : 0;
      if (ds != cur_ds) {
        cur_ds = ds;
        rsxSetCullFaceEnable(ctx, ds ? GCM_FALSE : GCM_TRUE);
      }
      int at = (b->flags & P3S_BATCH_ALPHA_TEST) ? 1 : 0;
      if (at != cur_at) {
        cur_at = at;
        rsxSetAlphaTestEnable(ctx, at ? GCM_TRUE : GCM_FALSE);
      }

      /* 2-tier shader dispatch: compiler-tagged matte non-emissive batches use 40-instr 2-tex fast shader! */
      int want_fast = (e->has_scene_fast &&
                       !(b->flags & P3S_BATCH_EMISSIVE) &&
                       ((b->flags & P3S_BATCH_FAST_MATTE) ||
                        (b->material[0] > 0.58f && b->material[1] < 0.25f))) ? 1 : 0;
      if (want_fast != cur_fast) {
        cur_fast = want_fast;
        if (want_fast) {
          rsxLoadFragmentProgramLocation(ctx, e->scene_fast.fp, e->scene_fast.fp_offset, GCM_LOCATION_RSX);
        } else {
          rsxLoadFragmentProgramLocation(ctx, e->scene.fp, e->scene.fp_offset, GCM_LOCATION_RSX);
        }
      }

      const Rsx3dTexture *t0 = (b->albedo_tex < sc->hdr.num_textures && sc->texs[b->albedo_tex].used)
                                 ? &sc->texs[b->albedo_tex] : &e->white_tex;
      if (t0 != b0) { b0 = t0; bind_texture_unit(ctx, 0, t0); }
      if (!want_fast) {
        const Rsx3dTexture *t2 = (b->mr_tex < sc->hdr.num_textures && sc->texs[b->mr_tex].used)
                                   ? &sc->texs[b->mr_tex] : &e->white_tex;
        const Rsx3dTexture *t3 = (b->emissive_tex < sc->hdr.num_textures && sc->texs[b->emissive_tex].used)
                                   ? &sc->texs[b->emissive_tex] : &e->white_tex;
        const Rsx3dTexture *t4 = (b->normal_tex < sc->hdr.num_textures && sc->texs[b->normal_tex].used)
                                   ? &sc->texs[b->normal_tex] : &e->flat_normal_tex;
        if (t2 != b2) { b2 = t2; bind_texture_unit(ctx, 2, t2); }
        if (t3 != b3) { b3 = t3; bind_texture_unit(ctx, 3, t3); }
        if (t4 != b4) { b4 = t4; bind_texture_unit(ctx, 4, t4); }
      }

      float b_consts[3 * 4];
      memcpy(b_consts + 0, b->base_color, 16);
      b_consts[4] = b->emissive[0] * e->p3s_emissive_scale;
      b_consts[5] = b->emissive[1] * e->p3s_emissive_scale;
      b_consts[6] = b->emissive[2] * e->p3s_emissive_scale;
      b_consts[7] = 0.0f;
      memcpy(b_consts + 8, b->material, 16);
      rsxLoadVertexProgramParameterBlock(ctx, 4, 3, b_consts);

      rsxDrawIndexArray(ctx, GCM_TYPE_TRIANGLES,
                        sc->ib_offset + b->first_index * 4u,
                        b->index_count, GCM_INDEX_TYPE_32B, GCM_LOCATION_RSX);
      e->stats.draw_calls++;
      e->stats.triangles += b->index_count / 3u;
    }
  }
  rsxSetAlphaTestEnable(ctx, GCM_FALSE);
}

bool pocket_rsx3d_load_scene(pocket_rsx3d *e, const char *path) {
  if (!e || !path) return false;
  pocket_rsx3d_unload_scene(e);
  uint64_t t0 = now_us();

  FILE *f = fopen(path, "rb");
  if (!f) return false;

  P3sHeader hdr;
  if (fread(&hdr, sizeof hdr, 1, f) != 1 ||
      hdr.magic != P3S_MAGIC || hdr.version != P3S_VERSION ||
      hdr.num_verts == 0 || hdr.num_indices == 0 || hdr.num_batches == 0 ||
      hdr.num_textures > 1024u || hdr.num_batches > 4096u) {
    fclose(f);
    return false;
  }

  P3sTexDesc *tdescs = NULL;
  if (hdr.num_textures > 0) {
    tdescs = (P3sTexDesc *)malloc((size_t)hdr.num_textures * sizeof *tdescs);
    if (!tdescs || fread(tdescs, sizeof *tdescs, hdr.num_textures, f) != hdr.num_textures) {
      free(tdescs);
      fclose(f);
      return false;
    }
  }

  P3sBatchDesc *batches = (P3sBatchDesc *)malloc((size_t)hdr.num_batches * sizeof *batches);
  uint32_t *order_buf = (uint32_t *)malloc((size_t)hdr.num_batches * sizeof(uint32_t));
  float *dist_buf = (float *)malloc((size_t)hdr.num_batches * sizeof(float));
  if (!batches || !order_buf || !dist_buf ||
      fread(batches, sizeof *batches, hdr.num_batches, f) != hdr.num_batches) {
    free(tdescs); free(batches); free(order_buf); free(dist_buf);
    fclose(f);
    return false;
  }

  size_t vb_raw = (size_t)hdr.num_verts * sizeof(P3sVertex);
  size_t vb_bytes = align_up((u32)vb_raw, 128u);
  P3sVertex *vb = (P3sVertex *)rsxMemalign(128, vb_bytes);
  size_t ib_raw = (size_t)hdr.num_indices * sizeof(uint32_t);
  size_t ib_bytes = align_up((u32)ib_raw, 128u);
  uint32_t *ib = (uint32_t *)rsxMemalign(128, ib_bytes);
  if (!vb || !ib ||
      fread(vb, 1, vb_raw, f) != vb_raw ||
      fread(ib, 1, ib_raw, f) != ib_raw) {
    if (vb) rsxFree(vb);
    if (ib) rsxFree(ib);
    free(tdescs); free(batches); free(order_buf); free(dist_buf);
    fclose(f);
    return false;
  }

  Rsx3dTexture *texs = NULL;
  uint32_t total_vram = (uint32_t)(vb_bytes + ib_bytes);
  if (hdr.num_textures > 0) {
    texs = (Rsx3dTexture *)calloc(hdr.num_textures, sizeof *texs);
    if (!texs) {
      rsxFree(vb); rsxFree(ib);
      free(tdescs); free(batches); free(order_buf); free(dist_buf);
      fclose(f);
      return false;
    }
    uint8_t *tmp = NULL;
    size_t tmp_cap = 0;
    for (uint32_t i = 0; i < hdr.num_textures; i++) {
      const P3sTexDesc *td = &tdescs[i];
      if (td->data_size == 0) continue;
      if (td->data_size > tmp_cap) {
        uint8_t *n = (uint8_t *)realloc(tmp, td->data_size);
        if (!n) {
          free(tmp);
          for (uint32_t j = 0; j < i; j++) free_tex(&texs[j]);
          free(texs); rsxFree(vb); rsxFree(ib);
          free(tdescs); free(batches); free(order_buf); free(dist_buf);
          fclose(f);
          return false;
        }
        tmp = n;
        tmp_cap = td->data_size;
      }
      if (fread(tmp, 1, td->data_size, f) != td->data_size ||
          !upload_dxt_tex(&texs[i], tmp, td->data_size, td->width, td->height,
                          td->format, td->mip_count, td->repeat != 0)) {
        free(tmp);
        for (uint32_t j = 0; j <= i; j++) free_tex(&texs[j]);
        free(texs); rsxFree(vb); rsxFree(ib);
        free(tdescs); free(batches); free(order_buf); free(dist_buf);
        fclose(f);
        return false;
      }
      total_vram += (uint32_t)texs[i].vram_bytes;
    }
    free(tmp);
  }
  free(tdescs);
  fclose(f);

  rsx3d_barrier();
  Rsx3dScene *sc = &e->p3s;
  memset(sc, 0, sizeof *sc);
  sc->loaded = true;
  sc->hdr = hdr;
  sc->texs = texs;
  sc->batches = batches;
  sc->order_buf = order_buf;
  sc->dist_buf = dist_buf;
  sc->vb = vb;
  sc->vb_bytes = vb_bytes;
  rsxAddressToOffset(vb, &sc->vb_offset);
  sc->ib = ib;
  sc->ib_bytes = ib_bytes;
  rsxAddressToOffset(ib, &sc->ib_offset);
  sc->vram_bytes = total_vram;
  sc->load_ms = (float)(now_us() - t0) / 1000.0f;
  e->tex_dirty = true;
  return true;
}

void pocket_rsx3d_unload_scene(pocket_rsx3d *e) {
  if (!e || !e->p3s.loaded) return;
  Rsx3dScene *sc = &e->p3s;
  if (sc->texs) {
    for (uint32_t i = 0; i < sc->hdr.num_textures; i++) free_tex(&sc->texs[i]);
    free(sc->texs);
  }
  if (sc->vb) rsxFree(sc->vb);
  if (sc->ib) rsxFree(sc->ib);
  free(sc->batches);
  free(sc->order_buf);
  free(sc->dist_buf);
  memset(sc, 0, sizeof *sc);
  e->tex_dirty = true;
}

void pocket_rsx3d_set_scene_opts(pocket_rsx3d *e, bool draw_scene, bool gi_enabled,
                                 bool frustum_cull, float exposure_scale, float emissive_scale,
                                 bool render_720p) {
  if (!e) return;
  e->p3s_draw = draw_scene;
  e->p3s_gi_enabled = gi_enabled;
  e->p3s_frustum_cull = frustum_cull;
  e->p3s_exposure_scale = exposure_scale > 0.01f ? exposure_scale : 1.0f;
  e->p3s_emissive_scale = emissive_scale >= 0.0f ? emissive_scale : 1.0f;
  e->p3s_render_720p = render_720p;
}

void pocket_rsx3d_get_scene_info(const pocket_rsx3d *e, Rsx3dSceneInfo *out) {
  if (!out) return;
  memset(out, 0, sizeof *out);
  if (!e || !e->p3s.loaded) return;
  const Rsx3dScene *sc = &e->p3s;
  out->loaded = true;
  out->num_textures = sc->hdr.num_textures;
  out->num_batches = sc->hdr.num_batches;
  out->num_verts = sc->hdr.num_verts;
  out->num_indices = sc->hdr.num_indices;
  out->vram_bytes = sc->vram_bytes;
  out->load_ms = sc->load_ms;
  out->exposure = sc->hdr.exposure;
  out->bloom_threshold = sc->hdr.bloom_params[0];
  out->bloom_intensity = sc->hdr.bloom_params[1];
  out->bloom_enabled = sc->hdr.bloom_params[2] > 0.5f;
  out->num_cameras = sc->hdr.num_cameras > P3S_MAX_CAMERAS ? P3S_MAX_CAMERAS : sc->hdr.num_cameras;
  memcpy(out->cam_pos, sc->hdr.cam_pos, sizeof out->cam_pos);
  memcpy(out->cam_target, sc->hdr.cam_target, sizeof out->cam_target);
}

bool pocket_rsx3d_execute_pass(void *ctx_ptr, gcmContextData *ctx,
                               const pocket_rsx_surface_info *surface) {
  pocket_rsx3d *e = (pocket_rsx3d *)ctx_ptr;
  if (!e || !ctx || !surface || !e->frame_ready) return false;
  const u32 tv_w = surface->width;
  const u32 tv_h = surface->height;
  const bool use_720p = e->p3s.loaded && e->p3s_draw && e->p3s_render_720p &&
                        e->has_scene720 && e->has_bloom && tv_w > RSX3D_720_W;
  const u32 ren_w = use_720p ? RSX3D_720_W : tv_w;
  const u32 ren_h = use_720p ? RSX3D_720_H : tv_h;

  uint64_t t0 = now_us();

  /* Reset per-frame telemetry counters (retain resource totals). */
  Rsx3dStats st;
  memset(&st, 0, sizeof st);
  st.tv_width = ren_w;
  st.tv_height = ren_h;
  for (uint32_t i = 1; i < RSX3D_MAX_GEOMS; i++) {
    if (e->geoms[i].used) { st.geometries++; st.vram_bytes += (uint32_t)e->geoms[i].vram_bytes; }
  }
  for (uint32_t i = 1; i < RSX3D_MAX_TEXS; i++) {
    if (e->texs[i].used) { st.textures++; st.vram_bytes += (uint32_t)e->texs[i].vram_bytes; }
  }
  st.vram_bytes += (uint32_t)(e->white_tex.vram_bytes + e->default_env_tex.vram_bytes);
  if (e->p3s.loaded) {
    st.vram_bytes += e->p3s.vram_bytes;
    st.textures += e->p3s.hdr.num_textures;
    st.geometries += 1u;
  }
  e->stats = st;

  if (use_720p) {
    gcmSurface s720;
    memset(&s720, 0, sizeof s720);
    s720.type = GCM_SURFACE_TYPE_LINEAR;
    s720.antiAlias = GCM_SURFACE_CENTER_1;
    s720.colorFormat = GCM_SURFACE_A8R8G8B8;
    s720.colorTarget = GCM_SURFACE_TARGET_0;
    s720.colorLocation[0] = GCM_LOCATION_RSX;
    s720.colorOffset[0] = e->scene720_color.gcm.offset;
    s720.colorPitch[0] = e->scene720_color.gcm.pitch;
    s720.colorLocation[1] = GCM_LOCATION_RSX;
    s720.colorLocation[2] = GCM_LOCATION_RSX;
    s720.colorLocation[3] = GCM_LOCATION_RSX;
    s720.colorPitch[1] = 64; s720.colorPitch[2] = 64; s720.colorPitch[3] = 64;
    s720.depthFormat = GCM_SURFACE_ZETA_Z24S8;
    s720.depthLocation = GCM_LOCATION_RSX;
    s720.depthOffset = e->scene720_depth_offset;
    s720.depthPitch = e->scene720_depth_pitch;
    s720.width = RSX3D_720_W;
    s720.height = RSX3D_720_H;
    rsxSetSurface(ctx, &s720);
    rsxSetViewportClip(ctx, 0, RSX3D_720_W, RSX3D_720_H);
  }

  /* 1. Clear full Color + 24-bit Depth + 8-bit Stencil. */
  rsxSetScissor(ctx, 0, 0, (u16)ren_w, (u16)ren_h);
  rsxSetColorMask(ctx, GCM_COLOR_MASK_A | GCM_COLOR_MASK_R | GCM_COLOR_MASK_G | GCM_COLOR_MASK_B);
  rsxSetDepthFormat(ctx, GCM_DEPTH_FORMAT_FIXED);
  rsxSetClearColor(ctx, e->clear_argb);
  rsxSetClearDepthStencil(ctx, 0xFFFFFF00u);
  rsxClearSurface(ctx, GCM_CLEAR_R | GCM_CLEAR_G | GCM_CLEAR_B | GCM_CLEAR_A |
                       GCM_CLEAR_Z | GCM_CLEAR_S);

  /* OpenGL / Three.js right-handed NDC (+Y up, z in [-1, 1] -> [0, 1]). */
  f32 scale[4] = {(f32)ren_w * 0.5f, -(f32)ren_h * 0.5f, 0.5f, 0.0f};
  f32 offset[4] = {(f32)ren_w * 0.5f, (f32)ren_h * 0.5f, 0.5f, 0.0f};
  rsxSetViewport(ctx, 0, 0, (u16)ren_w, (u16)ren_h, 0.0f, 1.0f, scale, offset);
  rsxSetZMinMaxControl(ctx, GCM_TRUE, GCM_FALSE, GCM_FALSE);
  rsxSetShadeModel(ctx, GCM_SHADE_MODEL_SMOOTH);
  rsxSetAlphaTestEnable(ctx, GCM_FALSE);
  rsxSetDepthFunc(ctx, GCM_LEQUAL);
  rsxSetPointSpriteControl(ctx, GCM_FALSE, 0, 0);

  rsxInvalidateVertexCache(ctx);
  if (e->tex_dirty) {
    rsxInvalidateTextureCache(ctx, GCM_INVALIDATE_TEXTURE);
    e->tex_dirty = false;
  }

  /* 2. Atmospheric Sky Dome Pass (behind all geometry). */
  if (e->sky_enabled) {
    rsxSetDepthTestEnable(ctx, GCM_FALSE);
    rsxSetDepthWriteEnable(ctx, GCM_FALSE);
    rsxSetCullFaceEnable(ctx, GCM_FALSE);
    rsxSetStencilTestEnable(ctx, GCM_FALSE);
    rsxSetBlendEnable(ctx, GCM_FALSE);
    rsxSetFrontPolygonMode(ctx, GCM_POLYGON_MODE_FILL);
    rsxSetBackPolygonMode(ctx, GCM_POLYGON_MODE_FILL);

    static const float sk0[4] = {0.0f, 1.0f, 0.0001f, 0.35f};
    static const float sk1[4] = {14.0f, 180.0f, 0.0f, 1.0f};
    set_fp_vec4(ctx, e->sky.fp, e->sky_zenith,  e->sky_zenith_val,  e->sky.fp_offset);
    set_fp_vec4(ctx, e->sky.fp, e->sky_horizon, e->sky_horizon_val, e->sky.fp_offset);
    set_fp_vec4(ctx, e->sky.fp, e->sky_ground,  e->sky_ground_val,  e->sky.fp_offset);
    set_fp_vec4(ctx, e->sky.fp, e->sky_sun_dir, e->sky_sun_dir_val, e->sky.fp_offset);
    set_fp_vec4(ctx, e->sky.fp, e->sky_sun_col, e->sky_sun_col_val, e->sky.fp_offset);
    set_fp_vec4(ctx, e->sky.fp, e->sky_k0,      sk0,                e->sky.fp_offset);
    set_fp_vec4(ctx, e->sky.fp, e->sky_k1,      sk1,                e->sky.fp_offset);

    rsxLoadVertexProgram(ctx, e->sky.vp, e->sky.vp_ucode);
    rsxLoadFragmentProgramLocation(ctx, e->sky.fp, e->sky.fp_offset, GCM_LOCATION_RSX);

    float tx = e->tan_half_fov * e->aspect;
    float ty = e->tan_half_fov;
    float sky_vp_consts[12] = {
      e->cam_right[0] * tx, e->cam_right[1] * tx, e->cam_right[2] * tx, 0.0f,
      e->cam_up[0] * ty,    e->cam_up[1] * ty,    e->cam_up[2] * ty,    0.0f,
      e->cam_fwd[0],        e->cam_fwd[1],        e->cam_fwd[2],        1.0f,
    };
    rsxLoadVertexProgramParameterBlock(ctx, 0, 3, sky_vp_consts);
    rsxBindVertexArrayAttrib(ctx, GCM_VERTEX_ATTRIB_POS, 0, e->sky_vb_offset,
                             sizeof(SkyVert), 4, GCM_VERTEX_DATA_TYPE_F32, GCM_LOCATION_RSX);
    rsxDrawVertexArray(ctx, GCM_TYPE_TRIANGLES, 0, 6);
    e->stats.draw_calls++;
    e->stats.triangles += 2;
  }

  /* 3. Bind PBR Shader & Environment Map (unit 1). */
  const Rsx3dTexture *env_tex =
    (e->env_tex_id > 0 && e->env_tex_id < RSX3D_MAX_TEXS && e->texs[e->env_tex_id].used)
      ? &e->texs[e->env_tex_id]
      : &e->default_env_tex;
  bind_texture_unit(ctx, 1, env_tex);
  bind_texture_unit(ctx, 2, &e->white_tex);
  bind_texture_unit(ctx, 3, &e->white_tex);
  bind_texture_unit(ctx, 4, &e->flat_normal_tex);
  rsxLoadVertexProgram(ctx, e->pbr.vp, e->pbr.vp_ucode);

  /* 4. Optional Hardware-Stenciled Real-Time Planar Mirror Reflection Pass! */
  if (e->mirror_enabled && e->mirror_geo_id > 0 && e->mirror_geo_id < RSX3D_MAX_GEOMS &&
      e->geoms[e->mirror_geo_id].used) {
    const Rsx3dGeom *mg = &e->geoms[e->mirror_geo_id];

    /* 4a. Stamp mirror mask (= 1) into 8-bit stencil buffer without writing color or depth. */
    upload_pbr_uniforms(ctx, e, e->cam_pos, e->dir_dir, e->pt_pos);
    rsxSetColorMask(ctx, 0);
    rsxSetDepthTestEnable(ctx, GCM_TRUE);
    rsxSetDepthWriteEnable(ctx, GCM_FALSE);
    rsxSetCullFaceEnable(ctx, GCM_FALSE);
    rsxSetStencilTestEnable(ctx, GCM_TRUE);
    rsxSetStencilMask(ctx, 0xFF);
    rsxSetStencilFunc(ctx, GCM_ALWAYS, 1, 0xFF);
    rsxSetStencilOp(ctx, GCM_KEEP, GCM_KEEP, GCM_REPLACE);
    rsxSetBlendEnable(ctx, GCM_FALSE);
    rsxSetFrontPolygonMode(ctx, GCM_POLYGON_MODE_FILL);
    rsxSetBackPolygonMode(ctx, GCM_POLYGON_MODE_FILL);

    bind_texture_unit(ctx, 0, &e->white_tex);
    bind_geom_pbr(ctx, mg);
    float mvp_cm[16];
    mat4_mul_cm(mvp_cm, e->view_proj_cm, e->mirror_model);
    float m_consts[15 * 4];
    mat4_cm_to_rm(m_consts + 0, mvp_cm);
    mat4_cm_to_rm(m_consts + 16, e->mirror_model);
    mat3_normal_rows(m_consts + 32, e->mirror_model);
    memcpy(m_consts + 44, e->mirror_color, 16);
    memset(m_consts + 48, 0, 16);
    memcpy(m_consts + 52, e->mirror_material, 16);
    memcpy(m_consts + 56, e->mirror_uv, 16);
    rsxLoadVertexProgramParameterBlock(ctx, 0, 15, m_consts);
    emit_geom_draw(ctx, mg, GCM_TYPE_TRIANGLES, &e->stats);

    /* 4b. Draw reflected opaque meshes clipped strictly inside stencil == 1! */
    rsxSetColorMask(ctx, GCM_COLOR_MASK_A | GCM_COLOR_MASK_R | GCM_COLOR_MASK_G | GCM_COLOR_MASK_B);
    rsxSetStencilMask(ctx, 0x00);
    rsxSetStencilFunc(ctx, GCM_EQUAL, 1, 0xFF);
    rsxSetStencilOp(ctx, GCM_KEEP, GCM_KEEP, GCM_KEEP);

    /* Reflection matrix across y = mirror_y (column-major):
     *   y' = -y + 2*mirror_y. */
    float refl_cm[16] = {
      1.0f,  0.0f, 0.0f, 0.0f,
      0.0f, -1.0f, 0.0f, 0.0f,
      0.0f,  0.0f, 1.0f, 0.0f,
      0.0f,  2.0f * e->mirror_y, 0.0f, 1.0f,
    };
    float r_dir[4] = {e->dir_dir[0], -e->dir_dir[1], e->dir_dir[2], 0.0f};
    float r_pt[3][4];
    for (int k = 0; k < 3; k++) {
      r_pt[k][0] = e->pt_pos[k][0];
      r_pt[k][1] = 2.0f * e->mirror_y - e->pt_pos[k][1];
      r_pt[k][2] = e->pt_pos[k][2];
      r_pt[k][3] = e->pt_pos[k][3];
    }
    upload_pbr_uniforms(ctx, e, e->cam_pos, r_dir, r_pt);
    draw_pbr_list(ctx, e, e->view_proj_cm, refl_cm, true, true, false);

    /* Clear depth buffer so normal scene above mirror never fights reflected depth,
     * then draw the glossy semi-transparent mirror floor surface itself! */
    rsxSetStencilTestEnable(ctx, GCM_FALSE);
    rsxSetStencilMask(ctx, 0xFF);
    rsxSetClearDepthStencil(ctx, 0xFFFFFF00u);
    rsxClearSurface(ctx, GCM_CLEAR_Z);

    upload_pbr_uniforms(ctx, e, e->cam_pos, e->dir_dir, e->pt_pos);
    const Rsx3dTexture *mt = (e->mirror_tex_id > 0 && e->mirror_tex_id < RSX3D_MAX_TEXS &&
                              e->texs[e->mirror_tex_id].used)
                               ? &e->texs[e->mirror_tex_id]
                               : &e->white_tex;
    bind_texture_unit(ctx, 0, mt);
    bind_texture_unit(ctx, 2, &e->white_tex);
    bind_texture_unit(ctx, 3, &e->white_tex);
    bind_texture_unit(ctx, 4, &e->flat_normal_tex);
    bind_geom_pbr(ctx, mg);
    rsxSetDepthTestEnable(ctx, GCM_TRUE);
    rsxSetDepthWriteEnable(ctx, GCM_TRUE);
    rsxSetCullFaceEnable(ctx, GCM_FALSE);
    rsxSetBlendEnable(ctx, GCM_TRUE);
    rsxSetBlendFunc(ctx, GCM_SRC_ALPHA, GCM_ONE_MINUS_SRC_ALPHA,
                    GCM_SRC_ALPHA, GCM_ONE_MINUS_SRC_ALPHA);
    rsxSetBlendEquation(ctx, GCM_FUNC_ADD, GCM_FUNC_ADD);
    rsxSetFrontPolygonMode(ctx, GCM_POLYGON_MODE_FILL);
    rsxSetBackPolygonMode(ctx, GCM_POLYGON_MODE_FILL);

    float floor_color[4] = {
      e->mirror_color[0], e->mirror_color[1], e->mirror_color[2],
      1.0f - e->mirror_reflectivity,
    };
    memcpy(m_consts + 44, floor_color, 16);
    rsxLoadVertexProgramParameterBlock(ctx, 0, 15, m_consts);
    emit_geom_draw(ctx, mg, GCM_TYPE_TRIANGLES, &e->stats);
  } else {
    rsxSetStencilTestEnable(ctx, GCM_FALSE);
    upload_pbr_uniforms(ctx, e, e->cam_pos, e->dir_dir, e->pt_pos);
  }

  /* 4.5 Native .p3s ThreeRT Path-Traced Lightmapped Scene Pass (if loaded). */
  if (e->p3s.loaded && e->p3s_draw) {
    draw_p3s_scene(ctx, e);
    /* Restore PBR program & textures for any overlay 3D Three.js meshes. */
    bind_texture_unit(ctx, 1, env_tex);
    bind_texture_unit(ctx, 2, &e->white_tex);
    bind_texture_unit(ctx, 3, &e->white_tex);
    bind_texture_unit(ctx, 4, &e->flat_normal_tex);
    rsxLoadVertexProgram(ctx, e->pbr.vp, e->pbr.vp_ucode);
    rsxLoadFragmentProgramLocation(ctx, e->pbr.fp, e->pbr.fp_offset, GCM_LOCATION_RSX);
  }

  /* 5. Main Opaque PBR & Instanced Meshes. */
  draw_pbr_list(ctx, e, e->view_proj_cm, NULL, false, false, false);

  /* 6. Transparent / Additive PBR Meshes (sorted back-to-front by JS renderer). */
  draw_pbr_list(ctx, e, e->view_proj_cm, NULL, false, false, true);

  /* 7. Unlit Points (Hardware Soft Glowing Sprites) & Lines Pass. */
  bool loaded_unlit = false;
  int last_sprite_mode = -1;
  uint32_t bound_unlit_geo = 0;
  for (uint32_t i = 0; i < e->draw_count; i++) {
    const Rsx3dDrawCmd *c = &e->draws[i];
    if (c->kind != CMD_UNLIT) continue;
    const Rsx3dGeom *g = &e->geoms[c->geo_id];
    if (!g->used) continue;

    if (!loaded_unlit) {
      rsxLoadVertexProgram(ctx, e->unlit.vp, e->unlit.vp_ucode);
      loaded_unlit = true;
    }

    /* Crisp glowing additive hardware points (bloom pass adds silky circular halos!) */
    int sprite_mode = 0;
    if (sprite_mode != last_sprite_mode) {
      last_sprite_mode = sprite_mode;
      static const float uk0[4] = {2.0f, -1.0f, 0.55f, 0.0f};
      float uparams[4] = {0.0f, 0.5f, 0.0f, 1.0f};
      set_fp_vec4(ctx, e->unlit.fp, e->unlit_params, uparams, e->unlit.fp_offset);
      set_fp_vec4(ctx, e->unlit.fp, e->unlit_k0,     uk0,     e->unlit.fp_offset);
      rsxLoadFragmentProgramLocation(ctx, e->unlit.fp, e->unlit.fp_offset, GCM_LOCATION_RSX);
      rsxSetPointSpriteControl(ctx, GCM_FALSE, 0, 0);
    }

    if (c->geo_id != bound_unlit_geo) {
      bound_unlit_geo = c->geo_id;
      rsxBindVertexArrayAttrib(ctx, GCM_VERTEX_ATTRIB_POS, 0,
                               g->vb_offset + (u32)offsetof(Rsx3dVertex, px),
                               sizeof(Rsx3dVertex), 3, GCM_VERTEX_DATA_TYPE_F32, GCM_LOCATION_RSX);
      rsxBindVertexArrayAttrib(ctx, GCM_VERTEX_ATTRIB_COLOR0, 0,
                               g->vb_offset + (u32)offsetof(Rsx3dVertex, r),
                               sizeof(Rsx3dVertex), 4, GCM_VERTEX_DATA_TYPE_F32, GCM_LOCATION_RSX);
    }

    apply_draw_state(ctx, c->flags, false);
    if (c->prim_type == RSX3D_PRIM_POINTS) {
      rsxSetPointSize(ctx, clampf(c->point_size, 1.0f, 24.0f));
    }

    float mvp_cm[16];
    mat4_mul_cm(mvp_cm, e->view_proj_cm, c->model);
    float u_consts[7 * 4];
    mat4_cm_to_rm(u_consts + 0, mvp_cm);
    memcpy(u_consts + 16, c->base_color, 16);
    u_consts[20] = c->point_size;
    u_consts[21] = c->atten_scale;
    u_consts[22] = 1.5f;
    u_consts[23] = 22.0f;
    u_consts[24] = 0.25f; u_consts[25] = 0.0f; u_consts[26] = 0.0f; u_consts[27] = 1.0f;
    rsxLoadVertexProgramParameterBlock(ctx, 0, 7, u_consts);

    u8 prim = GCM_TYPE_TRIANGLES;
    if (c->prim_type == RSX3D_PRIM_POINTS) prim = GCM_TYPE_POINTS;
    else if (c->prim_type == RSX3D_PRIM_LINES) prim = GCM_TYPE_LINES;
    else if (c->prim_type == RSX3D_PRIM_LINE_STRIP) prim = GCM_TYPE_LINE_STRIP;
    emit_geom_draw(ctx, g, prim, &e->stats);
  }

  /* 8. Optional Quarter-Resolution (480x270) Hardware HDR Bloom + 720p->1080p Upscale! */
  const bool do_bloom = e->has_bloom && e->bloom_enabled && e->bloom_intensity > 0.001f;
  if (do_bloom || use_720p) {
    ensure_fifo_space(ctx, &e->mid_finish_ref, 512u);
    rsxSetPointSpriteControl(ctx, GCM_FALSE, 0, 0);
    rsxSetStencilTestEnable(ctx, GCM_FALSE);
    rsxSetDepthTestEnable(ctx, GCM_FALSE);
    rsxSetDepthWriteEnable(ctx, GCM_FALSE);
    rsxSetCullFaceEnable(ctx, GCM_FALSE);
    rsxSetFrontPolygonMode(ctx, GCM_POLYGON_MODE_FILL);
    rsxSetBackPolygonMode(ctx, GCM_POLYGON_MODE_FILL);
    rsxSetBlendEnable(ctx, GCM_FALSE);

    static const float bvp_k[4] = {0.0f, 1.0f, 0.0f, 0.0f};
    rsxLoadVertexProgram(ctx, e->bloom_extract.vp, e->bloom_extract.vp_ucode);
    rsxLoadVertexProgramParameterBlock(ctx, 0, 1, bvp_k);
    rsxBindVertexArrayAttrib(ctx, GCM_VERTEX_ATTRIB_POS, 0, e->bloom_vb_offset,
                             sizeof(SkyVert), 4, GCM_VERTEX_DATA_TYPE_F32, GCM_LOCATION_RSX);

    if (do_bloom) {
      /* Helper surface descriptor for 480x270 bloom targets. */
      gcmSurface bsf;
      memset(&bsf, 0, sizeof bsf);
      bsf.type = GCM_SURFACE_TYPE_LINEAR;
      bsf.antiAlias = GCM_SURFACE_CENTER_1;
      bsf.colorFormat = GCM_SURFACE_A8R8G8B8;
      bsf.colorTarget = GCM_SURFACE_TARGET_0;
      bsf.colorLocation[0] = GCM_LOCATION_RSX;
      bsf.colorLocation[1] = GCM_LOCATION_RSX;
      bsf.colorLocation[2] = GCM_LOCATION_RSX;
      bsf.colorLocation[3] = GCM_LOCATION_RSX;
      bsf.colorPitch[0] = e->bloom_a.gcm.pitch;
      bsf.colorPitch[1] = 64;
      bsf.colorPitch[2] = 64;
      bsf.colorPitch[3] = 64;
      bsf.depthFormat = GCM_SURFACE_ZETA_Z24S8;
      bsf.depthLocation = GCM_LOCATION_RSX;
      bsf.depthOffset = surface->depth_offset;
      bsf.depthPitch = surface->depth_pitch;
      bsf.width = RSX3D_BLOOM_W;
      bsf.height = RSX3D_BLOOM_H;

      f32 bscale[4] = {(f32)RSX3D_BLOOM_W * 0.5f, -(f32)RSX3D_BLOOM_H * 0.5f, 0.5f, 0.0f};
      f32 boff[4]   = {(f32)RSX3D_BLOOM_W * 0.5f,  (f32)RSX3D_BLOOM_H * 0.5f, 0.5f, 0.0f};

      Rsx3dTexture bb_tex;
      const Rsx3dTexture *src_tex = &e->scene720_color;
      if (!use_720p) {
        memset(&bb_tex, 0, sizeof bb_tex);
        bb_tex.gcm.format = GCM_TEXTURE_FORMAT_A8R8G8B8 | GCM_TEXTURE_FORMAT_LIN | GCM_TEXTURE_FORMAT_NRM;
        bb_tex.gcm.mipmap = 1;
        bb_tex.gcm.dimension = GCM_TEXTURE_DIMS_2D;
        bb_tex.gcm.cubemap = GCM_FALSE;
        bb_tex.gcm.remap = GCM_TEXTURE_REMAP_MODE(
          GCM_TEXTURE_REMAP_ORDER_XYXY,
          GCM_TEXTURE_REMAP_COLOR_A, GCM_TEXTURE_REMAP_COLOR_R,
          GCM_TEXTURE_REMAP_COLOR_G, GCM_TEXTURE_REMAP_COLOR_B,
          GCM_TEXTURE_REMAP_TYPE_REMAP, GCM_TEXTURE_REMAP_TYPE_REMAP,
          GCM_TEXTURE_REMAP_TYPE_REMAP, GCM_TEXTURE_REMAP_TYPE_REMAP);
        bb_tex.gcm.width = (u16)tv_w;
        bb_tex.gcm.height = (u16)tv_h;
        bb_tex.gcm.depth = 1;
        bb_tex.gcm.location = GCM_LOCATION_RSX;
        bb_tex.gcm.pitch = surface->color_pitch;
        bb_tex.gcm.offset = surface->color_offset;
        bb_tex.repeat = false;
        bb_tex.linear = true;
        bb_tex.used = true;
        src_tex = &bb_tex;
      }

      /* Pass A: 4-tap downsample + soft bright-pass extract -> BloomA (480x270). */
      rsxInvalidateTextureCache(ctx, GCM_INVALIDATE_TEXTURE);
      bsf.colorOffset[0] = e->bloom_a.gcm.offset;
      rsxSetSurface(ctx, &bsf);
      rsxSetViewportClip(ctx, 0, RSX3D_BLOOM_W, RSX3D_BLOOM_H);
      rsxSetScissor(ctx, 0, 0, RSX3D_BLOOM_W, RSX3D_BLOOM_H);
      rsxSetViewport(ctx, 0, 0, RSX3D_BLOOM_W, RSX3D_BLOOM_H, 0.0f, 1.0f, bscale, boff);
      bind_texture_unit(ctx, 0, src_tex);
      float be_p[4] = {1.0f / (float)ren_w, 1.0f / (float)ren_h, e->bloom_threshold, 1.65f};
      static const float be_k0[4] = {0.2126f, 0.7152f, 0.0722f, 0.0001f};
      static const float be_k1[4] = {0.0f, 0.25f, 1.0f, 0.15f};
      set_fp_vec4(ctx, e->bloom_extract.fp, e->be_params, be_p,  e->bloom_extract.fp_offset);
      set_fp_vec4(ctx, e->bloom_extract.fp, e->be_k0,     be_k0, e->bloom_extract.fp_offset);
      set_fp_vec4(ctx, e->bloom_extract.fp, e->be_k1,     be_k1, e->bloom_extract.fp_offset);
      rsxLoadFragmentProgramLocation(ctx, e->bloom_extract.fp, e->bloom_extract.fp_offset, GCM_LOCATION_RSX);
      rsxDrawVertexArray(ctx, GCM_TYPE_TRIANGLES, 0, 6);

      /* Pass B: Horizontal 9-tap Gaussian blur (BloomA -> BloomB). */
      rsxInvalidateTextureCache(ctx, GCM_INVALIDATE_TEXTURE);
      bsf.colorOffset[0] = e->bloom_b.gcm.offset;
      rsxSetSurface(ctx, &bsf);
      bind_texture_unit(ctx, 0, &e->bloom_a);
      float step_h[4] = {1.65f / (float)RSX3D_BLOOM_W, 0.0f, 0.0f, 0.0f};
      static const float bw0[4] = {0.227027f, 0.194595f, 0.121622f, 0.054054f};
      static const float bw1[4] = {0.016216f, 1.0f, 2.0f, 3.0f};
      set_fp_vec4(ctx, e->bloom_blur.fp, e->bb_step, step_h, e->bloom_blur.fp_offset);
      set_fp_vec4(ctx, e->bloom_blur.fp, e->bb_w0,   bw0,    e->bloom_blur.fp_offset);
      set_fp_vec4(ctx, e->bloom_blur.fp, e->bb_w1,   bw1,    e->bloom_blur.fp_offset);
      rsxLoadFragmentProgramLocation(ctx, e->bloom_blur.fp, e->bloom_blur.fp_offset, GCM_LOCATION_RSX);
      rsxDrawVertexArray(ctx, GCM_TYPE_TRIANGLES, 0, 6);

      /* Pass C: Vertical 9-tap Gaussian blur (BloomB -> BloomA). */
      rsxInvalidateTextureCache(ctx, GCM_INVALIDATE_TEXTURE);
      bsf.colorOffset[0] = e->bloom_a.gcm.offset;
      rsxSetSurface(ctx, &bsf);
      bind_texture_unit(ctx, 0, &e->bloom_b);
      float step_v[4] = {0.0f, 1.65f / (float)RSX3D_BLOOM_H, 0.0f, 0.0f};
      set_fp_vec4(ctx, e->bloom_blur.fp, e->bb_step, step_v, e->bloom_blur.fp_offset);
      set_fp_vec4(ctx, e->bloom_blur.fp, e->bb_w0,   bw0,    e->bloom_blur.fp_offset);
      set_fp_vec4(ctx, e->bloom_blur.fp, e->bb_w1,   bw1,    e->bloom_blur.fp_offset);
      rsxLoadFragmentProgramLocation(ctx, e->bloom_blur.fp, e->bloom_blur.fp_offset, GCM_LOCATION_RSX);
      rsxDrawVertexArray(ctx, GCM_TYPE_TRIANGLES, 0, 6);
    }

    /* Restore 1920x1080 main TV backbuffer! */
    rsxInvalidateTextureCache(ctx, GCM_INVALIDATE_TEXTURE);
    gcmSurface main_sf;
    memset(&main_sf, 0, sizeof main_sf);
    main_sf.type = GCM_SURFACE_TYPE_LINEAR;
    main_sf.antiAlias = GCM_SURFACE_CENTER_1;
    main_sf.colorFormat = GCM_SURFACE_A8R8G8B8;
    main_sf.colorTarget = GCM_SURFACE_TARGET_0;
    main_sf.colorLocation[0] = GCM_LOCATION_RSX;
    main_sf.colorOffset[0] = surface->color_offset;
    main_sf.colorPitch[0] = surface->color_pitch;
    main_sf.colorLocation[1] = GCM_LOCATION_RSX;
    main_sf.colorLocation[2] = GCM_LOCATION_RSX;
    main_sf.colorLocation[3] = GCM_LOCATION_RSX;
    main_sf.colorPitch[1] = 64;
    main_sf.colorPitch[2] = 64;
    main_sf.colorPitch[3] = 64;
    main_sf.depthFormat = GCM_SURFACE_ZETA_Z24S8;
    main_sf.depthLocation = GCM_LOCATION_RSX;
    main_sf.depthOffset = surface->depth_offset;
    main_sf.depthPitch = surface->depth_pitch;
    main_sf.width = (u16)tv_w;
    main_sf.height = (u16)tv_h;
    rsxSetSurface(ctx, &main_sf);
    rsxSetViewportClip(ctx, 0, (u16)tv_w, (u16)tv_h);
    rsxSetScissor(ctx, 0, 0, (u16)tv_w, (u16)tv_h);
    f32 tv_scale[4] = {(f32)tv_w * 0.5f, -(f32)tv_h * 0.5f, 0.5f, 0.0f};
    f32 tv_off[4]   = {(f32)tv_w * 0.5f,  (f32)tv_h * 0.5f, 0.5f, 0.0f};
    rsxSetViewport(ctx, 0, 0, (u16)tv_w, (u16)tv_h, 0.0f, 1.0f, tv_scale, tv_off);

    /* If 3D ran at 720p, hardware-bilinear-upscale 1280x720 -> 1920x1080 backbuffer! */
    if (use_720p) {
      rsxSetBlendEnable(ctx, GCM_FALSE);
      bind_texture_unit(ctx, 0, &e->scene720_color);
      static const float one4[4] = {1.0f, 1.0f, 1.0f, 1.0f};
      set_fp_vec4(ctx, e->bloom_comp.fp, e->bc_bloom, one4, e->bloom_comp.fp_offset);
      rsxLoadFragmentProgramLocation(ctx, e->bloom_comp.fp, e->bloom_comp.fp_offset, GCM_LOCATION_RSX);
      rsxDrawVertexArray(ctx, GCM_TYPE_TRIANGLES, 0, 6);
      e->stats.draw_calls++;
      e->stats.triangles += 2;
    }

    if (do_bloom) {
      rsxSetBlendEnable(ctx, GCM_TRUE);
      rsxSetBlendFunc(ctx, GCM_ONE, GCM_ONE, GCM_ZERO, GCM_ONE);
      rsxSetBlendEquation(ctx, GCM_FUNC_ADD, GCM_FUNC_ADD);
      bind_texture_unit(ctx, 0, &e->bloom_a);
      float bc[4] = {e->bloom_intensity, e->bloom_intensity, e->bloom_intensity, 1.0f};
      set_fp_vec4(ctx, e->bloom_comp.fp, e->bc_bloom, bc, e->bloom_comp.fp_offset);
      rsxLoadFragmentProgramLocation(ctx, e->bloom_comp.fp, e->bloom_comp.fp_offset, GCM_LOCATION_RSX);
      rsxDrawVertexArray(ctx, GCM_TYPE_TRIANGLES, 0, 6);
      e->stats.draw_calls += 4;
      e->stats.triangles += 8;
    }
  }

  /* Restore neutral point sprite & stencil state for the PocketJS 2D UI overlay pass. */
  rsxSetPointSpriteControl(ctx, GCM_FALSE, 0, 0);
  rsxSetStencilTestEnable(ctx, GCM_FALSE);
  rsxSetFrontPolygonMode(ctx, GCM_POLYGON_MODE_FILL);
  rsxSetBackPolygonMode(ctx, GCM_POLYGON_MODE_FILL);

  uint64_t t1 = now_us();
  e->stats.render_ms = (float)(t1 - t0) / 1000.0f;
  return true;
}

void pocket_rsx3d_get_stats(const pocket_rsx3d *e, Rsx3dStats *out) {
  if (!out) return;
  if (!e) { memset(out, 0, sizeof *out); return; }
  *out = e->stats;
}
