/* PlayStation 3 RSX hardware GPU Renderer & DisplayOutput driver over PocketJS ABI. */
#include "rsx_driver.h"
#include <malloc.h>
#include <math.h>
#include <pocket_spec.h>
#include <stdlib.h>
#include <string.h>
#include <sysutil/video.h>
#include <unistd.h>

#define PS3_CB_SIZE           0x200000u
#define PS3_HOST_SIZE         (32u * 1024u * 1024u)
#define RSX_MAX_VERTICES      65536u
#define RSX_MAX_COMMANDS      4096u
#define RSX_MAX_TEX_DIM       4096u
#define RSX_GLYPH_PAGE_DIM    2048u
#define RSX_DEFAULT_BUDGET    (48u * 1024u * 1024u)

#define HAS(p, type, field) \
  ((p) && (p)->struct_size >= offsetof(type, field) + sizeof((p)->field))

#define READ_RECORD(dst, src, type, field) \
  (HAS(src, type, field) \
     ? (memset(&(dst), 0, sizeof(dst)), \
        memcpy(&(dst), (src), \
               (src)->struct_size < sizeof(dst) ? (src)->struct_size : sizeof(dst)), \
        true) \
     : false)

#define WRITE_RECORD(out, value, type, field) \
  (HAS(out, type, field) \
     ? (memcpy((out), &(value), \
               (out)->struct_size < sizeof(value) ? (out)->struct_size : sizeof(value)), \
        true) \
     : false)

static inline u32 align_up(u32 v, u32 a) {
  return (v + a - 1u) & ~(a - 1u);
}

static inline void rsx_mem_barrier(void) {
  __asm__ volatile("eieio" ::: "memory");
}

typedef struct {
  float x, y;
  float u, v;
  float r, g, b, a;
} RsxVertex;

typedef struct {
  int32_t x0, y0, x1, y1;
} RsxClip;

typedef struct {
  gcmTexture gcm;
  void *vram;
  size_t bytes;
  bool linear;
} RsxTex;

typedef struct RsxCache {
  struct RsxCache *next;
  RsxTex tex;
  int32_t handle;
  uint64_t revision;
  uint64_t stamp;
  uint32_t page;
  bool font;
  uint32_t refs;
} RsxCache;

typedef struct {
  const RsxTex *tex;
  uint32_t first;
  uint32_t count;
  RsxClip clip;
} RsxCommand;

struct pocket_rsx_display {
  pocket_rsx_renderer *renderer;
  uint32_t role;
  uint32_t reported_width;
  uint32_t reported_height;
  uint64_t id;
  uint64_t token;
  pocket_rect region;
  bool acquired;
  bool flushed;
};

struct pocket_rsx_renderer {
  gcmContextData *ctx;
  void *host_addr;
  u32 tv_width;
  u32 tv_height;
  u32 tv_pitch;
  u32 *fb_ptr[2];
  u32 fb_offset[2];
  void *depth_ptr;
  u32 depth_offset;
  u32 depth_pitch;
  int current;
  int last_presented;
  bool has_presented;
  uint64_t frame_count;

  void *vp_copy;
  const rsxVertexProgram *vp;
  void *vp_ucode;
  u32 vp_ucode_size;
  void *fp_copy;
  const rsxFragmentProgram *fp;
  void *fp_ucode;
  u32 fp_offset;
  u32 finish_ref;

  RsxVertex *vertices;
  u32 vb_offset;
  RsxCommand *commands;
  RsxCache **refs;
  uint32_t vertex_count;
  uint32_t command_count;
  size_t ref_count;
  bool tex_dirty;

  RsxTex white;
  RsxCache *cache;
  size_t cache_bytes;
  size_t texture_budget;
  uint64_t stamp;
  uint64_t next_submission;
  uint64_t pending_submission;
  bool pending_terminal;
  uint32_t last_vertices;
  uint32_t last_commands;

  pocket_rsx_scene_fn scene_fn;
  void *scene_ctx;

  pocket_rsx_display *display;
};

static uint64_t g_next_display_id = 1;

typedef struct {
  pocket_rsx_renderer *renderer;
  pocket_render_resources resources;
  uint32_t width;
  uint32_t height;
} RsxBuild;

static float word_x(uint32_t word) { return (float)(int16_t)word; }
static float word_y(uint32_t word) { return (float)(int16_t)(word >> 16); }
static float word_w(uint32_t word) { return (float)(word & 65535u); }
static float word_h(uint32_t word) { return (float)(word >> 16); }
static float word_float(uint32_t word) {
  float v;
  memcpy(&v, &word, 4);
  return v;
}
static void unpack_color(uint32_t c, float *v) {
  for (unsigned i = 0; i < 4; i++) {
    v[i] = (float)((c >> (i * 8)) & 255u) / 255.0f;
  }
}

static void wait_flip(void) {
  for (unsigned i = 0; i < 10000 && gcmGetFlipStatus() != 0; i++) {
    usleep(200);
  }
}

static void queue_flip(gcmContextData *ctx, u8 buffer_id) {
  gcmResetFlipStatus();
  for (unsigned i = 0; i < 10000 && gcmSetFlip(ctx, buffer_id) != 0; i++) {
    usleep(200);
  }
  rsxFlushBuffer(ctx);
  gcmSetWaitFlip(ctx);
}

static void fetch_texel(const pocket_texture_view *source, uint32_t x, uint32_t y, uint8_t *out) {
  size_t index = (size_t)y * source->width + x;
  out[0] = out[1] = out[2] = out[3] = 0;
  switch (source->format) {
  case POCKET_TEX_FORMAT_BGR565: {
    if ((index + 1) * 2 > source->byte_length) return;
    uint32_t pixel = (uint32_t)source->pixels[index * 2] |
                     ((uint32_t)source->pixels[index * 2 + 1] << 8);
    uint32_t red = pixel & 0x1fu;
    uint32_t green = (pixel >> 5) & 0x3fu;
    uint32_t blue = (pixel >> 11) & 0x1fu;
    out[0] = (uint8_t)((red << 3) | (red >> 2));
    out[1] = (uint8_t)((green << 2) | (green >> 4));
    out[2] = (uint8_t)((blue << 3) | (blue >> 2));
    out[3] = 255;
    return;
  }
  case POCKET_TEX_FORMAT_RGB565: {
    if ((index + 1) * 2 > source->byte_length) return;
    uint32_t pixel = (uint32_t)source->pixels[index * 2] |
                     ((uint32_t)source->pixels[index * 2 + 1] << 8);
    uint32_t red = (pixel >> 11) & 0x1fu;
    uint32_t green = (pixel >> 5) & 0x3fu;
    uint32_t blue = pixel & 0x1fu;
    out[0] = (uint8_t)((red << 3) | (red >> 2));
    out[1] = (uint8_t)((green << 2) | (green >> 4));
    out[2] = (uint8_t)((blue << 3) | (blue >> 2));
    out[3] = 255;
    return;
  }
  case POCKET_TEX_FORMAT_ABGR4444: {
    if ((index + 1) * 2 > source->byte_length) return;
    uint32_t pixel = (uint32_t)source->pixels[index * 2] |
                     ((uint32_t)source->pixels[index * 2 + 1] << 8);
    out[0] = (uint8_t)((pixel & 0x0fu) * 17u);
    out[1] = (uint8_t)(((pixel >> 4) & 0x0fu) * 17u);
    out[2] = (uint8_t)(((pixel >> 8) & 0x0fu) * 17u);
    out[3] = (uint8_t)(((pixel >> 12) & 0x0fu) * 17u);
    return;
  }
  case POCKET_TEX_FORMAT_RGBA8: {
    if ((index + 1) * 4 > source->byte_length) return;
    memcpy(out, source->pixels + index * 4, 4);
    return;
  }
  case POCKET_TEX_FORMAT_INDEXED8: {
    if (index + 1 > source->byte_length || source->palette_byte_length < 1024) return;
    memcpy(out, source->palette + (size_t)source->pixels[index] * 4, 4);
    return;
  }
  default:
    return;
  }
}

