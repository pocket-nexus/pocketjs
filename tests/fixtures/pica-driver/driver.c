#include "../../../gfx/3ds/pocket-3ds-pica/src/driver.c"
#include <stdio.h>

void *pocket_host_alloc(size_t n, size_t a) {
  (void)a;
  return malloc(n);
}
void *pocket_host_realloc(void *p, size_t old, size_t a, size_t n) {
  (void)old;
  (void)a;
  return realloc(p, n);
}
void pocket_host_free(void *p, size_t n, size_t a) {
  (void)n;
  (void)a;
  free(p);
}
void pocket_host_panic(const char *s, size_t n) {
  fwrite(s, 1, n, stderr);
  abort();
}
void pocket_host_log(int32_t l, const char *s, size_t n) {
  (void)l;
  (void)s;
  (void)n;
}
void pocket_host_boot_stage(int32_t s) { (void)s; }
static uint8_t image[4] = {1, 2, 3, 255};
static uint8_t font_pixels[8] = {10, 20, 30, 40, 50, 60, 70, 80};
static uint64_t revision = 1;
/* A face of the system font: 30x20 cells, 16 columns and 23 rows to a page. */
enum { FACE_W = 30, FACE_H = 20, FACE_CELL = FACE_W * FACE_H };
static uint8_t face_pixels[400 * FACE_CELL];
static uint32_t face_count, face_starts;
static int32_t texture(const void *context, int32_t handle,
                       pocket_texture_view *out) {
  (void)context;
  if (handle != 42)
    return POCKET_STATUS_INVALID;
  *out = (pocket_texture_view){
      sizeof *out, image, sizeof image, 1, 1, POCKET_TEX_FORMAT_RGBA8,
      NULL,        0,     revision,     0};
  return 0;
}
static int32_t texture_revision(const void *context, int32_t handle,
                                uint64_t *out) {
  (void)context;
  if (handle != 42)
    return POCKET_STATUS_INVALID;
  *out = revision;
  return 0;
}
static int32_t font(const void *context, uint8_t slot, pocket_font_view *out) {
  (void)context;
  if (slot == POCKET_SYSTEM_FONT_SLOT) {
    *out = (pocket_font_view){sizeof *out, face_pixels, face_count * FACE_CELL,
                              FACE_W,      FACE_H,      1,
                              face_count};
    return 0;
  }
  if (slot != 0)
    return POCKET_STATUS_INVALID;
  *out = (pocket_font_view){
      sizeof *out, font_pixels, sizeof font_pixels, 2, 2, 1, 2};
  return 0;
}
static int32_t font_revision(const void *context, uint8_t slot, uint64_t *out) {
  (void)context;
  *out = slot == POCKET_SYSTEM_FONT_SLOT
             ? (uint64_t)face_starts << 32 | face_count
             : revision;
  return 0;
}
static uint32_t xy(int x, int y) {
  return (uint16_t)x | ((uint32_t)(uint16_t)y << 16);
}
static uint32_t fw(float value) {
  uint32_t w;
  memcpy(&w, &value, 4);
  return w;
}
static pocket_render_resources resources(void) {
  pocket_render_resources r = {.struct_size = sizeof r,
                               .viewport_width = 400,
                               .viewport_height = 240,
                               .raster_revision = 1,
                               .texture = texture,
                               .font_atlas = font,
                               .texture_revision = texture_revision,
                               .font_revision = font_revision};
  return r;
}
static pocket_pica_renderer *create(size_t budget) {
  static uint32_t shader[4];
  pocket_pica_config config = {
      .shader = shader, .shader_size = sizeof shader, .texture_budget = budget};
  pocket_pica_renderer *r = pocket_pica_renderer_create(&config);
  assert(r);
  return r;
}
static uint64_t submit(pocket_pica_renderer *r, pocket_pica_display *d,
                       const uint32_t *words, size_t n, int expected) {
  pocket_target target = {.struct_size = sizeof target};
  pocket_rect region = {sizeof region, 0, 0, d->width, d->height};
  assert(acquire(d, &region, &target) == 0);
  pocket_draw_list list = {sizeof list, words, n, POCKET_DRAW_LIST_VERSION};
  pocket_render_resources res = resources();
  pocket_frame_input frame = {.struct_size = sizeof frame, .list = &list, .resources = &res, .damage = &region, .damage_count = 1, .target = &target};
  uint64_t id = 0;
  assert(render(r, &frame, &id) == expected);
  return id;
}
static void finish(pocket_pica_renderer *r, pocket_pica_display *d,
                   uint64_t id) {
  assert(render_wait(r, id) == 0);
  uint64_t token;
  assert(display_flush(d, &d->region, 1, &token) == 0);
  assert(display_wait(d, token) == 0);
  retire(r, id);
}
static void versioned_two_screen_submission(void) {
  C3D_RenderTarget target[2] = {
      {.frameBuf = {.colorBuf = framebuffer, .width = 240, .height = 400}},
      {.frameBuf = {.colorBuf = framebuffer, .width = 240, .height = 320}}};
  pocket_pica_renderer *r = create(1024 * 1024);
  pocket_pica_display *top =
      pocket_pica_display_create(r, 0, &target[0], NULL, 400, 240);
  pocket_pica_display *bottom =
      pocket_pica_display_create(r, 1, &target[1], NULL, 320, 240);
  assert(top && bottom);
  uint32_t words[] = {POCKET_DRAW_OP_TEX_QUAD,
                      42,
                      xy(3, 4),
                      xy(10, 12),
                      fw(0),
                      fw(0),
                      fw(1),
                      fw(1),
                      0xffffffff};
  uint64_t first = submit(r, top, words, 9, 0);
  Cache *old = r->cache;
  assert(old->refs == 1);
  unsigned old_begins = begins;
  image[0] = 4;
  image[1] = 5;
  image[2] = 6;
  revision++;
  uint64_t second = submit(r, bottom, words, 9, 0);
  Cache *new = r->cache;
  assert(old != new && old->refs == 1 && new->refs == 1 &&
         begins == old_begins);
  size_t offset = morton_offset(0, 7) * 4;
  assert(!memcmp((uint8_t *)old->texture.data + offset,
                 (uint8_t[]){255, 3, 2, 1}, 4));
  assert(!memcmp((uint8_t *)new->texture.data + offset,
                 (uint8_t[]){255, 6, 5, 4}, 4));
  words[2] = xy(90, 90);
  assert(r->pending->vertices[0].x == 3);
  finish(r, bottom, second);
  assert(old->refs == 1 && new->refs == 0);
  finish(r, top, first);
  assert(!old->refs && !new->refs);
  assert(swaps[0] == 1 && swaps[1] == 1 && transfers == 2);
  pocket_pica_renderer_destroy(r);
  assert(!tex_live && !linear_live && !native_open && !queued);
}
static void pressure_and_failure_recovery(void) {
  C3D_RenderTarget target[2] = {
      {.frameBuf = {.colorBuf = framebuffer, .width = 240, .height = 400}},
      {.frameBuf = {.colorBuf = framebuffer, .width = 240, .height = 320}}};
  pocket_pica_renderer *r = create(256);
  pocket_pica_display *top =
      pocket_pica_display_create(r, 0, &target[0], NULL, 400, 240);
  pocket_pica_display *bottom =
      pocket_pica_display_create(r, 1, &target[1], NULL, 320, 240);
  uint32_t words[] = {POCKET_DRAW_OP_TEX_QUAD,
                      42,
                      0,
                      xy(10, 10),
                      0,
                      0,
                      fw(1),
                      fw(1),
                      0xffffffff};
  uint64_t first = submit(r, top, words, 9, 0);
  Cache *old = r->cache;
  revision++;
  assert(submit(r, bottom, words, 9, POCKET_STATUS_FAILED) == 0);
  assert(r->cache == old && old->refs == 1 && linear_live == 1);
  finish(r, top, first);
  uint64_t next = submit(r, bottom, words, 9, 0);
  assert(r->cache->revision == revision);
  finish(r, bottom, next);
  fail_linear = true;
  submit(r, top, words, 9, POCKET_STATUS_FAILED);
  fail_linear = false;
  fail_buffer = true;
  submit(r, top, words, 9, POCKET_STATUS_FAILED);
  fail_buffer = false;
  unsigned before = begins;
  uint32_t invalid[] = {POCKET_DRAW_OP_RECT, 0, xy(1, 1), ~0u,
                        POCKET_DRAW_OP_TEX_QUAD};
  submit(r, top, invalid, 5, POCKET_STATUS_INVALID);
  assert(begins == before && !linear_live);
  first = submit(r, top, words, 9, 0);
  finish(r, top, first);
  pocket_pica_renderer_destroy(r);
  assert(!tex_live && !linear_live);
}
static void glyph_revision_clip_and_destroy_pending(void) {
  C3D_RenderTarget target = {
      .frameBuf = {.colorBuf = framebuffer, .width = 240, .height = 400}};
  pocket_pica_renderer *r = create(1024 * 1024);
  pocket_pica_display *top =
      pocket_pica_display_create(r, 0, &target, NULL, 400, 240);
  uint32_t words[] = {POCKET_DRAW_OP_SCISSOR,
                      xy(2, 3),
                      xy(10, 12),
                      POCKET_DRAW_OP_SCISSOR,
                      xy(5, 6),
                      xy(20, 20),
                      POCKET_DRAW_OP_GLYPH_RUN,
                      2u << 16,
                      0xffffffff,
                      xy(3, 4),
                      0,
                      xy(6, 4),
                      1,
                      POCKET_DRAW_OP_SCISSOR_POP,
                      POCKET_DRAW_OP_SCISSOR_POP};
  uint64_t first = submit(r, top, words, sizeof words / 4, 0);
  assert(r->cache->font);
  assert(r->pending->vertex_count == 12 && r->pending->command_count == 1);
  assert(r->pending->commands[0].clip.x0 == 5 &&
         r->pending->commands[0].clip.x1 == 25);
  assert(last_scissor[0] == 214 && last_scissor[1] == 375 &&
         last_scissor[2] == 234 && last_scissor[3] == 395);
  Cache *old = r->cache;
  finish(r, top, first);
  font_pixels[0] = 99;
  revision++;
  submit(r, top, words, sizeof words / 4, 0);
  assert(r->cache != old && r->cache->revision == revision);
  pocket_pica_renderer_destroy(r);
  assert(!tex_live && !linear_live && !native_open && !queued);
}
/* The two bytes of a texel, alpha first, where the GPU samples (x, y). */
static const uint8_t *texel(const C3D_Tex *t, uint32_t x, uint32_t y) {
  uint32_t row = FACE_PAGE - 1 - y;
  uint32_t tile = row / 8 * (FACE_PAGE / 8) + x / 8;
  return (const uint8_t *)t->data + (tile * 64 + morton_offset(x & 7, row & 7)) * 2;
}
/* The run's quads show the cells of these glyphs, each in an empty guard. */
static void check_cells(const Submission *s, const uint32_t *gids, size_t n) {
  size_t vertex = 0;
  for (uint32_t c = 0; c < s->command_count; c++)
    for (uint32_t i = 0; i < s->commands[c].count; i += 6, vertex++) {
      const C3D_Tex *t = s->commands[c].texture;
      const Vertex *v = &s->vertices[s->commands[c].first + i];
      uint32_t x0 = (uint32_t)(v[0].u * FACE_PAGE), y0 = (uint32_t)(v[0].v * FACE_PAGE);
      assert(v[2].u * FACE_PAGE == x0 + FACE_W && v[2].v * FACE_PAGE == y0 + FACE_H);
      const uint8_t *cell = face_pixels + gids[vertex] * FACE_CELL;
      for (uint32_t y = 0; y < FACE_H + 2; y++)
        for (uint32_t x = 0; x < FACE_W + 2; x++) {
          bool inside = x > 0 && y > 0 && x <= FACE_W && y <= FACE_H;
          const uint8_t *got = texel(t, x0 + x - 1, y0 + y - 1);
          assert(got[0] == (inside ? cell[(y - 1) * FACE_W + x - 1] : 0));
          assert(got[1] == 0xff);
        }
    }
  assert(vertex == n);
}
static void a_face_gains_cells_in_its_texture(void) {
  C3D_RenderTarget target = {
      .frameBuf = {.colorBuf = framebuffer, .width = 240, .height = 400}};
  pocket_pica_renderer *r = create(4 * 1024 * 1024);
  pocket_pica_display *top =
      pocket_pica_display_create(r, 0, &target, NULL, 400, 240);
  for (size_t i = 0; i < sizeof face_pixels; i++)
    face_pixels[i] = (uint8_t)(i * 7 + i / FACE_CELL * 31 + 1);
  enum { PAGE_BYTES = FACE_PAGE * FACE_PAGE * 2 };
  static uint8_t before[PAGE_BYTES];
  Cache *page = NULL;
  /* 368 cells fill the first page. */
  static const uint32_t counts[] = {18, 19, 19, 40, 368, 369, 400};
  for (size_t step = 0; step < sizeof counts / sizeof *counts; step++) {
    uint32_t old = face_count, gids[] = {0, 17, counts[step] - 1};
    face_count = counts[step];
    uint32_t words[] = {POCKET_DRAW_OP_GLYPH_RUN,
                        3u << 16 | POCKET_SYSTEM_FONT_SLOT,
                        ~0u,
                        xy(0, 0),
                        gids[0],
                        xy(40, 0),
                        gids[1],
                        xy(80, 0),
                        gids[2]};
    flush_count = 0;
    uint64_t id = submit(r, top, words, sizeof words / 4, 0);
    check_cells(r->pending, gids, 3);
    if (!page)
      page = r->cache;
    else {
      /* The page is the same texture. A byte of it that changed was empty,
       * is of a cell the face gained, and the GPU knows of it. */
      const uint8_t *now = page->texture.data;
      size_t changed = 0;
      for (size_t i = 0; i < PAGE_BYTES; i++)
        if (now[i] != before[i]) {
          assert(before[i] == 0 && was_flushed(now + i));
          changed++;
        }
      uint32_t gained = (face_count < 368 ? face_count : 368) - (old < 368 ? old : 368);
      assert(changed <= gained * FACE_CELL && changed >= gained * (FACE_CELL - 4));
      if (!gained)
        assert(!was_flushed(now));
    }
    memcpy(before, page->texture.data, PAGE_BYTES);
    /* A cell that is written is not read from the face again. */
    face_pixels[3 * FACE_CELL + step] ^= 0xff;
    finish(r, top, id);
    size_t pages = 0;
    for (Cache *p = r->cache; p; p = p->next)
      pages++;
    assert(pages == (face_count > 368 ? 2 : 1));
  }
  /* The face starts over while a frame is queued: its texture stays, and the
   * same glyph id means another cell in a new one. */
  uint32_t gid = 5, words[] = {POCKET_DRAW_OP_GLYPH_RUN,
                               1u << 16 | POCKET_SYSTEM_FONT_SLOT, ~0u,
                               xy(0, 0), gid};
  uint64_t id = submit(r, top, words, 5, 0);
  face_starts++;
  face_count = 6;
  for (size_t i = 0; i < 6 * FACE_CELL; i++)
    face_pixels[i] ^= 0x5a;
  assert(page->refs == 1 && !memcmp(before, page->texture.data, PAGE_BYTES));
  finish(r, top, id);
  id = submit(r, top, words, 5, 0);
  assert(r->pending->commands[0].texture != &page->texture);
  check_cells(r->pending, &gid, 1);
  finish(r, top, id);
  pocket_pica_renderer_destroy(r);
  assert(!tex_live && !linear_live && !queued);
}
static void prefixes_targets_and_stereo(void) {
  C3D_RenderTarget targets[3] = {
      {.frameBuf = {.colorBuf = framebuffer, .width = 240, .height = 400}},
      {.frameBuf = {.colorBuf = framebuffer, .width = 240, .height = 400}},
      {.frameBuf = {.colorBuf = framebuffer, .width = 240, .height = 400}}};
  pocket_pica_renderer *r = create(1024 * 1024);
  pocket_pica_renderer *foreign = create(1024 * 1024);
  assert(!pocket_pica_display_create(r, 0, &targets[0], &targets[0], 400, 240));
  targets[1].linked = true;
  assert(!pocket_pica_display_create(r, 0, &targets[0], &targets[1], 400, 240));
  targets[1].linked = false;
  targets[1].frameBuf.colorBuf = NULL;
  assert(!pocket_pica_display_create(r, 0, &targets[0], &targets[1], 400, 240));
  targets[1].frameBuf.colorBuf = framebuffer;
  pocket_pica_display *top =
      pocket_pica_display_create(r, 0, &targets[0], &targets[1], 400, 240);
  pocket_pica_display *other =
      pocket_pica_display_create(foreign, 0, &targets[2], NULL, 400, 240);
  assert(top && other && top->id != other->id);
  uint32_t words[] = {
      POCKET_DRAW_OP_TEX_QUAD, 42, 0, xy(10, 10), 0, 0, fw(1), fw(1), ~0u};
  pocket_rect region = {sizeof region, 0, 0, 400, 240};
  pocket_target target = {.struct_size = sizeof target};
  assert(!acquire(top, &region, &target));
  pocket_draw_list list = {sizeof list, words, 9, POCKET_DRAW_LIST_VERSION};
  pocket_render_resources res = resources();
  pocket_frame_input frame = {.struct_size = sizeof frame, .list = &list, .resources = &res, .damage = &region, .damage_count = 1, .target = &target};
  uint64_t id = 0;
  assert(render(foreign, &frame, &id) == POCKET_STATUS_INVALID);
  assert(render(r, &(pocket_frame_input){.struct_size = sizeof(size_t)}, &id) ==
         POCKET_STATUS_INVALID);
  /* A callback has nonzero bytes in a prefix that ends before the field is
   * complete. Only complete fields are visible to the consumer. */
  res.struct_size = offsetof(pocket_render_resources, texture_revision) + 1;
  memset((char *)&res + offsetof(pocket_render_resources, texture_revision),
         0xff, sizeof(res.texture_revision));
  unsigned before = transfers;
  assert(!render(r, &frame, &id));
  finish(r, top, id);
  assert(transfers == before + 1); /* 2D right framebuffer aliases the left. */
  stereo_enabled = true;
  before = transfers;
  id = submit(r, top, words, 9, 0);
  finish(r, top, id);
  assert(transfers == before + 2);
  stereo_enabled = false;
  pocket_pica_renderer_destroy(foreign);
  pocket_pica_renderer_destroy(r);
  assert(!tex_live && !linear_live && !queued);
}
static C3D_Tex external_texture;
static unsigned leases, releases;
static int32_t native_resolve(void *context, int32_t handle,
                              pocket_pica_native_texture *out) {
  (void)context;
  if (handle == 77) {
    leases++;
    *out = (pocket_pica_native_texture){&external_texture, 1, 1,
                                        &external_texture};
  }
  return 0;
}
static void native_release(void *context, void *lease) {
  (void)context;
  assert(lease == &external_texture && !queued);
  releases++;
}
static void native_leases_survive_wait_until_retire(void) {
  C3D_RenderTarget target = {
      .frameBuf = {.colorBuf = framebuffer, .width = 240, .height = 400}};
  pocket_pica_renderer *r = create(1024 * 1024);
  r->config.resolve = native_resolve;
  r->config.release = native_release;
  pocket_pica_display *top =
      pocket_pica_display_create(r, 0, &target, NULL, 400, 240);
  uint32_t words[] = {
      POCKET_DRAW_OP_TEX_QUAD, 77, 0, xy(10, 10), 0, 0, fw(1), fw(1), ~0u,
      POCKET_DRAW_OP_TEX_QUAD, 42, 0, xy(10, 10), 0, 0, fw(1), fw(1), ~0u};
  fail_tex = true;
  submit(r, top, words, 18, POCKET_STATUS_FAILED);
  fail_tex = false;
  assert(leases == 1 && releases == 1 && !linear_live);
  uint64_t id = submit(r, top, words, 9, 0);
  assert(leases == 2 && releases == 1);
  assert(!render_wait(r, id) && releases == 1);
  retire(r, id);
  assert(releases == 2);
  id = submit(r, top, words, 9, 0);
  (void)id;
  pocket_pica_renderer_destroy(r);
  assert(leases == 3 && releases == 3 && !tex_live && !linear_live);
}
int main(void) {
  versioned_two_screen_submission();
  pressure_and_failure_recovery();
  glyph_revision_clip_and_destroy_pending();
  a_face_gains_cells_in_its_texture();
  prefixes_targets_and_stereo();
  native_leases_survive_wait_until_retire();
  puts("PICA driver lifecycle, versioning, guarded fonts and real DrawList "
       "visitor passed");
  return 0;
}
