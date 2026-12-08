#pragma once
#include "rsx_driver.h"
#include <rsx/rsx.h>
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

typedef struct pocket_rsx3d pocket_rsx3d;

typedef struct {
  const void *pbr_vp;
  size_t pbr_vp_size;
  const void *pbr_fp;
  size_t pbr_fp_size;
  const void *sky_vp;
  size_t sky_vp_size;
  const void *sky_fp;
  size_t sky_fp_size;
  const void *unlit_vp;
  size_t unlit_vp_size;
  const void *unlit_fp;
  size_t unlit_fp_size;
  const void *bloom_vp;
  size_t bloom_vp_size;
  const void *bloom_extract_fp;
  size_t bloom_extract_fp_size;
  const void *bloom_blur_fp;
  size_t bloom_blur_fp_size;
  const void *bloom_comp_fp;
  size_t bloom_comp_fp_size;
  const void *earth_fp;
  size_t earth_fp_size;
  const void *atmo_fp;
  size_t atmo_fp_size;
  const void *scene_vp;
  size_t scene_vp_size;
  const void *scene_fp;
  size_t scene_fp_size;
  const void *scene_fast_fp;
  size_t scene_fast_fp_size;
} pocket_rsx3d_shaders;

typedef struct {
  float px, py, pz;
  float nx, ny, nz;
  float u, v;
  float r, g, b, a;
  float tx, ty, tz, tw;
} Rsx3dVertex;

enum {
  RSX3D_FLAG_DOUBLE_SIDED = 1u << 0,
  RSX3D_FLAG_BACK_SIDE    = 1u << 1,
  RSX3D_FLAG_TRANSPARENT  = 1u << 2,
  RSX3D_FLAG_ADDITIVE     = 1u << 3,
  RSX3D_FLAG_WIREFRAME    = 1u << 4,
  RSX3D_FLAG_DEPTH_WRITE  = 1u << 5,
  RSX3D_FLAG_DEPTH_TEST   = 1u << 6,
  RSX3D_FLAG_REFLECTABLE  = 1u << 7,
  RSX3D_FLAG_UNLIT        = 1u << 8,
  RSX3D_FLAG_NORMAL_VIS   = 1u << 9,
  RSX3D_FLAG_POINT_SPRITE = 1u << 10,
  RSX3D_FLAG_EARTH        = 1u << 11,
  RSX3D_FLAG_ATMO         = 1u << 12,
};

enum {
  RSX3D_PRIM_TRIANGLES  = 0,
  RSX3D_PRIM_POINTS     = 1,
  RSX3D_PRIM_LINES      = 2,
  RSX3D_PRIM_LINE_STRIP = 3,
};

typedef struct {
  uint32_t draw_calls;
  uint32_t triangles;
  uint32_t points;
  uint32_t lines;
  uint32_t geometries;
  uint32_t textures;
  uint32_t vram_bytes;
  uint32_t tv_width;
  uint32_t tv_height;
  float render_ms;
  uint32_t culled_batches;
  uint32_t total_batches;
} Rsx3dStats;

typedef struct {
  bool loaded;
  uint32_t num_textures;
  uint32_t num_batches;
  uint32_t num_verts;
  uint32_t num_indices;
  uint32_t vram_bytes;
  float load_ms;
  float exposure;
  float bloom_threshold;
  float bloom_intensity;
  bool bloom_enabled;
  uint32_t num_cameras;
  float cam_pos[6][4];
  float cam_target[6][4];
} Rsx3dSceneInfo;

pocket_rsx3d *pocket_rsx3d_create(const pocket_rsx3d_shaders *shaders);
void pocket_rsx3d_reset(pocket_rsx3d *eng);
void pocket_rsx3d_destroy(pocket_rsx3d *eng);

/* Resource management (persistent RSX VRAM buffers). Returns 0 on failure. */
uint32_t pocket_rsx3d_create_geometry(pocket_rsx3d *eng,
                                      const Rsx3dVertex *verts, uint32_t vert_count,
                                      const uint32_t *indices32, const uint16_t *indices16,
                                      uint32_t index_count);
bool pocket_rsx3d_update_geometry(pocket_rsx3d *eng, uint32_t geo_id,
                                  const Rsx3dVertex *verts, uint32_t vert_count);
