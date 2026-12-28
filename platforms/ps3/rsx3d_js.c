/* QuickJS zero-copy TypedArray bindings for PlayStation 3 RSX 3D engine (globalThis.__rsx3d). */
#include "rsx3d_js.h"
#include <string.h>
#include <sys/systime.h>

static pocket_rsx3d *g_rsx3d = NULL;
static pocket_spu *g_spu = NULL;

static const uint8_t *get_typed_bytes(JSContext *ctx, JSValueConst val,
                                      size_t *out_bytes, size_t *out_bpe) {
  size_t byte_off = 0, byte_len = 0, bpe = 0;
  JSValue ab = JS_GetTypedArrayBuffer(ctx, val, &byte_off, &byte_len, &bpe);
  if (JS_IsException(ab)) {
    JS_FreeValue(ctx, JS_GetException(ctx));
    return NULL;
  }
  size_t ab_len = 0;
  uint8_t *buf = JS_GetArrayBuffer(ctx, &ab_len, ab);
  JS_FreeValue(ctx, ab);
  if (!buf || byte_off + byte_len > ab_len) return NULL;
  if (out_bytes) *out_bytes = byte_len;
  if (out_bpe) *out_bpe = bpe;
  return buf + byte_off;
}

static const float *get_f32(JSContext *ctx, JSValueConst val, size_t min_floats, size_t *out_count) {
  size_t bytes = 0, bpe = 0;
  const uint8_t *ptr = get_typed_bytes(ctx, val, &bytes, &bpe);
  if (!ptr || bpe != 4u || bytes < min_floats * 4u) return NULL;
  if (out_count) *out_count = bytes / 4u;
  return (const float *)ptr;
}

static JSValue js_create_geometry(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
  (void)this_val;
  if (!g_rsx3d || argc < 2) return JS_NewUint32(ctx, 0);
  uint32_t vcount = 0;
  if (JS_ToUint32(ctx, &vcount, argv[1]) != 0 || vcount == 0) return JS_NewUint32(ctx, 0);

  size_t fcount = 0;
  const float *verts = get_f32(ctx, argv[0], (size_t)vcount * 16u, &fcount);
  if (!verts) return JS_NewUint32(ctx, 0);

  const uint16_t *idx16 = NULL;
  const uint32_t *idx32 = NULL;
  uint32_t icount = 0;
  if (argc >= 3 && !JS_IsNull(argv[2]) && !JS_IsUndefined(argv[2])) {
    size_t ibytes = 0, bpe = 0;
    const uint8_t *iptr = get_typed_bytes(ctx, argv[2], &ibytes, &bpe);
    if (iptr && bpe == 2u) {
      idx16 = (const uint16_t *)iptr;
      icount = (uint32_t)(ibytes / 2u);
    } else if (iptr && bpe == 4u) {
      idx32 = (const uint32_t *)iptr;
      icount = (uint32_t)(ibytes / 4u);
    }
  }

  uint32_t id = pocket_rsx3d_create_geometry(
    g_rsx3d, (const Rsx3dVertex *)verts, vcount, idx32, idx16, icount);
  return JS_NewUint32(ctx, id);
}

static JSValue js_update_geometry(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
  (void)this_val;
  if (!g_rsx3d || argc < 3) return JS_FALSE;
  uint32_t geo_id = 0, vcount = 0;
  if (JS_ToUint32(ctx, &geo_id, argv[0]) != 0 ||
      JS_ToUint32(ctx, &vcount, argv[2]) != 0 || vcount == 0) {
    return JS_FALSE;
  }
  const float *verts = get_f32(ctx, argv[1], (size_t)vcount * 16u, NULL);
  if (!verts) return JS_FALSE;
  return JS_NewBool(ctx, pocket_rsx3d_update_geometry(
    g_rsx3d, geo_id, (const Rsx3dVertex *)verts, vcount));
}

static JSValue js_dispose_geometry(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
  (void)this_val;
  if (!g_rsx3d || argc < 1) return JS_UNDEFINED;
  uint32_t geo_id = 0;
  if (JS_ToUint32(ctx, &geo_id, argv[0]) == 0) pocket_rsx3d_dispose_geometry(g_rsx3d, geo_id);
  return JS_UNDEFINED;
}

