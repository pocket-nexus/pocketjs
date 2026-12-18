/* The EPIC executor behind pocket_epic_ops.
 *
 * Commands arrive in painter order from the renderer. EPIC (epic.c) runs
 * fills, gradients, A8 blends, native blits/rotations, projected quads of
 * native textures (SF32LB57) and tile copies one transaction at a time. VG
 * Lite (vglite.c, SF32LB58) runs four-point quads, tinted blits and blits of
 * textures registered in portable layouts. With POCKETJS_EPIC_QUEUE a thread
 * starts each transaction, and submit returns before the commands run. The two
 * engines share no arbitration, so a command that moves to the other engine
 * first drains the one in use. A8 planes and RGB565 tiles live in on-chip
 * SRAM so the CPU builds coverage and renders fallbacks without touching the
 * framebuffer or maintaining caches. */
#include <string.h>

#include "mem_section.h"

#include "internal.h"
#include "rotate.h"

#define MASK_BYTES ((size_t)POCKETJS_EPIC_MASK_TILE_KB * 1024u)
#define TILE_PIXELS ((size_t)POCKETJS_EPIC_CPU_TILE_KB * 1024u / sizeof(uint16_t))
#define PLANE_SLOTS 2u
#define MAX_FRAMEBUFFERS 4u

enum { ENGINE_NONE, ENGINE_EPIC, ENGINE_VGLITE };

L1_NON_RET_BSS_SECT(pocketjs_epic_masks, ALIGN(64) static uint8_t g_masks[PLANE_SLOTS][MASK_BYTES]);
L1_NON_RET_BSS_SECT(pocketjs_epic_tiles, ALIGN(64) static uint16_t g_tiles[PLANE_SLOTS][TILE_PIXELS]);

struct pocket_sifli_epic {
  bool open, vglite;
  uint32_t engine;
  uint16_t *framebuffers[MAX_FRAMEBUFFERS];
  uint32_t framebuffer_count, width, height;
  epic_target target;
  epic_texture textures[POCKETJS_EPIC_MAX_TEXTURES];
#ifdef POCKETJS_EPIC_BGR565
  uint16_t *copies[POCKETJS_EPIC_MAX_TEXTURES];
#endif
  pocket_sifli_epic_profile profile;
  pocket_epic_ops ops;
};

static pocket_sifli_epic g_epic;

const epic_target *epic_bound_target(void) { return &g_epic.target; }

const epic_texture *epic_texture_by_id(uint32_t id) {
  if (id == 0 || id > POCKETJS_EPIC_MAX_TEXTURES || !g_epic.textures[id - 1u].used)
    return NULL;
  return &g_epic.textures[id - 1u];
}

#if EPIC_HAS_MATRIX
#define POOL_UNIT (16u * 1024u) /* also the smallest texture worth copying */
#define POOL_UNITS (POCKETJS_EPIC_SRAM_TEXTURES * 4u)
#define COPY_BYTES (4u * POOL_UNIT) /* the largest copy */
#define COPY_ROW_BYTES 2048u        /* source rows averaged at a time */

/* EPIC samples a projected texture from SRAM two to ten times faster than from
 * PSRAM or flash, and the matrix layer does not read L8: it draws a palette
 * texture as BGRA8888, halved until it fits a copy. A copy takes 1, 2 or 4
 * units at a multiple of its size. */
L1_NON_RET_BSS_SECT(pocketjs_epic_textures,
                    ALIGN(64) static uint8_t g_pool[POOL_UNITS][POOL_UNIT]);
typedef struct {
  const void *pixels; /* of the texture copied here; NULL when free */
  epic_texture copy;
  uint32_t shift, used, first, units;
} held_texture;
static held_texture g_held[POOL_UNITS];
static uint32_t g_uses;

static bool overlaps(const held_texture *held, uint32_t first, uint32_t units) {
  return held->pixels != NULL && held->first < first + units && first < held->first + held->units;
}