uint32_t pocket_rsx3d_create_dynamic_geometry(pocket_rsx3d *eng, uint32_t max_verts);
Rsx3dVertex *pocket_rsx3d_map_geometry_vb(pocket_rsx3d *eng, uint32_t geo_id, uint32_t *out_cap);
void pocket_rsx3d_commit_geometry_vb(pocket_rsx3d *eng, uint32_t geo_id, uint32_t vert_count);
void pocket_rsx3d_dispose_geometry(pocket_rsx3d *eng, uint32_t geo_id);

/* Upload RGBA8 (channels=4) or RGB8 (channels=3) texture. Returns 0 on failure. */
uint32_t pocket_rsx3d_create_texture(pocket_rsx3d *eng,
                                     const uint8_t *pixels, uint32_t width, uint32_t height,
                                     uint32_t channels, bool repeat, bool linear);
void pocket_rsx3d_dispose_texture(pocket_rsx3d *eng, uint32_t tex_id);

/* Frame command recording (invoked from JS during onFrame). */
void pocket_rsx3d_begin_frame(pocket_rsx3d *eng, float clear_r, float clear_g, float clear_b, float clear_a);
void pocket_rsx3d_set_sky(pocket_rsx3d *eng, bool enabled,
                          const float zenith[3], const float horizon[3], const float ground[3],
                          const float sun_dir[3], const float sun_col[3]);
void pocket_rsx3d_set_camera(pocket_rsx3d *eng,
                             const float view_proj_cm[16],
                             const float cam_pos[3],
                             const float cam_right[3],
                             const float cam_up[3],
                             const float cam_fwd[3],
                             float tan_half_fov, float aspect, float exposure);
void pocket_rsx3d_set_lights(pocket_rsx3d *eng,
                             const float dir_dir[3], const float dir_col[3],
                             const float pt_pos[3][4], const float pt_col[3][4],
                             const float hemi_sky[3], const float hemi_gnd[3]);
void pocket_rsx3d_set_fog(pocket_rsx3d *eng, const float fog_rgb[3], float exp2_density);
void pocket_rsx3d_set_environment(pocket_rsx3d *eng, uint32_t env_tex_id);
void pocket_rsx3d_set_bloom(pocket_rsx3d *eng, bool enabled, float threshold, float intensity);

void pocket_rsx3d_set_mirror(pocket_rsx3d *eng, bool enabled,
                             float plane_y, float reflectivity,
                             uint32_t geo_id, uint32_t tex_id,
                             const float model_cm[16],
                             const float base_color[4],
                             const float material[4],
                             const float uv_xform[4]);

void pocket_rsx3d_draw_mesh(pocket_rsx3d *eng,
                            uint32_t geo_id, uint32_t tex_id,
                            uint32_t mr_tex_id, uint32_t emissive_tex_id,
                            uint32_t normal_tex_id,
                            const float model_cm[16],
                            const float base_color[4],
                            const float emissive[3],
                            float roughness, float metalness, float env_intensity,
                            const float uv_xform[4],
                            uint32_t flags);

void pocket_rsx3d_draw_instanced(pocket_rsx3d *eng,
                                 uint32_t geo_id, uint32_t tex_id,
                                 const float *matrices_cm, const float *colors_rgb,
                                 uint32_t count,
                                 const float base_color[4],
                                 const float emissive[3],
                                 float roughness, float metalness, float env_intensity,
                                 const float uv_xform[4],
                                 uint32_t flags);

void pocket_rsx3d_draw_unlit(pocket_rsx3d *eng,
                             uint32_t geo_id, uint32_t prim_type,
                             const float model_cm[16],
                             const float base_color[4],
                             float point_size, float atten_scale,
                             uint32_t flags);

void pocket_rsx3d_end_frame(pocket_rsx3d *eng);

/* Native .p3s compiled scene streaming (loads directly from PS3 HDD into RSX VRAM). */
bool pocket_rsx3d_load_scene(pocket_rsx3d *eng, const char *path);
void pocket_rsx3d_unload_scene(pocket_rsx3d *eng);
void pocket_rsx3d_set_scene_opts(pocket_rsx3d *eng, bool draw_scene, bool gi_enabled,
                                 bool frustum_cull, float exposure_scale, float emissive_scale,
                                 bool render_720p);
void pocket_rsx3d_get_scene_info(const pocket_rsx3d *eng, Rsx3dSceneInfo *out);

/* Scene callback compatible with pocket_rsx_renderer_set_scene_callback. */
bool pocket_rsx3d_execute_pass(void *ctx, gcmContextData *gcm,
                               const pocket_rsx_surface_info *surface);

void pocket_rsx3d_get_stats(const pocket_rsx3d *eng, Rsx3dStats *out);