static JSValue js_create_texture(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
  (void)this_val;
  if (!g_rsx3d || argc < 3) return JS_NewUint32(ctx, 0);
  uint32_t w = 0, h = 0;
  if (JS_ToUint32(ctx, &w, argv[1]) != 0 || JS_ToUint32(ctx, &h, argv[2]) != 0) {
    return JS_NewUint32(ctx, 0);
  }
  size_t bytes = 0, bpe = 0;
  const uint8_t *pixels = get_typed_bytes(ctx, argv[0], &bytes, &bpe);
  if (!pixels || bpe != 1u) return JS_NewUint32(ctx, 0);
  uint32_t channels = 4u;
  if (bytes >= (size_t)w * h * 4u) channels = 4u;
  else if (bytes >= (size_t)w * h * 3u) channels = 3u;
  else return JS_NewUint32(ctx, 0);
  bool repeat = argc >= 4 ? (JS_ToBool(ctx, argv[3]) > 0) : true;
  bool linear = argc >= 5 ? (JS_ToBool(ctx, argv[4]) > 0) : true;
  uint32_t id = pocket_rsx3d_create_texture(g_rsx3d, pixels, w, h, channels, repeat, linear);
  return JS_NewUint32(ctx, id);
}

static JSValue js_dispose_texture(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
  (void)this_val;
  if (!g_rsx3d || argc < 1) return JS_UNDEFINED;
  uint32_t tex_id = 0;
  if (JS_ToUint32(ctx, &tex_id, argv[0]) == 0) pocket_rsx3d_dispose_texture(g_rsx3d, tex_id);
  return JS_UNDEFINED;
}

static JSValue js_begin_frame(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
  (void)this_val;
  if (!g_rsx3d) return JS_UNDEFINED;
  double r = 0.0, g = 0.0, b = 0.0, a = 1.0;
  if (argc >= 1) JS_ToFloat64(ctx, &r, argv[0]);
  if (argc >= 2) JS_ToFloat64(ctx, &g, argv[1]);
  if (argc >= 3) JS_ToFloat64(ctx, &b, argv[2]);
  if (argc >= 4) JS_ToFloat64(ctx, &a, argv[3]);
  pocket_rsx3d_begin_frame(g_rsx3d, (float)r, (float)g, (float)b, (float)a);
  return JS_UNDEFINED;
}

static JSValue js_set_sky(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
  (void)this_val;
  if (!g_rsx3d || argc < 1) return JS_UNDEFINED;
  bool enabled = JS_ToBool(ctx, argv[0]) > 0;
  if (!enabled) {
    pocket_rsx3d_set_sky(g_rsx3d, false, NULL, NULL, NULL, NULL, NULL);
    return JS_UNDEFINED;
  }
  if (argc < 2) return JS_UNDEFINED;
  const float *p = get_f32(ctx, argv[1], 15, NULL);
  if (!p) return JS_UNDEFINED;
  pocket_rsx3d_set_sky(g_rsx3d, true, p + 0, p + 3, p + 6, p + 9, p + 12);
  return JS_UNDEFINED;
}

static JSValue js_set_camera(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
  (void)this_val;
  if (!g_rsx3d || argc < 1) return JS_UNDEFINED;
  const float *p = get_f32(ctx, argv[0], 31, NULL);
  if (!p) return JS_UNDEFINED;
  pocket_rsx3d_set_camera(g_rsx3d, p + 0, p + 16, p + 19, p + 22, p + 25, p[28], p[29], p[30]);
  return JS_UNDEFINED;
}

static JSValue js_set_lights(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
  (void)this_val;
  if (!g_rsx3d || argc < 1) return JS_UNDEFINED;
  const float *p = get_f32(ctx, argv[0], 36, NULL);
  if (!p) return JS_UNDEFINED;
  float pt_pos[3][4];
  float pt_col[3][4];
  memcpy(pt_pos[0], p + 6,  16);
  memcpy(pt_col[0], p + 10, 16);
  memcpy(pt_pos[1], p + 14, 16);
  memcpy(pt_col[1], p + 18, 16);
  memcpy(pt_pos[2], p + 22, 16);
  memcpy(pt_col[2], p + 26, 16);
  pocket_rsx3d_set_lights(g_rsx3d, p + 0, p + 3, pt_pos, pt_col, p + 30, p + 33);
  return JS_UNDEFINED;
}