static void tex_destroy(RsxTex *t) {
  if (t && t->vram) {
    rsxFree(t->vram);
    t->vram = NULL;
    t->bytes = 0;
  }
}

static bool tex_upload_rgba(RsxTex *tex, const pocket_texture_view *src, bool linear) {
  u32 w = src->width;
  u32 h = src->height;
  u32 pitch = align_up(w * 4u, 64u);
  size_t bytes = (size_t)pitch * h;
  uint8_t *vram = (uint8_t *)rsxMemalign(128, bytes);
  if (!vram) return false;

  for (u32 y = 0; y < h; y++) {
    uint8_t *dst_row = vram + (size_t)y * pitch;
    if (src->format == POCKET_TEX_FORMAT_RGBA8 && (size_t)(y + 1) * w * 4 <= src->byte_length) {
      const uint8_t *srow = src->pixels + (size_t)y * w * 4;
      for (u32 x = 0; x < w; x++) {
        dst_row[x * 4 + 0] = srow[x * 4 + 3]; /* A */
        dst_row[x * 4 + 1] = srow[x * 4 + 0]; /* R */
        dst_row[x * 4 + 2] = srow[x * 4 + 1]; /* G */
        dst_row[x * 4 + 3] = srow[x * 4 + 2]; /* B */
      }
    } else {
      for (u32 x = 0; x < w; x++) {
        uint8_t rgba[4];
        fetch_texel(src, x, y, rgba);
        dst_row[x * 4 + 0] = rgba[3];
        dst_row[x * 4 + 1] = rgba[0];
        dst_row[x * 4 + 2] = rgba[1];
        dst_row[x * 4 + 3] = rgba[2];
      }
    }
  }
  rsx_mem_barrier();

  u32 offset = 0;
  rsxAddressToOffset(vram, &offset);
  memset(&tex->gcm, 0, sizeof tex->gcm);
  tex->gcm.format = GCM_TEXTURE_FORMAT_A8R8G8B8 | GCM_TEXTURE_FORMAT_LIN | GCM_TEXTURE_FORMAT_NRM;
  tex->gcm.mipmap = 1;
  tex->gcm.dimension = GCM_TEXTURE_DIMS_2D;
  tex->gcm.cubemap = GCM_FALSE;
  tex->gcm.remap = GCM_TEXTURE_REMAP_MODE(
    GCM_TEXTURE_REMAP_ORDER_XYXY,
    GCM_TEXTURE_REMAP_COLOR_A,
    GCM_TEXTURE_REMAP_COLOR_R,
    GCM_TEXTURE_REMAP_COLOR_G,
    GCM_TEXTURE_REMAP_COLOR_B,
    GCM_TEXTURE_REMAP_TYPE_REMAP,
    GCM_TEXTURE_REMAP_TYPE_REMAP,
    GCM_TEXTURE_REMAP_TYPE_REMAP,
    GCM_TEXTURE_REMAP_TYPE_REMAP);
  tex->gcm.width = (u16)w;
  tex->gcm.height = (u16)h;
  tex->gcm.depth = 1;
  tex->gcm.location = GCM_LOCATION_RSX;
  tex->gcm.pitch = pitch;
  tex->gcm.offset = offset;
  tex->vram = vram;
  tex->bytes = bytes;
  tex->linear = linear;
  return true;
}

/* Upload an A8 glyph coverage page as 1-byte-per-texel B8 linear texture,
 * remapped to (R=1, G=1, B=1, A=coverage). */
static bool tex_upload_a8(RsxTex *tex, const uint8_t *coverage, u32 w, u32 h, bool linear) {
  u32 pitch = align_up(w, 64u);
  size_t bytes = (size_t)pitch * h;
  uint8_t *vram = (uint8_t *)rsxMemalign(128, bytes);
  if (!vram) return false;

  for (u32 y = 0; y < h; y++) {
    uint8_t *dst_row = vram + (size_t)y * pitch;
    memcpy(dst_row, coverage + (size_t)y * w, w);
    if (pitch > w) memset(dst_row + w, 0, pitch - w);
  }
  rsx_mem_barrier();

  u32 offset = 0;
  rsxAddressToOffset(vram, &offset);
  memset(&tex->gcm, 0, sizeof tex->gcm);
  tex->gcm.format = GCM_TEXTURE_FORMAT_B8 | GCM_TEXTURE_FORMAT_LIN | GCM_TEXTURE_FORMAT_NRM;
  tex->gcm.mipmap = 1;
  tex->gcm.dimension = GCM_TEXTURE_DIMS_2D;
  tex->gcm.cubemap = GCM_FALSE;
  tex->gcm.remap = GCM_TEXTURE_REMAP_MODE(
    GCM_TEXTURE_REMAP_ORDER_XYXY,
    GCM_TEXTURE_REMAP_COLOR_B,
    GCM_TEXTURE_REMAP_COLOR_R,
    GCM_TEXTURE_REMAP_COLOR_G,
    GCM_TEXTURE_REMAP_COLOR_B,
    GCM_TEXTURE_REMAP_TYPE_REMAP,
    GCM_TEXTURE_REMAP_TYPE_ONE,
    GCM_TEXTURE_REMAP_TYPE_ONE,
    GCM_TEXTURE_REMAP_TYPE_ONE);
  tex->gcm.width = (u16)w;
  tex->gcm.height = (u16)h;
  tex->gcm.depth = 1;
  tex->gcm.location = GCM_LOCATION_RSX;
  tex->gcm.pitch = pitch;
  tex->gcm.offset = offset;
  tex->vram = vram;
  tex->bytes = bytes;
  tex->linear = linear;
  return true;
}

static void cache_delete(pocket_rsx_renderer *r, RsxCache **slot) {
  RsxCache *e = *slot;
  *slot = e->next;
  r->cache_bytes -= e->tex.bytes;
  tex_destroy(&e->tex);
  free(e);
}