/* Free the run of units whose latest use is oldest. */
static held_texture *make_room(uint32_t units) {
  uint32_t best = 0, best_used = UINT32_MAX;
  held_texture *record = NULL;
  for (uint32_t first = 0; first + units <= POOL_UNITS; first += units) {
    uint32_t used = 0;
    for (uint32_t i = 0; i < POOL_UNITS; ++i)
      if (overlaps(&g_held[i], first, units) && g_held[i].used > used)
        used = g_held[i].used;
    if (used < best_used) {
      best = first;
      best_used = used;
    }
  }
  for (uint32_t i = 0; i < POOL_UNITS; ++i) {
    if (overlaps(&g_held[i], best, units))
      g_held[i].pixels = NULL;
    if (g_held[i].pixels == NULL)
      record = &g_held[i];
  }
  record->first = best;
  record->units = units;
  return record;
}

/* Average 2^shift texels a side into BGRA8888. The sums of four 8-bit channels
 * run in two words; transparency weights the color only where it occurs. */
static inline __attribute__((always_inline)) void
decode_halved(const epic_texture *texture, uint32_t shift, uint8_t *output) {
  static uint32_t palette[256];
  static uint8_t rows[COPY_ROW_BYTES];
  const uint32_t width = texture->width >> shift, side = 1u << shift;
  const uint32_t count = side * side, half = count / 2u;
  uint32_t *out = (uint32_t *)output;
  memcpy(palette, texture->palette, sizeof(palette));
  for (uint32_t y = 0; y < texture->height >> shift; ++y) {
    for (uint32_t v = 0; v < side; ++v)
      memcpy(rows + v * texture->width,
             texture->pixels + ((y << shift) + v) * texture->width, texture->width);
    for (uint32_t x = 0; x < width; ++x) {
      uint32_t even = 0, odd = 0; /* blue and red; green and alpha */
      for (uint32_t v = 0; v < side; ++v)
        for (uint32_t u = 0; u < side; ++u) {
          const uint32_t color = palette[rows[v * texture->width + (x << shift) + u]];
          even += color & 0x00FF00FFu;
          odd += color >> 8 & 0x00FF00FFu;
        }
      if (odd >> 16 == count * 255u) {
        even = ((even + (half | half << 16)) >> (2u * shift)) & 0x00FF00FFu;
        odd = ((odd + (half | half << 16)) >> (2u * shift)) & 0x00FF00FFu;
        *out++ = even | odd << 8;
        continue;
      }
      uint32_t sum[3] = {0}, alpha = 0;
      for (uint32_t v = 0; v < side; ++v)
        for (uint32_t u = 0; u < side; ++u) {
          const uint32_t color = palette[rows[v * texture->width + (x << shift) + u]];
          alpha += color >> 24;
          for (uint32_t c = 0; c < 3u; ++c)
            sum[c] += (color >> (8u * c) & 0xFFu) * (color >> 24);
        }
      uint32_t pixel = (alpha + half) / count << 24;
      for (uint32_t c = 0; c < 3u && alpha != 0; ++c)
        pixel |= (sum[c] + alpha / 2u) / alpha << (8u * c);
      *out++ = pixel;
    }
  }
}

/* One copy of the loops for each common factor, with constant bounds. */
static void decode_l8(const epic_texture *texture, uint32_t shift, uint8_t *output) {
  if (shift == 0)
    decode_halved(texture, 0, output);
  else if (shift == 1)
    decode_halved(texture, 1, output);
  else
    decode_halved(texture, shift, output);
}

const epic_texture *epic_matrix_texture(const epic_texture *texture, uint32_t *shift) {
  const bool palette = texture->format == POCKET_EPIC_L8;
  uint32_t bytes = texture->pixel_bytes;
  *shift = 0;
  if (!palette && (bytes < POOL_UNIT || bytes > COPY_BYTES))
    return texture;
  for (uint32_t i = 0; i < POOL_UNITS; ++i)
    if (g_held[i].pixels == texture->pixels) {
      g_held[i].used = ++g_uses;
      *shift = g_held[i].shift;
      return &g_held[i].copy;
    }
  if (palette) {
    while ((bytes = (texture->width >> *shift) * (texture->height >> *shift) * 4u) > COPY_BYTES)
      ++*shift;
  }
  epic_hw_wait(); /* the last command may read what this replaces */
  held_texture *held = make_room(bytes <= POOL_UNIT ? 1u : bytes <= 2u * POOL_UNIT ? 2u : 4u);
  held->copy = *texture;
  held->copy.pixels = g_pool[held->first];
  if (palette) {
    decode_l8(texture, *shift, g_pool[held->first]);
    held->copy.format = POCKET_EPIC_BGRA8888;
    held->copy.width >>= *shift;
    held->copy.height >>= *shift;
  } else {
    memcpy(g_pool[held->first], texture->pixels, bytes);
  }
  held->pixels = texture->pixels;
  held->shift = *shift;
  held->used = ++g_uses;
  return &held->copy;
}