static JSValue js_set_fog(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
  (void)this_val;
  if (!g_rsx3d || argc < 4) return JS_UNDEFINED;
  double r = 0, g = 0, b = 0, d = 0;
  JS_ToFloat64(ctx, &r, argv[0]);
  JS_ToFloat64(ctx, &g, argv[1]);
  JS_ToFloat64(ctx, &b, argv[2]);
  JS_ToFloat64(ctx, &d, argv[3]);
  float rgb[3] = {(float)r, (float)g, (float)b};
  pocket_rsx3d_set_fog(g_rsx3d, rgb, (float)d);
  return JS_UNDEFINED;
}

static JSValue js_set_environment(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
  (void)this_val;
  if (!g_rsx3d || argc < 1) return JS_UNDEFINED;
  uint32_t tex_id = 0;
  if (JS_ToUint32(ctx, &tex_id, argv[0]) == 0) pocket_rsx3d_set_environment(g_rsx3d, tex_id);
  return JS_UNDEFINED;
}

static JSValue js_set_mirror(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
  (void)this_val;
  if (!g_rsx3d || argc < 1) return JS_UNDEFINED;
  bool enabled = JS_ToBool(ctx, argv[0]) > 0;
  if (!enabled) {
    pocket_rsx3d_set_mirror(g_rsx3d, false, 0.0f, 0.0f, 0, 0, NULL, NULL, NULL, NULL);
    return JS_UNDEFINED;
  }
  if (argc < 6) return JS_UNDEFINED;
  double py = 0.0, refl = 0.5;
  uint32_t geo_id = 0, tex_id = 0;
  JS_ToFloat64(ctx, &py, argv[1]);
  JS_ToFloat64(ctx, &refl, argv[2]);
  JS_ToUint32(ctx, &geo_id, argv[3]);
  JS_ToUint32(ctx, &tex_id, argv[4]);
  const float *p = get_f32(ctx, argv[5], 28, NULL);
  if (!p) return JS_UNDEFINED;
  pocket_rsx3d_set_mirror(g_rsx3d, true, (float)py, (float)refl, geo_id, tex_id,
                          p + 0, p + 16, p + 20, p + 24);
  return JS_UNDEFINED;
}

static JSValue js_draw_mesh(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
  (void)this_val;
  if (!g_rsx3d || argc < 4) return JS_UNDEFINED;
  uint32_t geo_id = 0, tex_id = 0, flags = 0, mr_tex_id = 0, em_tex_id = 0, nrm_tex_id = 0;
  if (JS_ToUint32(ctx, &geo_id, argv[0]) != 0 ||
      JS_ToUint32(ctx, &tex_id, argv[1]) != 0 ||
      JS_ToUint32(ctx, &flags, argv[3]) != 0) {
    return JS_UNDEFINED;
  }
  if (argc >= 5) JS_ToUint32(ctx, &mr_tex_id, argv[4]);
  if (argc >= 6) JS_ToUint32(ctx, &em_tex_id, argv[5]);
  if (argc >= 7) JS_ToUint32(ctx, &nrm_tex_id, argv[6]);
  const float *p = get_f32(ctx, argv[2], 30, NULL);
  if (!p) return JS_UNDEFINED;
  /* Layout: [0..15] model, [16..19] baseColor, [20..22] emissive,
   *         [23] rough, [24] metal, [25] envInt, [26..29] uvXform. */
  pocket_rsx3d_draw_mesh(g_rsx3d, geo_id, tex_id, mr_tex_id, em_tex_id, nrm_tex_id,
                         p + 0, p + 16, p + 20, p[23], p[24], p[25], p + 26, flags);
  return JS_UNDEFINED;
}

