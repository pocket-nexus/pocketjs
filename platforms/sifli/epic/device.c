/* The EPIC executor behind pocket_epic_ops.
 *
 * Commands arrive in painter order from the renderer's thread, the only one that
 * submits. EPIC (epic.c) runs fills, gradients, blends of the scratch
 * planes, native blits/rotations, projected quads of native textures (SF32LB57)
 * and tile copies: each command becomes jobs in a ring (ring.c), which the
 * end-of-frame interrupt works off while that thread prepares the next ones. VG
 * Lite (vglite.c, SF32LB58) runs four-point quads, tinted blits and blits of
 * textures registered in portable layouts; the renderer's thread drives it. The two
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

/* A renderer registers a texture before it releases the one that leaves its cache. */
#define TEXTURE_SLOTS (POCKETJS_EPIC_MAX_TEXTURES + 1u)

struct pocket_sifli_epic {
  bool open, vglite;
  uint32_t engine;
  uint32_t commands; /* submitted since begin */
  uint32_t failures; /* of the ring, already reported */
  uint16_t *framebuffers[MAX_FRAMEBUFFERS];
  uint32_t framebuffer_count, width, height;
  epic_target target;
  epic_texture textures[TEXTURE_SLOTS];
#ifdef POCKETJS_EPIC_BGR565
  uint16_t *copies[TEXTURE_SLOTS];
#endif
  pocket_sifli_epic_profile profile;
  pocket_epic_ops ops;
};

static pocket_sifli_epic g_epic;

const epic_target *epic_bound_target(void) { return &g_epic.target; }

uint32_t epic_command(void) { return g_epic.commands; }

EPIC_FRAME_CODE(const epic_texture *epic_texture_by_id(uint32_t id)) {
  if (id == 0 || id > TEXTURE_SLOTS || !g_epic.textures[id - 1u].used)
    return NULL;
  return &g_epic.textures[id - 1u];
}

#if EPIC_SRAM_TEXTURES
#define POOL_UNIT (16u * 1024u)
#define POOL_UNITS (EPIC_SRAM_TEXTURES * 4u)
#define COPY_BYTES (4u * POOL_UNIT) /* the largest copy */
#define COPY_ROW_BYTES 2048u        /* source rows averaged at a time */
/* A pixel turned or projected from SRAM takes about 13 cycles, from PSRAM 75 to 110 and
 * from flash 260 to 280. Copying takes 1.5 cycles a byte from PSRAM and 7.5 from flash. A
 * copy is made when one drawing of this many pixels per 32 bytes pays for it. */
#define COPY_BYTES_PER_PIXEL 32u

/* Copies of the textures that EPIC turns or projects. The matrix layer does not read
 * L8: it draws a palette texture as BGRA8888. That one and a stream are halved until
 * they fit a copy. A copy takes 1, 2 or 4 units at a multiple of its size. */
L1_NON_RET_BSS_SECT(pocketjs_epic_textures,
                    ALIGN(64) static uint8_t g_pool[POOL_UNITS][POOL_UNIT]);
typedef struct {
  const epic_texture *texture; /* copied here; NULL when free */
  epic_texture copy;
  uint32_t shift, used, first, units;
} held_texture;
static held_texture g_held[POOL_UNITS];
static uint32_t g_uses;

static bool overlaps(const held_texture *held, uint32_t first, uint32_t units) {
  return held->texture != NULL && held->first < first + units &&
         first < held->first + held->units;
}

/* Free the run of units whose latest use is oldest. Jobs in the ring may still read
 * them. */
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
      g_held[i].texture = NULL;
    if (g_held[i].texture == NULL)
      record = &g_held[i];
  }
  record->first = best;
  record->units = units;
  return record;
}

#if EPIC_HAS_MATRIX
/* Average 2^shift texels a side into BGRA8888. The sums of four 8-bit channels
 * run in two words; transparency weights the color only where it occurs. */