static void forget_pixels(const void *pixels) {
  for (uint32_t i = 0; i < POOL_UNITS; ++i)
    if (g_held[i].pixels == pixels)
      g_held[i].pixels = NULL;
}
#else
static void forget_pixels(const void *pixels) { (void)pixels; }
#endif

uint8_t *epic_mask_plane(uint32_t id, size_t *length) {
  if (id >= PLANE_SLOTS)
    return NULL;
  if (length != NULL)
    *length = MASK_BYTES;
  return g_masks[id];
}

uint16_t *epic_tile_plane(uint32_t id, size_t *length) {
  if (id >= PLANE_SLOTS)
    return NULL;
  if (length != NULL)
    *length = TILE_PIXELS;
  return g_tiles[id];
}

void epic_profile_submit(uint32_t started) {
  g_epic.profile.submit_cycles += (uint32_t)(HAL_DBG_DWT_GetCycles() - started);
  ++g_epic.profile.transactions;
}

void epic_profile_wait(uint32_t started) {
  g_epic.profile.wait_cycles += (uint32_t)(HAL_DBG_DWT_GetCycles() - started);
}

bool epic_rect_in_target(const pocket_epic_rect *rect) {
  const epic_target *target = &g_epic.target;
  return rect->w > 0 && rect->h > 0 && rect->x < target->width && rect->y < target->height &&
         rect->w <= target->width - rect->x && rect->h <= target->height - rect->y;
}

static void wait_all(void) {
  epic_hw_wait();
#if EPIC_HAS_VGLITE
  if (g_epic.vglite)
    epic_vglite_wait();
#endif
}

/* Make `engine` the one in use: the other engine drains first because
 * nothing orders EPIC and VG Lite writes to the same target otherwise. */
static void switch_engine(uint32_t engine) {
  if (g_epic.engine == engine)
    return;
  if (g_epic.engine == ENGINE_EPIC)
    epic_hw_wait();
#if EPIC_HAS_VGLITE
  else if (g_epic.engine == ENGINE_VGLITE)
    epic_vglite_wait();
#endif
  if (g_epic.engine != ENGINE_NONE)
    ++g_epic.profile.engine_switches;
  g_epic.engine = engine;
}

static bool epic_can_blit(const pocket_epic_cmd *cmd) {
  const epic_texture *texture;
  if (cmd->source != POCKET_EPIC_SOURCE_TEXTURE || (cmd->color & 0x00FFFFFFu) != 0x00FFFFFFu ||
      ((cmd->flags & POCKET_EPIC_MIRROR_Y) != 0 && !EPIC_HAS_V_MIRROR))
    return false;
  texture = epic_texture_by_id(cmd->texture);
  return texture != NULL && texture->kind == POCKET_EPIC_TEXTURE_NATIVE;
}

static int run_blit(const pocket_epic_cmd *cmd, bool quad) {
  if (!quad && epic_can_blit(cmd)) {
    switch_engine(ENGINE_EPIC);
    return epic_hw_blit(cmd);
  }
#if EPIC_HAS_MATRIX
  if (quad && epic_can_blit(cmd)) {
    switch_engine(ENGINE_EPIC);
    return epic_hw_quad(cmd);
  }
#endif
#if EPIC_HAS_VGLITE
  if (g_epic.vglite && epic_vglite_ready()) {
    int result;
    switch_engine(ENGINE_VGLITE);
    result = epic_vglite_blit(cmd, quad);
    if (result == EPIC_EXEC_OK)
      ++g_epic.profile.vglite_commands;
    return result;
  }
#endif
  return EPIC_EXEC_REJECT;
}