static JSValue js_draw_instanced(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
  (void)this_val;
  if (!g_rsx3d || argc < 7) return JS_UNDEFINED;
  uint32_t geo_id = 0, tex_id = 0, count = 0, flags = 0;
  if (JS_ToUint32(ctx, &geo_id, argv[0]) != 0 ||
      JS_ToUint32(ctx, &tex_id, argv[1]) != 0 ||
      JS_ToUint32(ctx, &count, argv[4]) != 0 ||
      JS_ToUint32(ctx, &flags, argv[6]) != 0 || count == 0) {
    return JS_UNDEFINED;
  }
  const float *mats = get_f32(ctx, argv[2], (size_t)count * 16u, NULL);
  if (!mats) return JS_UNDEFINED;
  const float *cols = NULL;
  if (!JS_IsNull(argv[3]) && !JS_IsUndefined(argv[3])) {
    cols = get_f32(ctx, argv[3], (size_t)count * 3u, NULL);
  }
  const float *p = get_f32(ctx, argv[5], 14, NULL);
  if (!p) return JS_UNDEFINED;
  /* Layout: [0..3] baseColor, [4..6] emissive, [7] rough, [8] metal, [9] envInt, [10..13] uvXform. */
  pocket_rsx3d_draw_instanced(g_rsx3d, geo_id, tex_id, mats, cols, count,
                              p + 0, p + 4, p[7], p[8], p[9], p + 10, flags);
  return JS_UNDEFINED;
}

static JSValue js_draw_unlit(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
  (void)this_val;
  if (!g_rsx3d || argc < 4) return JS_UNDEFINED;
  uint32_t geo_id = 0, prim_type = 0, flags = 0;
  if (JS_ToUint32(ctx, &geo_id, argv[0]) != 0 ||
      JS_ToUint32(ctx, &prim_type, argv[1]) != 0 ||
      JS_ToUint32(ctx, &flags, argv[3]) != 0) {
    return JS_UNDEFINED;
  }
  const float *p = get_f32(ctx, argv[2], 22, NULL);
  if (!p) return JS_UNDEFINED;
  pocket_rsx3d_draw_unlit(g_rsx3d, geo_id, prim_type, p + 0, p + 16, p[20], p[21], flags);
  return JS_UNDEFINED;
}

static JSValue js_end_frame(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
  (void)ctx; (void)this_val; (void)argc; (void)argv;
  if (g_rsx3d) pocket_rsx3d_end_frame(g_rsx3d);
  return JS_UNDEFINED;
}

static JSValue js_get_stats(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
  (void)this_val; (void)argc; (void)argv;
  Rsx3dStats st;
  pocket_rsx3d_get_stats(g_rsx3d, &st);
  JSValue obj = JS_NewObject(ctx);
  if (JS_IsException(obj)) return obj;
  JS_SetPropertyStr(ctx, obj, "drawCalls",  JS_NewUint32(ctx, st.draw_calls));
  JS_SetPropertyStr(ctx, obj, "triangles",  JS_NewUint32(ctx, st.triangles));
  JS_SetPropertyStr(ctx, obj, "points",     JS_NewUint32(ctx, st.points));
  JS_SetPropertyStr(ctx, obj, "lines",      JS_NewUint32(ctx, st.lines));
  JS_SetPropertyStr(ctx, obj, "geometries", JS_NewUint32(ctx, st.geometries));
  JS_SetPropertyStr(ctx, obj, "textures",   JS_NewUint32(ctx, st.textures));
  JS_SetPropertyStr(ctx, obj, "vramBytes",  JS_NewUint32(ctx, st.vram_bytes));
  JS_SetPropertyStr(ctx, obj, "tvWidth",    JS_NewUint32(ctx, st.tv_width));
  JS_SetPropertyStr(ctx, obj, "tvHeight",      JS_NewUint32(ctx, st.tv_height));
  JS_SetPropertyStr(ctx, obj, "renderMs",      JS_NewFloat64(ctx, (double)st.render_ms));
  JS_SetPropertyStr(ctx, obj, "culledBatches", JS_NewUint32(ctx, st.culled_batches));
  JS_SetPropertyStr(ctx, obj, "totalBatches",  JS_NewUint32(ctx, st.total_batches));
  return obj;
}

static JSValue js_now_ms(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
  (void)this_val; (void)argc; (void)argv;
  u64 sec = 0, nsec = 0;
  sysGetCurrentTime(&sec, &nsec);
  double ms = (double)sec * 1000.0 + (double)nsec * 1e-6;
  return JS_NewFloat64(ctx, ms);
}