static bool reserve_cache(pocket_rsx_renderer *r, size_t bytes) {
  if (bytes > r->texture_budget) return false;
  while (r->cache_bytes > r->texture_budget - bytes) {
    RsxCache **oldest = NULL;
    for (RsxCache **p = &r->cache; *p; p = &(*p)->next) {
      if (!(*p)->refs && (!oldest || (*p)->stamp < (*oldest)->stamp)) oldest = p;
    }
    if (!oldest) return false;
    cache_delete(r, oldest);
  }
  return true;
}

static bool pin_cache(pocket_rsx_renderer *r, RsxCache *e) {
  for (size_t i = 0; i < r->ref_count; i++) {
    if (r->refs[i] == e) return true;
  }
  if (r->ref_count >= RSX_MAX_COMMANDS) return false;
  r->refs[r->ref_count++] = e;
  e->refs++;
  return true;
}

static void unpin_all(pocket_rsx_renderer *r) {
  for (size_t i = 0; i < r->ref_count; i++) {
    if (r->refs[i]->refs > 0) r->refs[i]->refs--;
  }
  r->ref_count = 0;
}

static RsxCache *find_cache(pocket_rsx_renderer *r, int32_t handle, uint64_t revision,
                            bool font, uint32_t page) {
  for (RsxCache *e = r->cache; e; e = e->next) {
    if (e->handle == handle && e->revision == revision &&
        e->font == font && e->page == page) {
      e->stamp = ++r->stamp;
      return pin_cache(r, e) ? e : NULL;
    }
  }
  return NULL;
}

static bool publish_cache(pocket_rsx_renderer *r, RsxCache *e) {
  if (!pin_cache(r, e)) {
    tex_destroy(&e->tex);
    free(e);
    return false;
  }
  e->stamp = ++r->stamp;
  e->next = r->cache;
  r->cache = e;
  r->cache_bytes += e->tex.bytes;
  r->tex_dirty = true;
  return true;
}

static int32_t resolve_image_tex(RsxBuild *b, int32_t handle, const RsxTex **out) {
  *out = NULL;
  if (handle < 0) return POCKET_STATUS_OK;
  pocket_rsx_renderer *r = b->renderer;
  const pocket_render_resources *res = &b->resources;
  uint64_t revision = res->raster_revision;
  if (res->texture_revision && res->texture_revision(res->context, handle, &revision)) {
    return POCKET_STATUS_OK;
  }
  RsxCache *cached = find_cache(r, handle, revision, false, 0);
  if (cached) {
    *out = &cached->tex;
    return POCKET_STATUS_OK;
  }
  pocket_texture_view src = {.struct_size = sizeof src};
  if (!res->texture || res->texture(res->context, handle, &src)) {
    return POCKET_STATUS_OK;
  }
  if (src.struct_size < offsetof(pocket_texture_view, linear) + sizeof src.linear ||
      !src.width || !src.height ||
      src.width > RSX_MAX_TEX_DIM || src.height > RSX_MAX_TEX_DIM || !src.pixels) {
    return POCKET_STATUS_INVALID;
  }
  size_t pixel_bytes = src.format == POCKET_TEX_FORMAT_RGBA8 ? 4 : (src.format == POCKET_TEX_FORMAT_INDEXED8 ? 1 : 2);
  if (src.format != POCKET_TEX_FORMAT_RGBA8 && src.format != POCKET_TEX_FORMAT_INDEXED8 && src.format != POCKET_TEX_FORMAT_BGR565 && src.format != POCKET_TEX_FORMAT_RGB565 && src.format != POCKET_TEX_FORMAT_ABGR4444) {
    return POCKET_STATUS_UNSUPPORTED;
  }
  if (src.byte_length < (size_t)src.width * src.height * pixel_bytes ||
      (src.format == POCKET_TEX_FORMAT_INDEXED8 && (!src.palette || src.palette_byte_length < 1024))) {
    return POCKET_STATUS_INVALID;
  }
  size_t bytes = (size_t)align_up(src.width * 4u, 64u) * src.height;
  if (!reserve_cache(r, bytes)) return POCKET_STATUS_FAILED;

  RsxCache *e = (RsxCache *)calloc(1, sizeof *e);
  if (!e) return POCKET_STATUS_FAILED;
  if (!tex_upload_rgba(&e->tex, &src, src.linear != 0)) {
    free(e);
    return POCKET_STATUS_FAILED;
  }
  e->handle = handle;
  e->revision = revision;
  if (!publish_cache(r, e)) return POCKET_STATUS_FAILED;
  *out = &e->tex;
  return POCKET_STATUS_OK;
}

static int32_t resolve_font_tex(RsxBuild *b, uint8_t slot, uint32_t gid,
                                const pocket_font_view *font, const RsxTex **out, float *uv) {
  pocket_glyph_page page = {.struct_size = sizeof page};
  int32_t status = pocket_glyph_page_a8(font, gid, RSX_GLYPH_PAGE_DIM, NULL, 0, &page);
  if (status) return status;
  memcpy(uv, page.uv, sizeof page.uv);

  pocket_rsx_renderer *r = b->renderer;
  uint64_t revision = b->resources.raster_revision;
  if (b->resources.font_revision &&
      b->resources.font_revision(b->resources.context, slot, &revision)) {
    return POCKET_STATUS_INVALID;
  }
  RsxCache *cached = find_cache(r, slot, revision, true, page.page);
  if (cached) {
    *out = &cached->tex;
    return POCKET_STATUS_OK;
  }
  size_t cov_bytes = (size_t)page.width * page.height;
  size_t vram_bytes = (size_t)align_up(page.width, 64u) * page.height;
  if (!reserve_cache(r, vram_bytes)) return POCKET_STATUS_FAILED;

  uint8_t *coverage = (uint8_t *)malloc(cov_bytes);
  if (!coverage) return POCKET_STATUS_FAILED;
  status = pocket_glyph_page_a8(font, gid, RSX_GLYPH_PAGE_DIM, coverage, cov_bytes, &page);
  RsxCache *e = (RsxCache *)calloc(1, sizeof *e);
  if (status || !e || !tex_upload_a8(&e->tex, coverage, page.width, page.height, true)) {
    free(coverage);
    free(e);
    return status ? status : POCKET_STATUS_FAILED;
  }
  free(coverage);
  e->font = true;
  e->handle = slot;
  e->page = page.page;
  e->revision = revision;
  if (!publish_cache(r, e)) return POCKET_STATUS_FAILED;
  *out = &e->tex;
  return POCKET_STATUS_OK;
}

static void emit_vertex(pocket_rsx_renderer *r, float x, float y, float u, float v, uint32_t rgba) {
  RsxVertex *p = &r->vertices[r->vertex_count++];
  p->x = x;
  p->y = y;
  p->u = u;
  p->v = v;
  unpack_color(rgba, &p->r);
}