static inline __attribute__((always_inline)) void
decode_halved(const epic_texture *texture, uint32_t shift, uint8_t *output) {
  static uint32_t palette[256];
  static uint8_t buffer[COPY_ROW_BYTES];
  const uint32_t width = texture->width >> shift, side = 1u << shift;
  const uint32_t count = side * side, half = count / 2u;
  uint32_t *out = (uint32_t *)output;
  memcpy(palette, texture->palette, sizeof(palette));
  for (uint32_t y = 0; y < texture->height >> shift; ++y) {
    const uint8_t *rows = texture->pixels + (y << shift) * texture->width;
    if (side * texture->width <= sizeof(buffer))
      rows = memcpy(buffer, rows, side * texture->width);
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

/* One copy of the loops for the common factor, with constant bounds. */
static void decode_l8(const epic_texture *texture, uint32_t shift, uint8_t *output) {
  if (shift == 1)
    decode_halved(texture, 1, output);
  else
    decode_halved(texture, shift, output);
}
#endif

/* Fill a copy. The engine does it as jobs of the ring, behind those that read what the
 * units held before. Only the averaging runs on the CPU, which waits for all of them. */
static void fill_copy(const held_texture *held, uint8_t *output) {
  const epic_texture *texture = held->texture;
#if EPIC_HAS_EZIP
  if (texture->format == POCKET_EPIC_EZIP) {
    if (held->shift == 0 && texture->layout != POCKET_EPIC_BGRA8888)
      epic_hw_decode(texture, output);
    else
      epic_hw_decode_reduced(texture, held->shift, output);
    return;
  }
#endif
#if EPIC_HAS_MATRIX
  if (texture->format == POCKET_EPIC_L8 && held->shift != 0) {
    epic_ring_wait(epic_ring_pushed());
    decode_l8(texture, held->shift, output);
    return;
  }
  if (texture->format == POCKET_EPIC_L8) {
    epic_hw_copy(texture->pixels, output, texture->width * texture->height,
                 (const uint32_t *)texture->palette);
    return;
  }
#endif
  epic_hw_copy(texture->pixels, output, (uint32_t)(texture->pixel_bytes + 1u) / 2u, NULL);
}

static const epic_texture *use(held_texture *held) {
  held->used = ++g_uses;
  return &held->copy;
}

const epic_texture *epic_sram_texture(const epic_texture *texture, uint32_t pixels,
                                      uint32_t *shift) {
  const bool stream = texture->format == POCKET_EPIC_EZIP;
  const bool drawable = !stream && texture->layout == texture->format;
  uint32_t bytes = texture->copy_bytes, halvings = 0;
  if (shift != NULL)
    *shift = 0;
  if (bytes > COPY_BYTES && (drawable || shift == NULL))
    return stream ? NULL : texture;
  for (uint32_t i = 0; i < POOL_UNITS; ++i)
    if (g_held[i].texture == texture) {
      if (shift != NULL)
        *shift = g_held[i].shift;
      return use(&g_held[i]);
    }
  const bool internal = (uint32_t)texture->pixels >> 29 == 1u; /* from 0x20000000: SRAM */
  if (drawable && (internal || bytes > pixels * COPY_BYTES_PER_PIXEL))
    return texture;
  while (bytes > COPY_BYTES) {
    ++halvings;
    bytes = (texture->width >> halvings) * (texture->height >> halvings) * 4u;
  }
  held_texture *held = make_room(bytes <= POOL_UNIT ? 1u : bytes <= 2u * POOL_UNIT ? 2u : 4u);
  held->texture = texture;
  held->shift = halvings;
  held->copy = *texture;
  held->copy.pixels = g_pool[held->first];
  held->copy.width >>= halvings;
  held->copy.height >>= halvings;
  held->copy.format = halvings != 0 ? POCKET_EPIC_BGRA8888 : texture->layout;
  if (held->copy.format != POCKET_EPIC_L8)
    held->copy.palette = NULL;
  fill_copy(held, g_pool[held->first]);
  if (shift != NULL)
    *shift = halvings;
  return use(held);
}

/* Drop the copies of `texture`, or all of them. */
static void forget_copies(const epic_texture *texture) {
  for (uint32_t i = 0; i < POOL_UNITS; ++i)
    if (texture == NULL || g_held[i].texture == texture)
      g_held[i].texture = NULL;
}
#else
#define COPY_BYTES 0u
const epic_texture *epic_sram_texture(const epic_texture *texture, uint32_t pixels,
                                      uint32_t *shift) {
  (void)pixels;
  if (shift != NULL)
    *shift = 0;
  return texture->format == POCKET_EPIC_EZIP ? NULL : texture;
}
static void forget_copies(const epic_texture *texture) { (void)texture; }
#endif

EPIC_FRAME_CODE(uint8_t *epic_mask_plane(uint32_t id, size_t *length)) {
  if (id >= PLANE_SLOTS)
    return NULL;
  if (length != NULL)
    *length = MASK_BYTES;
  return g_masks[id];
}

EPIC_FRAME_CODE(uint16_t *epic_tile_plane(uint32_t id, size_t *length)) {
  if (id >= PLANE_SLOTS)
    return NULL;
  if (length != NULL)
    *length = TILE_PIXELS;
  return g_tiles[id];
}

void epic_profile_transaction(void) { ++g_epic.profile.transactions; }

void epic_profile_wait(uint32_t started) {
  g_epic.profile.wait_cycles += (uint32_t)(HAL_DBG_DWT_GetCycles() - started);
}

EPIC_FRAME_CODE(bool epic_rect_in_target(const pocket_epic_rect *rect)) {
  const epic_target *target = &g_epic.target;
  return rect->w > 0 && rect->h > 0 && rect->x < target->width && rect->y < target->height &&
         rect->w <= target->width - rect->x && rect->h <= target->height - rect->y;
}

static void wait_all(void) {
  epic_ring_wait(epic_ring_pushed());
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
    epic_ring_wait(epic_ring_pushed());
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
  if (texture == NULL || cmd->src.w == 0 || cmd->src.h == 0 || cmd->src.x >= texture->width || cmd->src.y >= texture->height ||
      cmd->src.w > texture->width - cmd->src.x || cmd->src.h > texture->height - cmd->src.y)
    return POCKET_STATUS_UNSUPPORTED;
  if (!epic_rotation_from_quad(&cmd->src, cmd->quad, EPIC_COORD_MAX, &rotation))
    return POCKET_STATUS_UNSUPPORTED;
  /* A turned stream needs a copy. */
  if (texture->format == POCKET_EPIC_EZIP && rotation.angle != 0 &&
      texture->copy_bytes > COPY_BYTES)
    return POCKET_STATUS_UNSUPPORTED;
  return POCKET_STATUS_OK;
}

/* ---- pocket_epic_ops ----------------------------------------------------- */

static int32_t caps(void *context, pocket_epic_caps *out) {
  pocket_sifli_epic *epic = context;
  if (epic != &g_epic || !epic->open || out == NULL || out->struct_size < sizeof(*out))
    return POCKET_STATUS_INVALID;
  *out = (pocket_epic_caps){
      .struct_size = sizeof(*out),
      .flags = POCKET_EPIC_FILL_OPAQUE | POCKET_EPIC_FILL_ALPHA | POCKET_EPIC_GRADIENT |
               POCKET_EPIC_A8_BLEND | POCKET_EPIC_BLIT | POCKET_EPIC_PORTABLE_TEXTURES |
               POCKET_EPIC_GRADIENT_CLIP | POCKET_EPIC_BLEND_IMAGE | POCKET_EPIC_BLIT_OFFSCREEN,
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
  /* VG Lite reads registered textures only: they are 64-byte aligned and
   * cache-clean from registration on. It mirrors through its matrix. */
  if (epic->vglite)
    out->flags |= POCKET_EPIC_BLIT_QUAD | POCKET_EPIC_BLIT_QUAD_SOLID | POCKET_EPIC_BLIT_MODULATE |
                  POCKET_EPIC_BLIT_MIRROR_Y;
  return POCKET_STATUS_OK;
}

/* FAILED when a drawing was given up since `acknowledge`. */
static int32_t status(void) {
  return epic_ring_failures() == g_epic.failures ? POCKET_STATUS_OK : POCKET_STATUS_FAILED;
}

/* A frame that lost drawings fails to its end; the next one starts clean. The jobs
 * that fill a copy may be among the lost ones. */
static void acknowledge(void) {
  if (status() != POCKET_STATUS_OK)
    forget_copies(NULL);
  g_epic.failures = epic_ring_failures();
}

static int32_t begin(void *context, uint64_t target, uint32_t width, uint32_t height) {
  pocket_sifli_epic *epic = context;
  if (epic != &g_epic || !epic->open || target == 0 || target > epic->framebuffer_count ||
      width != epic->width || height != epic->height)
    return POCKET_STATUS_INVALID;
  wait_all();
  acknowledge();
  epic->engine = ENGINE_NONE;
  epic->commands = 0;
  epic->target = (epic_target){
      .pixels = epic->framebuffers[target - 1u], .width = width, .height = height};
#if EPIC_HAS_VGLITE
  if (epic->vglite)
    epic_vglite_bind(&epic->target);
#endif
  return POCKET_STATUS_OK;
}

static int run(const pocket_epic_cmd *cmd) {
  switch (cmd->op) {
  case POCKET_EPIC_OP_BLIT:
    return run_blit(cmd, false);
  case POCKET_EPIC_OP_BLIT_QUAD:
    return run_blit(cmd, true);
  case POCKET_EPIC_OP_FENCE:
    wait_all();
    return EPIC_EXEC_OK;
  default:
    break;
  }
  switch_engine(ENGINE_EPIC);
  switch (cmd->op) {
  case POCKET_EPIC_OP_FILL:
  case POCKET_EPIC_OP_FILL_ALPHA:
    return epic_hw_fill(cmd);
  case POCKET_EPIC_OP_BLEND_A8:
  case POCKET_EPIC_OP_BLEND_IMAGE:
    return epic_hw_blend(cmd);
  case POCKET_EPIC_OP_GRADIENT:
    return epic_hw_gradient(cmd);
  case POCKET_EPIC_OP_BLIT_ROTATE:
    return can_blit_rotate(&g_epic, cmd) == POCKET_STATUS_OK ? epic_hw_blit(cmd)
                                                             : EPIC_EXEC_REJECT;
  case POCKET_EPIC_OP_TILE_OUT:
    return epic_hw_tile_out(cmd);
  case POCKET_EPIC_OP_TILE_IN:
    return epic_hw_tile_in(cmd);
  default:
    return EPIC_EXEC_REJECT;
  }
}

/* Run one command or put it in the ring. An error returns once every earlier
 * command has completed. */
static int32_t execute(const pocket_epic_cmd *cmd) {
  pocket_sifli_epic_profile *profile = &g_epic.profile;
  const uint64_t waited = profile->wait_cycles;
  const uint32_t started = HAL_DBG_DWT_GetCycles();
  const int result = status() == POCKET_STATUS_OK ? run(cmd) : EPIC_EXEC_ERROR;
  profile->submit_cycles += (uint32_t)(HAL_DBG_DWT_GetCycles() - started) -
                            (uint32_t)(profile->wait_cycles - waited);
  if (result == EPIC_EXEC_OK && status() == POCKET_STATUS_OK)
    return POCKET_STATUS_OK;
  wait_all();
  if (result != EPIC_EXEC_REJECT)
    return POCKET_STATUS_FAILED;
  ++profile->rejected;
  return POCKET_STATUS_UNSUPPORTED;
}

#ifdef POCKETJS_EPIC_QUEUE
/* The thread behind pocket_sifli_epic_after. It sleeps until the ring's
 * interrupt handler finds the last drawing before the oldest callback complete. */
#define CALLS 8u
#define CALL_STACK 5120u
#define CALL_PRIORITY (RT_MAIN_THREAD_PRIORITY - 2)

typedef struct {
  void (*call)(void *argument, int32_t status);
  void *argument;
  uint32_t jobs;     /* of the ring, submitted before the callback */
  uint32_t failures; /* reported before the callback */
} callback;

static struct {
  bool open;
  struct rt_thread thread;
  struct rt_semaphore posted, room;
  uint32_t head, tail;
  callback entries[CALLS];
} g_calls;
ALIGN(8) static uint8_t g_call_stack[CALL_STACK];

static void run_calls(void *context) {
  (void)context;
  for (;;) {
    rt_sem_take(&g_calls.posted, RT_WAITING_FOREVER);
    const callback *entry = &g_calls.entries[g_calls.tail++ % CALLS];
    epic_ring_await(entry->jobs);
    entry->call(entry->argument, epic_ring_failures() == entry->failures ? POCKET_STATUS_OK
                                                                        : POCKET_STATUS_FAILED);
    rt_sem_release(&g_calls.room);
  }
}

static bool calls_open(void) {
  memset(&g_calls, 0, sizeof(g_calls));
  rt_sem_init(&g_calls.posted, "epicq", 0, RT_IPC_FLAG_FIFO);
  rt_sem_init(&g_calls.room, "epicr", CALLS, RT_IPC_FLAG_FIFO);
  g_calls.open = rt_thread_init(&g_calls.thread, "epic", run_calls, NULL, g_call_stack,
                                sizeof(g_call_stack), CALL_PRIORITY, 10) == RT_EOK &&
                 rt_thread_startup(&g_calls.thread) == RT_EOK;
  return g_calls.open;
}

/* Every callback has returned when all the room is back. */
static void calls_close(void) {
  if (g_calls.open) {
    for (uint32_t i = 0; i < CALLS; ++i)
      rt_sem_take(&g_calls.room, RT_WAITING_FOREVER);
    rt_thread_detach(&g_calls.thread);
  }
  rt_sem_detach(&g_calls.posted);
  rt_sem_detach(&g_calls.room);
  g_calls.open = false;
}

int32_t pocket_sifli_epic_after(pocket_sifli_epic *epic,
                                void (*call)(void *argument, int32_t status), void *argument) {
  if (epic != &g_epic || !epic->open || call == NULL)
    return POCKET_STATUS_INVALID;
#if EPIC_HAS_VGLITE
  if (epic->engine == ENGINE_VGLITE)
    epic_vglite_wait();
#endif
  rt_sem_take(&g_calls.room, RT_WAITING_FOREVER);
  g_calls.entries[g_calls.head++ % CALLS] = (callback){
      .call = call, .argument = argument, .jobs = epic_ring_pushed(), .failures = epic->failures};
  rt_sem_release(&g_calls.posted);
  return POCKET_STATUS_OK;
}
#else
static bool calls_open(void) { return true; }
static void calls_close(void) {}
int32_t pocket_sifli_epic_after(pocket_sifli_epic *epic,
                                void (*call)(void *argument, int32_t status), void *argument) {
  (void)epic, (void)call, (void)argument;
  return POCKET_STATUS_UNSUPPORTED;
}
#endif

EPIC_FRAME_CODE(static int32_t submit(void *context, const pocket_epic_cmd *cmds, size_t count)) {
  pocket_sifli_epic *epic = context;
  if (epic != &g_epic || !epic->open || epic->target.pixels == NULL ||
      (cmds == NULL && count != 0))
    return POCKET_STATUS_INVALID;
  for (size_t index = 0; index < count; ++index) {
    ++epic->commands;
    const int32_t result = execute(&cmds[index]);
    if (result != POCKET_STATUS_OK)
      return result;
  }
  return POCKET_STATUS_OK;
}

static int32_t fence(void *context) {
  if (context != &g_epic || !g_epic.open)
    return POCKET_STATUS_INVALID;
  wait_all();
  return status();
}

static int32_t wait(void *context, uint32_t commands) {
  if (context != &g_epic || !g_epic.open)
    return POCKET_STATUS_INVALID;
#if EPIC_HAS_VGLITE
  /* VG Lite reports no single command, and EPIC's drained before it took over. */
  if (g_epic.engine == ENGINE_VGLITE)
    epic_vglite_wait();
#endif
  epic_ring_wait_command(commands);
  return status();
}

static int32_t end(void *context) {
  if (context != &g_epic || !g_epic.open)
    return POCKET_STATUS_INVALID;
  wait_all();
  const int32_t result = status();
  acknowledge();
  g_epic.engine = ENGINE_NONE;
  g_epic.target.pixels = NULL;
  return result;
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

#if EPIC_HAS_EZIP
static uint32_t big_endian(const uint8_t *bytes, uint32_t count) {
  uint32_t value = 0;
  while (count-- != 0)
    value = value << 8 | *bytes++;
  return value;
}

/* The format of the pixels an EZIP stream holds. False when its header (see
 * tools/build/sifli/ezip.ts) does not describe `texture` or this chip does not decode
 * it. VG Lite reads no stream, and a texture does not name the engine that draws it. */
static bool stream_layout(const pocket_epic_texture *texture, uint32_t *layout,
                          uint32_t *texel_bytes) {
  const uint8_t *header = texture->pixels;
  if (g_epic.vglite || texture->pixel_bytes < 24u || texture->width > 1024u ||
      texture->height > 1024u || big_endian(header, 4) != texture->pixel_bytes ||
      big_endian(header + 6, 2) > EZIP_WINDOW_MAX ||
      big_endian(header + 8, 2) != texture->width ||
      big_endian(header + 10, 2) != texture->height)
    return false;
  switch (header[4]) {
  case 0x42:
    *layout = POCKET_EPIC_RGB888;
    *texel_bytes = 3;
    break;
  case 0x46:
    *layout = POCKET_EPIC_BGRA8888;
    *texel_bytes = 4;
    break;
  case 0x48:
    *layout = POCKET_EPIC_RGB565;
    *texel_bytes = 2;
    break;
  case 0x4C: /* the matrix layer mixes ARGB8565 texels otherwise than BGRA8888 */
    *layout = EPIC_HAS_MATRIX ? POCKET_EPIC_BGRA8888 : EPIC_ARGB8565;
    *texel_bytes = EPIC_HAS_MATRIX ? 4 : 3;
    break;
  default:
    return false;
  }
  /* An image of one column or row has no neighbour that helps to repeat it (draw_image).
   * It takes at most 4 KB, so with a pool epic_hw_blit always gets a copy. */
  return (texture->width > 1u && texture->height > 1u) || EPIC_SRAM_TEXTURES != 0;
}
#endif

/* Whether every color of a BGRA palette is opaque. */
static bool palette_opaque(const uint8_t *palette) {
  uint32_t alpha = 255u;
  for (uint32_t i = 3; i < EPIC_PALETTE_BYTES; i += 4u)
    alpha &= palette[i];
  return alpha == 255u;
}

#ifdef POCKETJS_EPIC_BGR565
/* A registration owns its copy through the last submitted read. The previous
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
  uint32_t layout = texture->format;
  uint64_t copy_bytes = required;
#if EPIC_HAS_EZIP
  if (texture->kind == POCKET_EPIC_TEXTURE_NATIVE && texture->format == POCKET_EPIC_EZIP) {
    uint32_t texel_bytes;
    if (!stream_layout(texture, &layout, &texel_bytes))
      return POCKET_STATUS_UNSUPPORTED;
    bytes = 1; /* of the stream */
    required = texture->pixel_bytes;
    copy_bytes = (uint64_t)texture->width * texture->height * texel_bytes;
  }
#endif
  if (EPIC_HAS_MATRIX && palette) { /* the matrix layer reads no L8 */
    layout = POCKET_EPIC_BGRA8888;
    copy_bytes *= 4u;
  }
  /* The engines read memory, not the CPU cache, from 64-byte aligned rows. */
  if (bytes == 0 || (!convert && !stage_copy && ((uintptr_t)texture->pixels & 63u) != 0) ||
      (palette && (texture->palette == NULL || ((uintptr_t)texture->palette & 3u) != 0)))
    return POCKET_STATUS_UNSUPPORTED;
  if (required > texture->pixel_bytes)
    return POCKET_STATUS_INVALID;
  for (uint32_t index = 0; index < TEXTURE_SLOTS; ++index) {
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
    const bool opaque =
        native_rgb565 ||
        (texture->kind == POCKET_EPIC_TEXTURE_NATIVE &&
         (palette ? palette_opaque(texture->palette)
                  : layout == POCKET_EPIC_RGB565 || layout == POCKET_EPIC_RGB888));
    *slot = (epic_texture){
        .used = true,
        .kind = native_rgb565 ? POCKET_EPIC_TEXTURE_NATIVE : texture->kind,
        .format = native_rgb565 ? POCKET_EPIC_RGB565 : texture->format,
        .pixels = pixels,
        .pixel_bytes = (size_t)required,
        .palette = palette ? texture->palette : NULL,
        .width = texture->width,
        .height = texture->height,
        .opaque = opaque,
        .layout = native_rgb565 ? POCKET_EPIC_RGB565 : layout,
        .copy_bytes = copy_bytes < UINT32_MAX ? (uint32_t)copy_bytes : UINT32_MAX,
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
  if (epic != &g_epic || id == 0 || id > TEXTURE_SLOTS ||
      !epic->textures[id - 1u].used)
    return;
  wait_all();
  slot = &epic->textures[id - 1u];
  forget_copies(slot);
  if (slot->palette != NULL)
    epic_ring_forget_palette(slot->palette);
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
  epic_ring_open();
  if (!calls_open()) {
    calls_close();
    epic_ring_close();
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
      .wait = wait,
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
  wait_all();
  calls_close();
#ifdef POCKETJS_EPIC_BGR565
  for (uint32_t index = 0; index < TEXTURE_SLOTS; ++index)
    free_copy(epic, index);
#endif
#if EPIC_HAS_VGLITE
  if (epic->vglite)
    epic_vglite_close();
#endif
  epic_ring_close();
  forget_copies(NULL);
  memset(&g_epic, 0, sizeof(g_epic));
}