static JSValue js_set_bloom(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
  (void)this_val;
  if (!g_rsx3d || argc < 1) return JS_UNDEFINED;
  bool en = JS_ToBool(ctx, argv[0]) > 0;
  double thresh = 0.58, intensity = 0.55;
  if (argc >= 2) JS_ToFloat64(ctx, &thresh, argv[1]);
  if (argc >= 3) JS_ToFloat64(ctx, &intensity, argv[2]);
  pocket_rsx3d_set_bloom(g_rsx3d, en, (float)thresh, (float)intensity);
  return JS_UNDEFINED;
}

static JSValue js_create_dynamic_geometry(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
  (void)this_val;
  if (!g_rsx3d || argc < 1) return JS_NewUint32(ctx, 0);
  uint32_t max_verts = 0;
  if (JS_ToUint32(ctx, &max_verts, argv[0]) != 0 || max_verts == 0) return JS_NewUint32(ctx, 0);
  return JS_NewUint32(ctx, pocket_rsx3d_create_dynamic_geometry(g_rsx3d, max_verts));
}

static JSValue js_spu_marching_cubes(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
  (void)this_val;
  if (!g_rsx3d || !g_spu || argc < 7) return JS_NewUint32(ctx, 0);
  uint32_t geo_id = 0, grid_n = 36, color_mode = 0;
  double bounds_half = 2.4, iso = 1.0, time = 0.0;
  if (JS_ToUint32(ctx, &geo_id, argv[0]) != 0 ||
      JS_ToUint32(ctx, &grid_n, argv[1]) != 0 ||
      JS_ToFloat64(ctx, &bounds_half, argv[2]) != 0 ||
      JS_ToFloat64(ctx, &iso, argv[3]) != 0 ||
      JS_ToFloat64(ctx, &time, argv[4]) != 0 ||
      JS_ToUint32(ctx, &color_mode, argv[5]) != 0) {
    return JS_NewUint32(ctx, 0);
  }
  size_t flen = 0;
  const float *balls = get_f32(ctx, argv[6], 4, &flen);
  if (!balls || flen < 4) return JS_NewUint32(ctx, 0);
  uint32_t verts = pocket_spu_marching_cubes(g_spu, g_rsx3d, geo_id, grid_n,
                                             (float)bounds_half, (float)iso,
                                             (float)time, color_mode,
                                             balls, (uint32_t)(flen / 4u));
  return JS_NewUint32(ctx, verts);
}

static JSValue js_spu_init_particles(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
  (void)this_val;
  if (!g_spu || argc < 3) return JS_FALSE;
  uint32_t count = 0;
  double inner_r = 2.2, outer_r = 12.0;
  if (JS_ToUint32(ctx, &count, argv[0]) != 0 ||
      JS_ToFloat64(ctx, &inner_r, argv[1]) != 0 ||
      JS_ToFloat64(ctx, &outer_r, argv[2]) != 0) {
    return JS_FALSE;
  }
  return pocket_spu_init_particles(g_spu, count, (float)inner_r, (float)outer_r) ? JS_TRUE : JS_FALSE;
}

static JSValue js_spu_step_particles(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
  (void)this_val;
  if (!g_rsx3d || !g_spu || argc < 5) return JS_NewUint32(ctx, 0);
  uint32_t geo_id = 0, count = 0;
  double time = 0.0, curl_amp = 0.8, swirl_speed = 1.0;
  if (JS_ToUint32(ctx, &geo_id, argv[0]) != 0 ||
      JS_ToUint32(ctx, &count, argv[1]) != 0 ||
      JS_ToFloat64(ctx, &time, argv[2]) != 0 ||
      JS_ToFloat64(ctx, &curl_amp, argv[3]) != 0 ||
      JS_ToFloat64(ctx, &swirl_speed, argv[4]) != 0) {
    return JS_NewUint32(ctx, 0);
  }
  uint32_t verts = pocket_spu_step_particles(g_spu, g_rsx3d, geo_id, count,
                                             (float)time, (float)curl_amp, (float)swirl_speed);
  return JS_NewUint32(ctx, verts);
}