static void emit_quad(pocket_rsx_renderer *r, float x, float y, float w, float h,
                      const float *uv, const uint32_t *c) {
  emit_vertex(r, x,     y,     uv[0], uv[1], c[0]);
  emit_vertex(r, x + w, y,     uv[2], uv[1], c[1]);
  emit_vertex(r, x + w, y + h, uv[2], uv[3], c[2]);
  emit_vertex(r, x,     y,     uv[0], uv[1], c[0]);
  emit_vertex(r, x + w, y + h, uv[2], uv[3], c[2]);
  emit_vertex(r, x,     y + h, uv[0], uv[3], c[3]);
}

static bool push_command(pocket_rsx_renderer *r, const RsxTex *tex, RsxClip clip, uint32_t count) {
  if (count > RSX_MAX_VERTICES - r->vertex_count) return false;
  if (r->command_count > 0) {
    RsxCommand *last = &r->commands[r->command_count - 1];
    if (last->tex == tex && memcmp(&last->clip, &clip, sizeof clip) == 0) {
      last->count += count;
      return true;
    }
  }
  if (r->command_count >= RSX_MAX_COMMANDS) return false;
  r->commands[r->command_count++] = (RsxCommand){
    .tex = tex,
    .first = r->vertex_count,
    .count = count,
    .clip = clip,
  };
  return true;
}

static int32_t visit_op(void *context, const pocket_draw_op *raw) {
  RsxBuild *b = (RsxBuild *)context;
  pocket_rsx_renderer *r = b->renderer;
  pocket_draw_op op;
  if (!READ_RECORD(op, raw, pocket_draw_op, word_count) || !op.words || !op.word_count) {
    return POCKET_STATUS_INVALID;
  }
  const uint32_t *w = op.words;
  uint32_t scale = HAS(raw, pocket_draw_op, scale) ? op.scale : 1;
  if (!scale) return POCKET_STATUS_INVALID;

  RsxClip clip = {0, 0, (int32_t)b->width, (int32_t)b->height};
  if (HAS(raw, pocket_draw_op, clip) && op.clip) {
    if (!HAS(op.clip, pocket_logical_clip, y1)) return POCKET_STATUS_INVALID;
    clip = (RsxClip){op.clip->x0, op.clip->y0, op.clip->x1, op.clip->y1};
  }
  if (clip.x0 < 0) clip.x0 = 0;
  if (clip.y0 < 0) clip.y0 = 0;
  if (clip.x1 > (int32_t)b->width) clip.x1 = (int32_t)b->width;
  if (clip.y1 > (int32_t)b->height) clip.y1 = (int32_t)b->height;
  if (clip.x1 <= clip.x0 || clip.y1 <= clip.y0) return POCKET_STATUS_OK;

  const RsxTex *tex = &r->white;
  uint32_t colors[4];
  float uv[4] = {0.0f, 0.0f, 1.0f, 1.0f};

  if (w[0] == POCKET_DRAW_OP_SCISSOR || w[0] == POCKET_DRAW_OP_SCISSOR_POP) {
    return POCKET_STATUS_OK;
  }

  if (w[0] == POCKET_DRAW_OP_GLYPH_RUN) {
    uint8_t slot = (uint8_t)w[1];
    uint32_t count = w[1] >> 16;
    pocket_font_view font = {.struct_size = sizeof font};
    if (!b->resources.font_atlas || b->resources.font_atlas(b->resources.context, slot, &font)) {
      return POCKET_STATUS_OK;
    }
    if (font.struct_size < offsetof(pocket_font_view, glyph_count) + sizeof font.glyph_count) {
      return POCKET_STATUS_INVALID;
    }
    for (unsigned i = 0; i < 4; i++) colors[i] = w[2];
    for (uint32_t i = 0; i < count; i++) {
      uint32_t gid = w[4 + 2 * i] & 65535u;
      if (gid >= font.glyph_count) continue;
      int32_t status = resolve_font_tex(b, slot, gid, &font, &tex, uv);
      if (status) return status;
      if (!push_command(r, tex, clip, 6)) return POCKET_STATUS_FAILED;
      emit_quad(r, word_x(w[3 + 2 * i]) * scale, word_y(w[3 + 2 * i]) * scale,
                (float)font.cell_width * scale, (float)font.cell_height * scale, uv, colors);
    }
    return POCKET_STATUS_OK;
  }

  if (w[0] == POCKET_DRAW_OP_TEX_QUAD || w[0] == POCKET_DRAW_OP_TEX_TRI) {
    int32_t status = resolve_image_tex(b, (int32_t)w[1], &tex);
    if (status || !tex) return status;
    if (w[0] == POCKET_DRAW_OP_TEX_TRI) {
      if (!push_command(r, tex, clip, 3)) return POCKET_STATUS_FAILED;
      for (unsigned i = 0; i < 3; i++) {
        emit_vertex(r, word_x(w[2 + i * 3]) * scale, word_y(w[2 + i * 3]) * scale,
                    word_float(w[3 + i * 3]), word_float(w[4 + i * 3]), w[11]);
      }
      return POCKET_STATUS_OK;
    }
    for (unsigned i = 0; i < 4; i++) {
      uv[i] = word_float(w[4 + i]);
      colors[i] = w[8];
    }
    if (!push_command(r, tex, clip, 6)) return POCKET_STATUS_FAILED;
    emit_quad(r, word_x(w[2]) * scale, word_y(w[2]) * scale,
              word_w(w[3]) * scale, word_h(w[3]) * scale, uv, colors);
    return POCKET_STATUS_OK;
  }

  if (w[0] == POCKET_DRAW_OP_TRI) {
    if (!push_command(r, tex, clip, 3)) return POCKET_STATUS_FAILED;
    for (unsigned i = 0; i < 3; i++) {
      emit_vertex(r, word_x(w[1 + i]) * scale, word_y(w[1 + i]) * scale, 0.0f, 0.0f, w[4 + i]);
    }
    return POCKET_STATUS_OK;
  }

  if (w[0] != POCKET_DRAW_OP_RECT && w[0] != POCKET_DRAW_OP_GRAD_RECT) {
    return POCKET_STATUS_UNSUPPORTED;
  }

  for (unsigned i = 0; i < 4; i++) colors[i] = w[3];
  if (w[0] == POCKET_DRAW_OP_GRAD_RECT) {
    switch (w[5]) {
    case 0: colors[0] = colors[1] = w[4]; break;
    case 2: colors[0] = colors[3] = w[4]; break;
    case 3: colors[1] = colors[2] = w[4]; break;
    default: colors[2] = colors[3] = w[4]; break;
    }
  }
  if (!push_command(r, tex, clip, 6)) return POCKET_STATUS_FAILED;
  emit_quad(r, word_x(w[1]) * scale, word_y(w[1]) * scale,
            word_w(w[2]) * scale, word_h(w[2]) * scale, uv, colors);
  return POCKET_STATUS_OK;
}