static int32_t can_blit_rotate(void *context, const pocket_epic_cmd *cmd) {
  epic_rotation rotation;
  if (context != &g_epic || !g_epic.open || !EPIC_HAS_ROTATE || !cmd ||
      cmd->op != POCKET_EPIC_OP_BLIT_ROTATE || !epic_can_blit(cmd) ||
      (cmd->flags & (POCKET_EPIC_MIRROR_X | POCKET_EPIC_MIRROR_Y)) ||
      !epic_rect_in_target(&cmd->clip) || cmd->clip.w > EPIC_COORD_MAX ||
      cmd->clip.h > EPIC_COORD_MAX)
    return POCKET_STATUS_UNSUPPORTED;
  const epic_texture *texture = epic_texture_by_id(cmd->texture);
  if (texture == NULL || cmd->src.x >= texture->width || cmd->src.y >= texture->height ||
      cmd->src.w > texture->width - cmd->src.x || cmd->src.h > texture->height - cmd->src.y)
    return POCKET_STATUS_UNSUPPORTED;
  return epic_rotation_from_quad(&cmd->src, cmd->quad, EPIC_COORD_MAX, &rotation)
             ? POCKET_STATUS_OK : POCKET_STATUS_UNSUPPORTED;
}

/* ---- pocket_epic_ops ----------------------------------------------------- */

static int32_t caps(void *context, pocket_epic_caps *out) {
  pocket_sifli_epic *epic = context;
  if (epic != &g_epic || !epic->open || out == NULL || out->struct_size < sizeof(*out))
    return POCKET_STATUS_INVALID;
  *out = (pocket_epic_caps){
      .struct_size = sizeof(*out),
      .flags = POCKET_EPIC_FILL_OPAQUE | POCKET_EPIC_FILL_ALPHA | POCKET_EPIC_GRADIENT |
               POCKET_EPIC_A8_BLEND | POCKET_EPIC_BLIT | POCKET_EPIC_PORTABLE_TEXTURES,
      .coordinate_limit = EPIC_COORD_MAX,
      .mask_bytes = MASK_BYTES,
      .tile_pixels = TILE_PIXELS,
      .min_fill = POCKETJS_EPIC_MIN_PIXELS,
      .min_gradient = POCKETJS_EPIC_MIN_PIXELS,
      .min_blend = POCKETJS_EPIC_MIN_PIXELS,
      .min_blit = POCKETJS_EPIC_MIN_PIXELS,
  };
#if EPIC_HAS_V_MIRROR
  out->flags |= POCKET_EPIC_BLIT_MIRROR_Y;
#endif
  if (EPIC_HAS_ROTATE) out->flags |= POCKET_EPIC_BLIT_ROTATE;
  if (EPIC_HAS_MATRIX) out->flags |= POCKET_EPIC_BLIT_QUAD;
#ifdef POCKETJS_EPIC_BGR565
  out->flags |= POCKET_EPIC_PORTABLE_TEXTURES;
#endif
  /* VG Lite reads registered textures only: they are 64-byte aligned and
   * cache-clean from registration on. It mirrors through its matrix. */
  if (epic->vglite)
    out->flags |= POCKET_EPIC_BLIT_QUAD | POCKET_EPIC_BLIT_QUAD_SOLID | POCKET_EPIC_BLIT_MODULATE |
                  POCKET_EPIC_PORTABLE_TEXTURES | POCKET_EPIC_BLIT_MIRROR_Y;
  return POCKET_STATUS_OK;
}

static int32_t drain(void);

static int32_t begin(void *context, uint64_t target, uint32_t width, uint32_t height) {
  pocket_sifli_epic *epic = context;
  if (epic != &g_epic || !epic->open || target == 0 || target > epic->framebuffer_count ||
      width != epic->width || height != epic->height)
    return POCKET_STATUS_INVALID;
  (void)drain();
  epic->engine = ENGINE_NONE;
  epic->target = (epic_target){
      .pixels = epic->framebuffers[target - 1u], .width = width, .height = height};
#if EPIC_HAS_VGLITE
  if (epic->vglite)
    epic_vglite_bind(&epic->target);
#endif
  return POCKET_STATUS_OK;
}