static JSValue js_get_spu_stats(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
  (void)this_val; (void)argc; (void)argv;
  PocketSpuStats st;
  pocket_spu_get_stats(g_spu, &st);
  JSValue obj = JS_NewObject(ctx);
  if (JS_IsException(obj)) return obj;
  JS_SetPropertyStr(ctx, obj, "activeSpus",      JS_NewUint32(ctx, st.active_spus));
  JS_SetPropertyStr(ctx, obj, "lastMs",          JS_NewFloat64(ctx, (double)st.last_ms));
  JS_SetPropertyStr(ctx, obj, "lastVerts",       JS_NewUint32(ctx, st.last_verts));
  JS_SetPropertyStr(ctx, obj, "totalDispatches", JS_NewUint32(ctx, st.total_dispatches));
  return obj;
}

static JSValue js_load_scene(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
  (void)this_val;
  if (!g_rsx3d || argc < 1) return JS_FALSE;
  const char *path = JS_ToCString(ctx, argv[0]);
  if (!path) return JS_FALSE;
  bool ok = pocket_rsx3d_load_scene(g_rsx3d, path);
  JS_FreeCString(ctx, path);
  return ok ? JS_TRUE : JS_FALSE;
}

static JSValue js_unload_scene(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
  (void)ctx; (void)this_val; (void)argc; (void)argv;
  if (g_rsx3d) pocket_rsx3d_unload_scene(g_rsx3d);
  return JS_UNDEFINED;
}

static JSValue js_set_scene_opts(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
  (void)this_val;
  if (!g_rsx3d) return JS_UNDEFINED;
  bool draw = argc >= 1 ? (JS_ToBool(ctx, argv[0]) > 0) : true;
  bool gi   = argc >= 2 ? (JS_ToBool(ctx, argv[1]) > 0) : true;
  bool cull = argc >= 3 ? (JS_ToBool(ctx, argv[2]) > 0) : true;
  double exp_s = 1.0, emi_s = 1.0;
  if (argc >= 4) JS_ToFloat64(ctx, &exp_s, argv[3]);
  if (argc >= 5) JS_ToFloat64(ctx, &emi_s, argv[4]);
  bool r720 = argc >= 6 ? (JS_ToBool(ctx, argv[5]) > 0) : true;
  pocket_rsx3d_set_scene_opts(g_rsx3d, draw, gi, cull, (float)exp_s, (float)emi_s, r720);
  return JS_UNDEFINED;
}

static JSValue js_get_scene_info(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
  (void)this_val; (void)argc; (void)argv;
  Rsx3dSceneInfo info;
  pocket_rsx3d_get_scene_info(g_rsx3d, &info);
  JSValue obj = JS_NewObject(ctx);
  if (JS_IsException(obj)) return obj;
  JS_SetPropertyStr(ctx, obj, "loaded",         JS_NewBool(ctx, info.loaded));
  JS_SetPropertyStr(ctx, obj, "numTextures",    JS_NewUint32(ctx, info.num_textures));
  JS_SetPropertyStr(ctx, obj, "numBatches",     JS_NewUint32(ctx, info.num_batches));
  JS_SetPropertyStr(ctx, obj, "numVerts",       JS_NewUint32(ctx, info.num_verts));
  JS_SetPropertyStr(ctx, obj, "numIndices",     JS_NewUint32(ctx, info.num_indices));
  JS_SetPropertyStr(ctx, obj, "vramBytes",      JS_NewUint32(ctx, info.vram_bytes));
  JS_SetPropertyStr(ctx, obj, "loadMs",         JS_NewFloat64(ctx, (double)info.load_ms));
  JS_SetPropertyStr(ctx, obj, "exposure",       JS_NewFloat64(ctx, (double)info.exposure));
  JS_SetPropertyStr(ctx, obj, "bloomThreshold", JS_NewFloat64(ctx, (double)info.bloom_threshold));
  JS_SetPropertyStr(ctx, obj, "bloomIntensity", JS_NewFloat64(ctx, (double)info.bloom_intensity));
  JS_SetPropertyStr(ctx, obj, "bloomEnabled",   JS_NewBool(ctx, info.bloom_enabled));
  JSValue cams = JS_NewArray(ctx);
  for (uint32_t i = 0; i < info.num_cameras; i++) {
    JSValue c = JS_NewObject(ctx);
    JSValue p = JS_NewArray(ctx);
    JSValue t = JS_NewArray(ctx);
    for (int k = 0; k < 3; k++) {
      JS_SetPropertyUint32(ctx, p, (uint32_t)k, JS_NewFloat64(ctx, (double)info.cam_pos[i][k]));
      JS_SetPropertyUint32(ctx, t, (uint32_t)k, JS_NewFloat64(ctx, (double)info.cam_target[i][k]));
    }
    JS_SetPropertyStr(ctx, c, "position", p);
    JS_SetPropertyStr(ctx, c, "target",   t);
    JS_SetPropertyStr(ctx, c, "fov",      JS_NewFloat64(ctx, (double)info.cam_pos[i][3]));
    JS_SetPropertyUint32(ctx, cams, i, c);
  }
  JS_SetPropertyStr(ctx, obj, "cameras", cams);
  return obj;
}