static void submit_rsx_frame(pocket_rsx_renderer *r, uint32_t logical_w, uint32_t logical_h) {
  gcmContextData *ctx = r->ctx;
  u32 tv_w = r->tv_width;
  u32 tv_h = r->tv_height;

  /* Aspect-preserving full-screen fit on 1080p/720p/SDTV. */
  u32 vp_w = tv_w;
  u32 vp_h = tv_h;
  if ((uint64_t)tv_w * logical_h > (uint64_t)tv_h * logical_w) {
    vp_w = (u32)((uint64_t)tv_h * logical_w / logical_h);
  } else if ((uint64_t)tv_w * logical_h < (uint64_t)tv_h * logical_w) {
    vp_h = (u32)((uint64_t)tv_w * logical_h / logical_w);
  }
  u32 vp_x = (tv_w - vp_w) / 2u;
  u32 vp_y = (tv_h - vp_h) / 2u;

  gcmSurface sf;
  memset(&sf, 0, sizeof sf);
  sf.type = GCM_SURFACE_TYPE_LINEAR;
  sf.antiAlias = GCM_SURFACE_CENTER_1;
  sf.colorFormat = GCM_SURFACE_A8R8G8B8;
  sf.colorTarget = GCM_SURFACE_TARGET_0;
  sf.colorLocation[0] = GCM_LOCATION_RSX;
  sf.colorOffset[0] = r->fb_offset[r->current];
  sf.colorPitch[0] = r->tv_pitch;
  sf.colorLocation[1] = GCM_LOCATION_RSX;
  sf.colorLocation[2] = GCM_LOCATION_RSX;
  sf.colorLocation[3] = GCM_LOCATION_RSX;
  sf.colorPitch[1] = 64;
  sf.colorPitch[2] = 64;
  sf.colorPitch[3] = 64;
  sf.depthFormat = GCM_SURFACE_ZETA_Z24S8;
  sf.depthLocation = GCM_LOCATION_RSX;
  sf.depthOffset = r->depth_offset;
  sf.depthPitch = r->depth_pitch;
  sf.width = (u16)tv_w;
  sf.height = (u16)tv_h;
  sf.x = 0;
  sf.y = 0;
  rsxSetSurface(ctx, &sf);
  rsxSetViewportClip(ctx, 0, (u16)tv_w, (u16)tv_h);
  rsxSetUserClipPlaneControl(ctx, 0, 0, 0, 0, 0, 0);

  /* Optional RSX 3D pass: paints directly into the bound color + Z24S8 surface. */
  bool drew_3d = false;
  if (r->scene_fn) {
    pocket_rsx_surface_info sinfo = {
      .color_offset = r->fb_offset[r->current],
      .color_pitch = r->tv_pitch,
      .depth_offset = r->depth_offset,
      .depth_pitch = r->depth_pitch,
      .width = tv_w,
      .height = tv_h,
    };
    drew_3d = r->scene_fn(r->scene_ctx, ctx, &sinfo);
  }

  /* Clear entire backbuffer cleanly before drawing 2D-only UI frames. */
  rsxSetScissor(ctx, 0, 0, (u16)tv_w, (u16)tv_h);
  rsxSetColorMask(ctx, GCM_COLOR_MASK_A | GCM_COLOR_MASK_R | GCM_COLOR_MASK_G | GCM_COLOR_MASK_B);
  if (!drew_3d) {
    rsxSetClearColor(ctx, 0xFF000000u);
    rsxClearSurface(ctx, GCM_CLEAR_R | GCM_CLEAR_G | GCM_CLEAR_B | GCM_CLEAR_A);
  }

  if (r->command_count == 0) {
    rsxFlushBuffer(ctx);
    return;
  }

  /* Restore clean 2D RSX pipeline state after any 3D pass. */
  rsxSetFrontPolygonMode(ctx, GCM_POLYGON_MODE_FILL);
  rsxSetBackPolygonMode(ctx, GCM_POLYGON_MODE_FILL);
  rsxSetPointSpriteControl(ctx, GCM_FALSE, 0, 0);
  rsxSetDepthTestEnable(ctx, GCM_FALSE);
  rsxSetDepthWriteEnable(ctx, GCM_FALSE);
  rsxSetCullFaceEnable(ctx, GCM_FALSE);
  rsxSetAlphaTestEnable(ctx, GCM_FALSE);
  rsxSetStencilTestEnable(ctx, GCM_FALSE);
  rsxSetShadeModel(ctx, GCM_SHADE_MODEL_SMOOTH);
  rsxSetBlendEnable(ctx, GCM_TRUE);
  rsxSetBlendFunc(ctx, GCM_SRC_ALPHA, GCM_ONE_MINUS_SRC_ALPHA,
                  GCM_SRC_ALPHA, GCM_ONE_MINUS_SRC_ALPHA);
  rsxSetBlendEquation(ctx, GCM_FUNC_ADD, GCM_FUNC_ADD);

  /* Upper-left origin viewport matching logical coords [0..logical_w, 0..logical_h]. */
  f32 scale[4] = {(f32)vp_w * 0.5f, (f32)vp_h * 0.5f, 0.5f, 0.0f};
  f32 offset[4] = {(f32)vp_x + (f32)vp_w * 0.5f, (f32)vp_y + (f32)vp_h * 0.5f, 0.5f, 0.0f};
  rsxSetViewport(ctx, (u16)vp_x, (u16)vp_y, (u16)vp_w, (u16)vp_h, 0.0f, 1.0f, scale, offset);

  rsx_mem_barrier();
  rsxInvalidateVertexCache(ctx);
  if (r->tex_dirty) {
    rsxInvalidateTextureCache(ctx, GCM_INVALIDATE_TEXTURE);
    r->tex_dirty = false;
  }

  f32 vp_consts[8] = {
    2.0f / (f32)logical_w, 2.0f / (f32)logical_h, 1.0f, 1.0f,
    -1.0f, -1.0f, 0.0f, 0.0f,
  };
  rsxLoadVertexProgram(ctx, r->vp, r->vp_ucode);
  rsxLoadVertexProgramParameterBlock(ctx, 0, 2, vp_consts);
  rsxLoadFragmentProgramLocation(ctx, r->fp, r->fp_offset, GCM_LOCATION_RSX);

  rsxBindVertexArrayAttrib(ctx, GCM_VERTEX_ATTRIB_POS, 0,
                           r->vb_offset + (u32)offsetof(RsxVertex, x),
                           sizeof(RsxVertex), 2, GCM_VERTEX_DATA_TYPE_F32, GCM_LOCATION_RSX);
  rsxBindVertexArrayAttrib(ctx, GCM_VERTEX_ATTRIB_COLOR0, 0,
                           r->vb_offset + (u32)offsetof(RsxVertex, r),
                           sizeof(RsxVertex), 4, GCM_VERTEX_DATA_TYPE_F32, GCM_LOCATION_RSX);
  rsxBindVertexArrayAttrib(ctx, GCM_VERTEX_ATTRIB_TEX0, 0,
                           r->vb_offset + (u32)offsetof(RsxVertex, u),
                           sizeof(RsxVertex), 2, GCM_VERTEX_DATA_TYPE_F32, GCM_LOCATION_RSX);

  const RsxTex *bound = NULL;
  for (uint32_t i = 0; i < r->command_count; i++) {
    const RsxCommand *cmd = &r->commands[i];
    u32 sx0 = vp_x + (u32)((uint64_t)cmd->clip.x0 * vp_w / logical_w);
    u32 sy0 = vp_y + (u32)((uint64_t)cmd->clip.y0 * vp_h / logical_h);
    u32 sx1 = vp_x + (u32)(((uint64_t)cmd->clip.x1 * vp_w + logical_w - 1u) / logical_w);
    u32 sy1 = vp_y + (u32)(((uint64_t)cmd->clip.y1 * vp_h + logical_h - 1u) / logical_h);
    if (sx1 > tv_w) sx1 = tv_w;
    if (sy1 > tv_h) sy1 = tv_h;
    if (sx1 <= sx0 || sy1 <= sy0) continue;
    rsxSetScissor(ctx, (u16)sx0, (u16)sy0, (u16)(sx1 - sx0), (u16)(sy1 - sy0));

    if (cmd->tex != bound) {
      bound = cmd->tex;
      u8 filt = bound->linear ? GCM_TEXTURE_LINEAR : GCM_TEXTURE_NEAREST;
      rsxLoadTexture(ctx, 0, &bound->gcm);
      rsxTextureControl(ctx, 0, GCM_TRUE, 0, 0, GCM_TEXTURE_MAX_ANISO_1);
      rsxTextureFilter(ctx, 0, 0, filt, filt, GCM_TEXTURE_CONVOLUTION_QUINCUNX);
      rsxTextureWrapMode(ctx, 0,
                         GCM_TEXTURE_CLAMP_TO_EDGE,
                         GCM_TEXTURE_CLAMP_TO_EDGE,
                         GCM_TEXTURE_CLAMP_TO_EDGE,
                         GCM_TEXTURE_UNSIGNED_REMAP_NORMAL,
                         GCM_TEXTURE_ZFUNC_NEVER, 0);
    }
    rsxDrawVertexArray(ctx, GCM_TYPE_TRIANGLES, cmd->first, cmd->count);
  }

  rsxSetScissor(ctx, 0, 0, (u16)tv_w, (u16)tv_h);
  rsxFlushBuffer(ctx);
}