static int32_t execute(const pocket_epic_cmd *cmd) {
  int result;
  switch (cmd->op) {
  case POCKET_EPIC_OP_FILL:
  case POCKET_EPIC_OP_FILL_ALPHA:
    switch_engine(ENGINE_EPIC);
    result = epic_hw_fill(cmd);
    break;
  case POCKET_EPIC_OP_BLEND_A8:
    switch_engine(ENGINE_EPIC);
    result = epic_hw_blend_a8(cmd);
    break;
  case POCKET_EPIC_OP_GRADIENT:
    switch_engine(ENGINE_EPIC);
    result = epic_hw_gradient(cmd);
    break;
  case POCKET_EPIC_OP_BLIT:
    result = run_blit(cmd, false);
    break;
  case POCKET_EPIC_OP_BLIT_QUAD:
    result = run_blit(cmd, true);
    break;
  case POCKET_EPIC_OP_BLIT_ROTATE:
    switch_engine(ENGINE_EPIC);
    result = can_blit_rotate(&g_epic, cmd) == POCKET_STATUS_OK
                 ? epic_hw_blit(cmd) : EPIC_EXEC_REJECT;
    break;
  case POCKET_EPIC_OP_TILE_OUT:
    switch_engine(ENGINE_EPIC);
    result = epic_hw_tile_out(cmd);
    break;
  case POCKET_EPIC_OP_TILE_IN:
    switch_engine(ENGINE_EPIC);
    result = epic_hw_tile_in(cmd);
    break;
  case POCKET_EPIC_OP_FENCE:
    wait_all();
    result = EPIC_EXEC_OK;
    break;
  default:
    result = EPIC_EXEC_REJECT;
    break;
  }
  if (result == EPIC_EXEC_OK)
    return POCKET_STATUS_OK;
  wait_all();
  if (result != EPIC_EXEC_REJECT)
    return POCKET_STATUS_FAILED;
  ++g_epic.profile.rejected;
  return POCKET_STATUS_UNSUPPORTED;
}

#ifdef POCKETJS_EPIC_QUEUE
/* The renderer outruns EPIC by most of a frame; a full queue holds it back. */
#define QUEUE_COMMANDS 64u
#define QUEUE_STACK 5120u
#define QUEUE_PRIORITY (RT_MAIN_THREAD_PRIORITY - 2)

typedef struct {
  pocket_epic_cmd cmd;
  void (*call)(void *argument, int32_t status); /* runs instead of cmd */
  void *argument;
} queue_entry;

static struct {
  bool open;
  struct rt_thread thread;
  struct rt_semaphore queued, room, drained;
  uint32_t head, tail;
  int32_t status; /* the first failure since the last drain */
  queue_entry entries[QUEUE_COMMANDS];
} g_queue;
ALIGN(8) static uint8_t g_queue_stack[QUEUE_STACK];

static void run_queue(void *context) {
  (void)context;
  for (;;) {
    rt_sem_take(&g_queue.queued, RT_WAITING_FOREVER);
    const queue_entry *entry = &g_queue.entries[g_queue.tail++ % QUEUE_COMMANDS];
    const bool marker = entry->call == NULL && entry->cmd.op == POCKET_EPIC_OP_FENCE;
    if (marker || entry->call != NULL)
      wait_all();
    if (entry->call != NULL)
      entry->call(entry->argument, g_queue.status);
    else if (!marker && g_queue.status == POCKET_STATUS_OK)
      g_queue.status = execute(&entry->cmd);
    rt_sem_release(&g_queue.room);
    if (marker)
      rt_sem_release(&g_queue.drained);
  }
}

static bool queue_open(void) {
  memset(&g_queue, 0, sizeof(g_queue));
  rt_sem_init(&g_queue.queued, "epicq", 0, RT_IPC_FLAG_FIFO);
  rt_sem_init(&g_queue.room, "epicr", QUEUE_COMMANDS, RT_IPC_FLAG_FIFO);
  rt_sem_init(&g_queue.drained, "epicd", 0, RT_IPC_FLAG_FIFO);
  g_queue.open = rt_thread_init(&g_queue.thread, "epic", run_queue, NULL, g_queue_stack,
                                sizeof(g_queue_stack), QUEUE_PRIORITY, 10) == RT_EOK &&
                 rt_thread_startup(&g_queue.thread) == RT_EOK;
  return g_queue.open;
}

static void queue_close(void) {
  if (g_queue.open)
    rt_thread_detach(&g_queue.thread);
  rt_sem_detach(&g_queue.queued);
  rt_sem_detach(&g_queue.room);
  rt_sem_detach(&g_queue.drained);
  g_queue.open = false;
}