static const JSCFunctionListEntry kRsx3dFuncs[] = {
  JS_CFUNC_DEF("createGeometry",        3, js_create_geometry),
  JS_CFUNC_DEF("createDynamicGeometry", 1, js_create_dynamic_geometry),
  JS_CFUNC_DEF("updateGeometry",        3, js_update_geometry),
  JS_CFUNC_DEF("disposeGeometry",       1, js_dispose_geometry),
  JS_CFUNC_DEF("createTexture",         5, js_create_texture),
  JS_CFUNC_DEF("disposeTexture",        1, js_dispose_texture),
  JS_CFUNC_DEF("beginFrame",            4, js_begin_frame),
  JS_CFUNC_DEF("setSky",                2, js_set_sky),
  JS_CFUNC_DEF("setCamera",             1, js_set_camera),
  JS_CFUNC_DEF("setLights",             1, js_set_lights),
  JS_CFUNC_DEF("setFog",                4, js_set_fog),
  JS_CFUNC_DEF("setEnvironment",        1, js_set_environment),
  JS_CFUNC_DEF("setBloom",              3, js_set_bloom),
  JS_CFUNC_DEF("setMirror",             6, js_set_mirror),
  JS_CFUNC_DEF("drawMesh",              7, js_draw_mesh),
  JS_CFUNC_DEF("drawInstanced",         7, js_draw_instanced),
  JS_CFUNC_DEF("drawUnlit",             4, js_draw_unlit),
  JS_CFUNC_DEF("endFrame",              0, js_end_frame),
  JS_CFUNC_DEF("getStats",              0, js_get_stats),
  JS_CFUNC_DEF("spuMarchingCubes",      7, js_spu_marching_cubes),
  JS_CFUNC_DEF("spuInitParticles",      3, js_spu_init_particles),
  JS_CFUNC_DEF("spuStepParticles",      5, js_spu_step_particles),
  JS_CFUNC_DEF("getSpuStats",           0, js_get_spu_stats),
  JS_CFUNC_DEF("loadScene",             1, js_load_scene),
  JS_CFUNC_DEF("unloadScene",           0, js_unload_scene),
  JS_CFUNC_DEF("setSceneOpts",          6, js_set_scene_opts),
  JS_CFUNC_DEF("getSceneInfo",          0, js_get_scene_info),
  JS_CFUNC_DEF("nowMs",                 0, js_now_ms),
};

bool pocket_rsx3d_js_install(JSContext *ctx, pocket_rsx3d *engine, pocket_spu *spu) {
  if (!ctx || !engine) return false;
  g_rsx3d = engine;
  g_spu = spu;
  JSValue global = JS_GetGlobalObject(ctx);
  JSValue api = JS_NewObject(ctx);
  if (JS_IsException(api)) {
    JS_FreeValue(ctx, global);
    return false;
  }
  JS_SetPropertyFunctionList(ctx, api, kRsx3dFuncs, (int)(sizeof kRsx3dFuncs / sizeof kRsx3dFuncs[0]));
  JS_SetPropertyStr(ctx, global, "__rsx3d", api);
  JS_FreeValue(ctx, global);
  return true;
}