static int32_t renderer_descriptor(void *context, pocket_renderer_descriptor *out) {
  if (!context) return POCKET_STATUS_INVALID;
  static const uint32_t formats[] = {POCKET_PIXEL_FORMAT_ARGB8888};
  pocket_renderer_descriptor value = {
    .struct_size = sizeof value,
    .pixel_formats = formats,
    .pixel_format_count = 1,
    .target_kind = POCKET_TARGET_DEVICE_OWNED,
    .synchronization = POCKET_SYNC_IMMEDIATE,
    .draw_list_version = POCKET_DRAW_LIST_VERSION,
    .zero_copy = 0,
  };
  return WRITE_RECORD(out, value, pocket_renderer_descriptor, zero_copy)
           ? POCKET_STATUS_OK
           : POCKET_STATUS_INVALID;
}

static int32_t rsx_render(void *context, const pocket_frame_input *raw, uint64_t *out) {
  pocket_rsx_renderer *r = (pocket_rsx_renderer *)context;
  pocket_frame_input frame;
  pocket_target target;
  pocket_render_resources resources;
  pocket_rect region;
  if (!r || !out ||
      !READ_RECORD(frame, raw, pocket_frame_input, target) ||
      !READ_RECORD(target, frame.target, pocket_target, device_handle) ||
      !READ_RECORD(resources, frame.resources, pocket_render_resources, font_atlas) ||
      !READ_RECORD(region, target.region, pocket_rect, height) ||
      target.kind != POCKET_TARGET_DEVICE_OWNED ||
      target.pixel_format != POCKET_PIXEL_FORMAT_ARGB8888 ||
      !isfinite(resources.viewport_width) || !isfinite(resources.viewport_height) ||
      resources.viewport_width < 1.0f || resources.viewport_height < 1.0f ||
      resources.viewport_width > 65535.0f || resources.viewport_height > 65535.0f) {
    return POCKET_STATUS_INVALID;
  }
  if (!HAS(frame.resources, pocket_render_resources, texture_revision)) resources.texture_revision = NULL;
  if (!HAS(frame.resources, pocket_render_resources, font_revision)) resources.font_revision = NULL;
  if (!HAS(frame.resources, pocket_render_resources, font_texture_width)) resources.font_texture_width = NULL;

  pocket_rsx_display *d = r->display;
  if (!d || d->id != target.device_handle || !d->acquired ||
      region.x || region.y || region.width != d->reported_width || region.height != d->reported_height ||
      r->pending_submission != 0) {
    return POCKET_STATUS_INVALID;
  }

  r->vertex_count = 0;
  r->command_count = 0;
  unpin_all(r);

  RsxBuild b = {
    .renderer = r,
    .resources = resources,
    .width = (uint32_t)resources.viewport_width,
    .height = (uint32_t)resources.viewport_height,
  };
  int32_t status = pocket_draw_list_visit(frame.list, frame.resources, 1, visit_op, &b);
  if (status) {
    unpin_all(r);
    return status;
  }

  submit_rsx_frame(r, b.width, b.height);
  r->last_vertices = r->vertex_count;
  r->last_commands = r->command_count;
  r->pending_submission = ++r->next_submission;
  r->pending_terminal = false;
  *out = r->pending_submission;
  return POCKET_STATUS_OK;
}

static void rsx_sync(pocket_rsx_renderer *r) {
  if (!r || !r->ctx) return;
  r->finish_ref++;
  if (r->finish_ref == 0) r->finish_ref = 1;
  rsxFinish(r->ctx, r->finish_ref);

  /* RSX is now idle (get == put). Rewind cleanly back to ctx->begin after
   * every non-trivial frame so large 3D / instanced frames always start with
   * the full 2 MiB FIFO headroom and never hit PSL1GHT's end-of-buffer callback. */
  if (r->ctx->current > r->ctx->begin &&
      (size_t)(r->ctx->current - r->ctx->begin) > 2048u) {
    u32 begin_off = 0;
    if (gcmAddressToOffset(r->ctx->begin, &begin_off) == 0) {
      rsxSetJumpCommand(r->ctx, begin_off);
      r->ctx->current = r->ctx->begin;
      rsxFlushBuffer(r->ctx);
      gcmControlRegister *ctrl = gcmGetControlRegister();
      for (unsigned i = 0; i < 10000 && ctrl->get != begin_off; i++) {
        usleep(10);
      }
    }
  }
}

static int32_t rsx_render_wait(void *context, uint64_t submission) {
  pocket_rsx_renderer *r = (pocket_rsx_renderer *)context;
  if (!r || !submission || submission != r->pending_submission) {
    return POCKET_STATUS_INVALID;
  }
  if (!r->pending_terminal) {
    rsx_sync(r);
    r->pending_terminal = true;
  }
  return POCKET_STATUS_OK;
}