static void push(const queue_entry *entry) {
  rt_sem_take(&g_queue.room, RT_WAITING_FOREVER);
  g_queue.entries[g_queue.head++ % QUEUE_COMMANDS] = *entry;
  rt_sem_release(&g_queue.queued);
}

static int32_t enqueue(const pocket_epic_cmd *cmd) {
  const queue_entry entry = {.cmd = *cmd};
  push(&entry);
  return g_queue.status;
}

int32_t pocket_sifli_epic_after(pocket_sifli_epic *epic,
                                void (*call)(void *argument, int32_t status), void *argument) {
  if (epic != &g_epic || !epic->open || call == NULL)
    return POCKET_STATUS_INVALID;
  const queue_entry entry = {.call = call, .argument = argument};
  push(&entry);
  return POCKET_STATUS_OK;
}

/* Wait until every queued command completed and report their first failure. */
static int32_t drain(void) {
  const pocket_epic_cmd marker = {.op = POCKET_EPIC_OP_FENCE};
  (void)enqueue(&marker);
  rt_sem_take(&g_queue.drained, RT_WAITING_FOREVER);
  const int32_t status = g_queue.status;
  g_queue.status = POCKET_STATUS_OK;
  return status;
}
#else
static bool queue_open(void) { return true; }
static void queue_close(void) {}
static int32_t enqueue(const pocket_epic_cmd *cmd) { return execute(cmd); }
static int32_t drain(void) {
  wait_all();
  return POCKET_STATUS_OK;
}
int32_t pocket_sifli_epic_after(pocket_sifli_epic *epic,
                                void (*call)(void *argument, int32_t status), void *argument) {
  (void)epic, (void)call, (void)argument;
  return POCKET_STATUS_UNSUPPORTED;
}
#endif

static int32_t submit(void *context, const pocket_epic_cmd *cmds, size_t count) {
  pocket_sifli_epic *epic = context;
  if (epic != &g_epic || !epic->open || epic->target.pixels == NULL ||
      (cmds == NULL && count != 0))
    return POCKET_STATUS_INVALID;
  for (size_t index = 0; index < count; ++index) {
    const int32_t status = cmds[index].op == POCKET_EPIC_OP_FENCE ? drain() : enqueue(&cmds[index]);
    if (status != POCKET_STATUS_OK)
      return status;
  }
  return POCKET_STATUS_OK;
}

static int32_t fence(void *context) {
  if (context != &g_epic || !g_epic.open)
    return POCKET_STATUS_INVALID;
  return drain();
}

static int32_t end(void *context) {
  if (context != &g_epic || !g_epic.open)
    return POCKET_STATUS_INVALID;
  const int32_t status = drain();
  g_epic.engine = ENGINE_NONE;
  g_epic.target.pixels = NULL;
  return status;
}

static uint8_t *mask(void *context, uint32_t plane, size_t *length) {
  return context == &g_epic ? epic_mask_plane(plane, length) : NULL;
}

static uint16_t *tile(void *context, uint32_t id, size_t *length) {
  return context == &g_epic ? epic_tile_plane(id, length) : NULL;
}

static size_t bytes_per_pixel(uint32_t kind, uint32_t format, bool *palette) {
  *palette = false;
  if (kind == POCKET_EPIC_TEXTURE_NATIVE) {
    switch (format) {
    case POCKET_EPIC_RGB565:
      return 2;
    case POCKET_EPIC_BGRA8888:
      return 4;
    case POCKET_EPIC_RGB888:
      return g_epic.vglite ? 0 : 3;
    case POCKET_EPIC_L8:
      *palette = true;
      return 1;
    default:
      return 0;
    }
  }
  if (kind != POCKET_EPIC_TEXTURE_PORTABLE)
    return 0;
  if (format == POCKET_TEX_FORMAT_RGB565)
    return 2;
  if (!g_epic.vglite)
    return 0;
  switch (format) {
  case POCKET_TEX_FORMAT_BGR565:
  case POCKET_TEX_FORMAT_ABGR4444:
    return 2;
  case POCKET_TEX_FORMAT_RGBA8:
    return 4;
  case POCKET_TEX_FORMAT_INDEXED8:
    *palette = true;
    return 1;
  default:
    return 0;
  }
}

