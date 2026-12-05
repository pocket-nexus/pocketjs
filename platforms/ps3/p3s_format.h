#pragma once
#include <stdint.h>

/* PlayStation 3 Native Compiled Scene Binary (.p3s v1).
 * All multi-byte header fields, vertex floats, and index integers are stored
 * in big-endian (native Cell PPU / RSX byte order) so PS3 loads scenes directly
 * from /dev_hdd0 into RSX VRAM with zero CPU byte-swapping overhead.
 * Compressed DXT1/DXT5 texture blocks remain raw S3TC bytes for RSX hardware. */

#define P3S_MAGIC 0x50335331u /* 'P3S1' */
#define P3S_VERSION 1u
#define P3S_TEX_NONE 0xFFFFFFFFu
#define P3S_MAX_LIGHTS 4u
#define P3S_MAX_CAMERAS 6u

enum {
  P3S_TEX_DXT1 = 1,
  P3S_TEX_DXT5 = 2,
  P3S_TEX_ARGB = 3,
};

enum {
  P3S_BATCH_DOUBLE_SIDED = 1u << 0,
  P3S_BATCH_ALPHA_TEST   = 1u << 1,
  P3S_BATCH_TRANSPARENT  = 1u << 2,
  P3S_BATCH_EMISSIVE     = 1u << 3,
  P3S_BATCH_HAS_NORMAL   = 1u << 4,
  P3S_BATCH_HAS_LIGHTMAP = 1u << 5,
  P3S_BATCH_FAST_MATTE   = 1u << 6,
};

typedef struct {
  uint32_t magic;
  uint32_t version;
  uint32_t num_textures;
  uint32_t num_batches;
  uint32_t num_verts;
  uint32_t num_indices;
  uint32_t lightmap_tex_idx;
  uint32_t envmap_tex_idx;
  float    lightmap_max;
  float    exposure;
  float    fog_color[4];
  float    sky_zenith[4];
  float    sky_horizon[4];
  float    sky_ground[4];
  float    bloom_params[4];
  uint32_t num_lights;
  float    pt_pos[P3S_MAX_LIGHTS][4];
  float    pt_col[P3S_MAX_LIGHTS][4];
  uint32_t num_cameras;
  float    cam_pos[P3S_MAX_CAMERAS][4];
  float    cam_target[P3S_MAX_CAMERAS][4];
} P3sHeader;

typedef struct {
  uint16_t width;
  uint16_t height;
  uint8_t  format;
  uint8_t  mip_count;
  uint8_t  repeat;
  uint8_t  is_srgb;
  uint32_t data_size;
  uint32_t data_off;
} P3sTexDesc;

typedef struct {
  float px, py, pz;
  float nx, ny, nz;
  float tx, ty, tz, tw;
  float u0, v0;
  float u1, v1;
} P3sVertex;

typedef struct {
  uint32_t first_index;
  uint32_t index_count;
  uint32_t albedo_tex;
  uint32_t mr_tex;
  uint32_t emissive_tex;
  uint32_t normal_tex;
  float    base_color[4];
  float    emissive[4];
  float    material[4];
  float    aabb_min[3];
  float    aabb_max[3];
  uint32_t flags;
} P3sBatchDesc;