static void rsx_render_retire(void *context, uint64_t submission) {
  pocket_rsx_renderer *r = (pocket_rsx_renderer *)context;
  if (!r || !submission || submission != r->pending_submission) return;
  if (!r->pending_terminal) {
    rsx_sync(r);
    r->pending_terminal = true;
  }
  unpin_all(r);
  r->pending_submission = 0;
}

static int32_t display_descriptor(void *context, pocket_display_descriptor *out) {
  pocket_rsx_display *d = (pocket_rsx_display *)context;
  if (!d) return POCKET_STATUS_INVALID;
  pocket_display_descriptor value = {
    .struct_size = sizeof value,
    .role = d->role,
    .width = d->reported_width,
    .height = d->reported_height,
    .pixel_format = POCKET_PIXEL_FORMAT_ARGB8888,
    .stride_bytes = (size_t)d->reported_width * 4u,
    .target_kind = POCKET_TARGET_DEVICE_OWNED,
    .flags = POCKET_DISPLAY_DOUBLE_BUFFERED | POCKET_DISPLAY_DEVICE_SCALING,
    .refresh_width = d->reported_width,
    .refresh_height = d->reported_height,
    .window_x_alignment = 1,
    .window_y_alignment = 1,
    .vsync_source = POCKET_VSYNC_DEVICE,
  };
  return WRITE_RECORD(out, value, pocket_display_descriptor, vsync_source)
           ? POCKET_STATUS_OK
           : POCKET_STATUS_INVALID;
}

static int32_t display_acquire(void *context, const pocket_rect *raw, pocket_target *out) {
  pocket_rsx_display *d = (pocket_rsx_display *)context;
  pocket_rect region;
  if (!d || d->flushed || d->renderer->pending_submission != 0 ||
      !READ_RECORD(region, raw, pocket_rect, height) ||
      region.x || region.y ||
      region.width != d->reported_width || region.height != d->reported_height ||
      !HAS(out, pocket_target, device_handle)) {
    return POCKET_STATUS_INVALID;
  }
  d->region = region;
  d->acquired = true;
  pocket_target value = {
    .struct_size = sizeof value,
    .kind = POCKET_TARGET_DEVICE_OWNED,
    .region = &d->region,
    .pixel_format = POCKET_PIXEL_FORMAT_ARGB8888,
    .surface = NULL,
    .device_handle = d->id,
  };
  WRITE_RECORD(out, value, pocket_target, device_handle);
  return POCKET_STATUS_OK;
}

static int32_t display_flush(void *context, const pocket_rect *regions,
                             size_t count, uint64_t *token) {
  pocket_rsx_display *d = (pocket_rsx_display *)context;
  if (!d || !d->acquired || d->flushed || !token || !regions || count != 1) {
    return POCKET_STATUS_INVALID;
  }
  if (!HAS(regions, pocket_rect, height) ||
      regions->x || regions->y ||
      regions->width != d->reported_width || regions->height != d->reported_height) {
    return POCKET_STATUS_INVALID;
  }
  pocket_rsx_renderer *r = d->renderer;
  if (r->pending_submission && !r->pending_terminal) {
    rsx_sync(r);
    r->pending_terminal = true;
  }
  if (r->frame_count > 0) {
    wait_flip();
  }
  queue_flip(r->ctx, (u8)r->current);
  r->last_presented = r->current;
  r->has_presented = true;
  r->current ^= 1;
  r->frame_count++;

  d->acquired = false;
  d->flushed = true;
  *token = ++d->token;
  return POCKET_STATUS_OK;
}

static int32_t display_wait(void *context, uint64_t token) {
  pocket_rsx_display *d = (pocket_rsx_display *)context;
  if (!d || !d->flushed || token != d->token) return POCKET_STATUS_INVALID;
  d->flushed = false;
  return POCKET_STATUS_OK;
}

static uint32_t display_vsync(void *context) {
  (void)context;
  return POCKET_VSYNC_DEVICE;
}

static const pocket_renderer_v1 renderer_api = {
  sizeof renderer_api,
  renderer_descriptor,
  rsx_render,
  rsx_render_wait,
  rsx_render_retire,
  NULL,
};

static const pocket_display_output_v1 display_api = {
  sizeof display_api,
  display_descriptor,
  display_acquire,
  display_flush,
  display_wait,
  display_vsync,
  NULL,
  NULL,
  NULL,
};

const pocket_renderer_v1 *pocket_rsx_renderer_vtable(void) { return &renderer_api; }
const pocket_display_output_v1 *pocket_rsx_display_vtable(void) { return &display_api; }

pocket_rsx_renderer *pocket_rsx_renderer_create(const pocket_rsx_config *config) {
  if (!config || !config->vp_data || !config->vp_size ||
      !config->fp_data || !config->fp_size) {
    return NULL;
  }
  pocket_rsx_renderer *r = (pocket_rsx_renderer *)calloc(1, sizeof *r);
  if (!r) return NULL;
  r->texture_budget = config->texture_budget ? config->texture_budget : RSX_DEFAULT_BUDGET;

  r->host_addr = memalign(1024 * 1024, PS3_HOST_SIZE);
  if (!r->host_addr || rsxInit(&r->ctx, PS3_CB_SIZE, PS3_HOST_SIZE, r->host_addr) != 0 || !r->ctx) {
    pocket_rsx_renderer_destroy(r);
    return NULL;
  }

  videoState state;
  memset(&state, 0, sizeof state);
  videoGetState(0, 0, &state);
  videoResolution res;
  memset(&res, 0, sizeof res);
  videoGetResolution(state.displayMode.resolution, &res);

  r->tv_width = res.width;
  r->tv_height = res.height;
  r->tv_pitch = align_up(res.width * 4u, 64u);

  videoConfiguration vconfig;
  memset(&vconfig, 0, sizeof vconfig);
  vconfig.resolution = state.displayMode.resolution;
  vconfig.format = VIDEO_BUFFER_FORMAT_XRGB;
  vconfig.pitch = r->tv_pitch;
  videoConfigure(0, &vconfig, NULL, 0);
  gcmSetFlipMode(GCM_FLIP_VSYNC);

  size_t fb_size = (size_t)r->tv_pitch * r->tv_height;
  for (int i = 0; i < 2; i++) {
    r->fb_ptr[i] = (u32 *)rsxMemalign(64, fb_size);
    if (!r->fb_ptr[i]) {
      pocket_rsx_renderer_destroy(r);
      return NULL;
    }
    memset(r->fb_ptr[i], 0, fb_size);
    rsxAddressToOffset(r->fb_ptr[i], &r->fb_offset[i]);
    gcmSetDisplayBuffer(i, r->fb_offset[i], r->tv_pitch, r->tv_width, r->tv_height);
  }
  gcmResetFlipStatus();

  r->depth_pitch = align_up(r->tv_width * 4u, 64u);
  r->depth_ptr = rsxMemalign(64, (size_t)r->depth_pitch * r->tv_height);
  if (!r->depth_ptr) {
    pocket_rsx_renderer_destroy(r);
    return NULL;
  }
  rsxAddressToOffset(r->depth_ptr, &r->depth_offset);

  r->vp_copy = malloc(config->vp_size);
  r->fp_copy = malloc(config->fp_size);
  if (!r->vp_copy || !r->fp_copy) {
    pocket_rsx_renderer_destroy(r);
    return NULL;
  }
  memcpy(r->vp_copy, config->vp_data, config->vp_size);
  memcpy(r->fp_copy, config->fp_data, config->fp_size);
  r->vp = (const rsxVertexProgram *)r->vp_copy;
  rsxVertexProgramGetUCode(r->vp, &r->vp_ucode, &r->vp_ucode_size);
  r->fp = (const rsxFragmentProgram *)r->fp_copy;
  void *fp_src = NULL;
  u32 fp_size = 0;
  rsxFragmentProgramGetUCode(r->fp, &fp_src, &fp_size);
  if (!r->vp_ucode || !fp_src || !fp_size) {
    pocket_rsx_renderer_destroy(r);
    return NULL;
  }
  r->fp_ucode = rsxMemalign(64, fp_size);
  if (!r->fp_ucode) {
    pocket_rsx_renderer_destroy(r);
    return NULL;
  }
  memcpy(r->fp_ucode, fp_src, fp_size);
  rsx_mem_barrier();
  rsxAddressToOffset(r->fp_ucode, &r->fp_offset);

  r->vertices = (RsxVertex *)rsxMemalign(64, RSX_MAX_VERTICES * sizeof(RsxVertex));
  r->commands = (RsxCommand *)calloc(RSX_MAX_COMMANDS, sizeof(RsxCommand));
  r->refs = (RsxCache **)calloc(RSX_MAX_COMMANDS, sizeof(RsxCache *));
  if (!r->vertices || !r->commands || !r->refs) {
    pocket_rsx_renderer_destroy(r);
    return NULL;
  }
  rsxAddressToOffset(r->vertices, &r->vb_offset);

  uint8_t white_cov[64];
  memset(white_cov, 0xFF, sizeof white_cov);
  if (!tex_upload_a8(&r->white, white_cov, 8, 8, false)) {
    pocket_rsx_renderer_destroy(r);
    return NULL;
  }
  r->tex_dirty = true;
  return r;
}