#ifdef POCKETJS_EPIC_BGR565
/* A registration owns its copy through the last queued read. The previous
 * revision can still be in the cache when the next revision arrives. */
static void free_copy(pocket_sifli_epic *epic, uint32_t index) {
  if (epic->copies[index]) {
    pocket_host_free(epic->copies[index], epic->textures[index].pixel_bytes, 64);
    epic->copies[index] = NULL;
  }
}

static void convert_bgr565(uint16_t *dst, const uint8_t *src, size_t count) {
  for (size_t i = 0; i < count; ++i) {
    uint16_t c;
    memcpy(&c, src + 2 * i, sizeof(c));
    dst[i] = (c >> 11) | (c & 0x07e0) | ((c & 31) << 11);
  }
}
#endif

static int32_t register_texture(void *context, const pocket_epic_texture *texture,
                                uint32_t *id) {
  pocket_sifli_epic *epic = context;
  bool palette = false;
  size_t bytes;
  uint64_t required;
  if (epic != &g_epic || !epic->open || texture == NULL ||
      texture->struct_size < sizeof(*texture) || id == NULL || texture->pixels == NULL ||
      texture->width == 0 || texture->height == 0 || texture->width > UINT16_MAX ||
      texture->height > UINT16_MAX)
    return POCKET_STATUS_INVALID;
  bytes = bytes_per_pixel(texture->kind, texture->format, &palette);
  const bool portable_rgb565 = texture->kind == POCKET_EPIC_TEXTURE_PORTABLE &&
                               texture->format == POCKET_TEX_FORMAT_RGB565;
  bool convert = false;
  bool stage_copy = false;
#ifdef POCKETJS_EPIC_BGR565
  convert = texture->kind == POCKET_EPIC_TEXTURE_PORTABLE &&
            texture->format == POCKET_TEX_FORMAT_BGR565 && !epic->vglite;
  if (convert)
    bytes = 2;
  stage_copy = portable_rgb565 && !epic->vglite && ((uintptr_t)texture->pixels & 63u) != 0;
#endif
  required = (uint64_t)texture->width * texture->height * bytes;
  /* The engines read memory, not the CPU cache, from 64-byte aligned rows. */
  if (bytes == 0 || (!convert && !stage_copy && ((uintptr_t)texture->pixels & 63u) != 0) ||
      (palette && (texture->palette == NULL || ((uintptr_t)texture->palette & 3u) != 0)))
    return POCKET_STATUS_UNSUPPORTED;
  if (required > texture->pixel_bytes)
    return POCKET_STATUS_INVALID;
  for (uint32_t index = 0; index < POCKETJS_EPIC_MAX_TEXTURES; ++index) {
    epic_texture *slot = &epic->textures[index];
    if (slot->used)
      continue;
    const uint8_t *pixels = texture->pixels;
#ifdef POCKETJS_EPIC_BGR565
    if (convert || stage_copy) {
      uint16_t *copy = pocket_host_alloc((size_t)required, 64);
      if (!copy)
        return POCKET_STATUS_UNSUPPORTED;
      if (convert)
        convert_bgr565(copy, pixels, (size_t)required / 2);
      else
        memcpy(copy, pixels, (size_t)required);
      epic->copies[index] = copy;
      pixels = (const uint8_t *)copy;
    }
#endif
    /* A no-op for XIP flash and SRAM; cleans blobs staged in cached PSRAM. */
    mpu_dcache_clean((void *)pixels, (uint32_t)required);
    if (palette)
      mpu_dcache_clean((void *)texture->palette, EPIC_PALETTE_BYTES);
    const bool native_rgb565 = convert || portable_rgb565;
    *slot = (epic_texture){
        .used = true,
        .kind = native_rgb565 ? POCKET_EPIC_TEXTURE_NATIVE : texture->kind,
        .format = native_rgb565 ? POCKET_EPIC_RGB565 : texture->format,
        .pixels = pixels,
        .pixel_bytes = (size_t)required,
        .palette = palette ? texture->palette : NULL,
        .width = texture->width,
        .height = texture->height,
    };
    ++epic->profile.textures;
    *id = index + 1u;
    return POCKET_STATUS_OK;
  }
  /* A full registry leaves the texture to the CPU. */
  return POCKET_STATUS_UNSUPPORTED;
}