pocket_rsx_display *pocket_rsx_display_create(pocket_rsx_renderer *r, uint32_t role,
                                              uint32_t reported_width, uint32_t reported_height) {
  if (!r || r->display || role != POCKET_DISPLAY_ROLE_PRIMARY ||
      !reported_width || !reported_height) {
    return NULL;
  }
  pocket_rsx_display *d = (pocket_rsx_display *)calloc(1, sizeof *d);
  if (!d) return NULL;
  d->renderer = r;
  d->role = role;
  d->reported_width = reported_width;
  d->reported_height = reported_height;
  d->id = g_next_display_id++;
  r->display = d;
  return d;
}

void pocket_rsx_display_destroy(pocket_rsx_display *d) {
  if (!d) return;
  if (d->renderer && d->renderer->display == d) {
    pocket_rsx_renderer_reset(d->renderer);
    d->renderer->display = NULL;
  }
  free(d);
}

void pocket_rsx_display_fill(pocket_rsx_display *d, uint32_t xrgb) {
  if (!d || !d->renderer || !d->renderer->ctx) return;
  pocket_rsx_renderer *r = d->renderer;
  rsx_sync(r);
  if (r->frame_count > 0) wait_flip();
  u32 *fb = r->fb_ptr[r->current];
  u32 pixels_per_row = r->tv_pitch / 4u;
  u32 color = 0xFF000000u | (xrgb & 0x00FFFFFFu);
  for (u32 y = 0; y < r->tv_height; y++) {
    u32 *row = fb + (size_t)y * pixels_per_row;
    for (u32 x = 0; x < r->tv_width; x++) row[x] = color;
  }
  rsx_mem_barrier();
  queue_flip(r->ctx, (u8)r->current);
  r->last_presented = r->current;
  r->has_presented = true;
  r->current ^= 1;
  r->frame_count++;
}

void pocket_rsx_renderer_reset(pocket_rsx_renderer *r) {
  if (!r) return;
  if (r->ctx) rsx_sync(r);
  unpin_all(r);
  r->pending_submission = 0;
  r->pending_terminal = true;
  while (r->cache) cache_delete(r, &r->cache);
  r->vertex_count = 0;
  r->command_count = 0;
  r->last_vertices = 0;
  r->last_commands = 0;
  if (r->display) {
    r->display->acquired = false;
    r->display->flushed = false;
  }
}

void pocket_rsx_renderer_destroy(pocket_rsx_renderer *r) {
  if (!r) return;
  pocket_rsx_renderer_reset(r);
  if (r->display) {
    free(r->display);
    r->display = NULL;
  }
  tex_destroy(&r->white);
  if (r->vertices) rsxFree(r->vertices);
  if (r->fp_ucode) rsxFree(r->fp_ucode);
  if (r->depth_ptr) rsxFree(r->depth_ptr);
  for (int i = 0; i < 2; i++) {
    if (r->fb_ptr[i]) rsxFree(r->fb_ptr[i]);
  }
  free(r->vp_copy);
  free(r->fp_copy);
  free(r->commands);
  free(r->refs);
  free(r->host_addr);
  free(r);
}

uint32_t pocket_rsx_renderer_tv_width(const pocket_rsx_renderer *r) {
  return r ? r->tv_width : 0;
}
uint32_t pocket_rsx_renderer_tv_height(const pocket_rsx_renderer *r) {
  return r ? r->tv_height : 0;
}

bool pocket_rsx_display_front_buffer(const pocket_rsx_display *d,
                                     const uint8_t **pixels,
                                     uint32_t *width,
                                     uint32_t *height,
                                     uint32_t *stride) {
  if (!d || !d->renderer || !d->renderer->has_presented) return false;
  const pocket_rsx_renderer *r = d->renderer;
  if (pixels) *pixels = (const uint8_t *)r->fb_ptr[r->last_presented];
  if (width) *width = r->tv_width;
  if (height) *height = r->tv_height;
  if (stride) *stride = r->tv_pitch;
  return true;
}

void pocket_rsx_renderer_set_scene_callback(pocket_rsx_renderer *r,
                                            pocket_rsx_scene_fn fn,
                                            void *ctx) {
  if (!r) return;
  r->scene_fn = fn;
  r->scene_ctx = ctx;
}

gcmContextData *pocket_rsx_renderer_gcm_context(pocket_rsx_renderer *r) {
  return r ? r->ctx : NULL;
}

uint32_t pocket_rsx_renderer_vertices(const pocket_rsx_renderer *r) {
  return r ? r->last_vertices : 0;
}
uint32_t pocket_rsx_renderer_commands(const pocket_rsx_renderer *r) {
  return r ? r->last_commands : 0;
}