static void release_texture(void *context, uint32_t id) {
  pocket_sifli_epic *epic = context;
  epic_texture *slot;
  if (epic != &g_epic || id == 0 || id > POCKETJS_EPIC_MAX_TEXTURES ||
      !epic->textures[id - 1u].used)
    return;
  (void)drain();
  slot = &epic->textures[id - 1u];
  forget_pixels(slot->pixels);
#ifdef POCKETJS_EPIC_BGR565
  free_copy(epic, id - 1u);
#endif
#if EPIC_HAS_VGLITE
  if (slot->palette != NULL)
    epic_vglite_forget_palette(slot->palette);
#endif
  memset(slot, 0, sizeof(*slot));
  --epic->profile.textures;
}

/* ---- lifecycle ----------------------------------------------------------- */

int32_t pocket_sifli_epic_create(const pocket_sifli_epic_config *config,
                                 pocket_sifli_epic **out) {
  if (config == NULL || out == NULL || config->struct_size < sizeof(*config) ||
      config->framebuffers == NULL || config->framebuffer_count == 0 ||
      config->framebuffer_count > MAX_FRAMEBUFFERS || config->width == 0 ||
      config->height == 0 || config->width > UINT16_MAX || config->height > UINT16_MAX)
    return POCKET_STATUS_INVALID;
  *out = NULL;
  for (uint32_t index = 0; index < config->framebuffer_count; ++index) {
    if (config->framebuffers[index] == NULL ||
        ((uintptr_t)config->framebuffers[index] & 63u) != 0)
      return POCKET_STATUS_INVALID;
  }
  if (g_epic.open)
    return POCKET_STATUS_UNSUPPORTED;
  memset(&g_epic, 0, sizeof(g_epic));
  if (!epic_hw_open() || !queue_open()) {
    queue_close();
    epic_hw_close();
    return POCKET_STATUS_FAILED;
  }
#if EPIC_HAS_VGLITE
  g_epic.vglite = epic_vglite_open();
#endif
  memcpy(g_epic.framebuffers, config->framebuffers,
         config->framebuffer_count * sizeof(config->framebuffers[0]));
  g_epic.framebuffer_count = config->framebuffer_count;
  g_epic.width = config->width;
  g_epic.height = config->height;
  g_epic.engine = ENGINE_NONE;
  g_epic.profile.struct_size = sizeof(g_epic.profile);
  g_epic.ops = (pocket_epic_ops){
      .struct_size = sizeof(g_epic.ops),
      .context = &g_epic,
      .caps = caps,
      .begin = begin,
      .submit = submit,
      .fence = fence,
      .end = end,
      .mask = mask,
      .tile = tile,
      .register_texture = register_texture,
      .release_texture = release_texture,
      .can_blit_rotate = can_blit_rotate,
  };
  g_epic.open = true;
  *out = &g_epic;
  return POCKET_STATUS_OK;
}

const pocket_epic_ops *pocket_sifli_epic_ops(pocket_sifli_epic *epic) {
  return epic == &g_epic && epic->open ? &epic->ops : NULL;
}

void pocket_sifli_epic_profile_get(pocket_sifli_epic *epic, pocket_sifli_epic_profile *out,
                                   bool reset) {
  if (epic != &g_epic || !epic->open)
    return;
  if (out != NULL && out->struct_size >= sizeof(*out))
    *out = epic->profile;
  if (reset) {
    const uint32_t textures = epic->profile.textures;
    memset(&epic->profile, 0, sizeof(epic->profile));
    epic->profile.struct_size = sizeof(epic->profile);
    epic->profile.textures = textures;
  }
}

void pocket_sifli_epic_destroy(pocket_sifli_epic *epic) {
  if (epic != &g_epic || !epic->open)
    return;
  (void)drain();
  queue_close();
#ifdef POCKETJS_EPIC_BGR565
  for (uint32_t index = 0; index < POCKETJS_EPIC_MAX_TEXTURES; ++index)
    free_copy(epic, index);
#endif
#if EPIC_HAS_VGLITE
  if (epic->vglite)
    epic_vglite_close();
#endif
  epic_hw_close();
  memset(&g_epic, 0, sizeof(g_epic));
}
