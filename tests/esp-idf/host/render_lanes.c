/* Host multi-threaded test of pocket_render_lanes (and pocketjs/esp32s3_lanes.h).
 * Exercises direct dual-lane band stealing, partial multi-rect damage
 * preservation, single-band caller-only fast path, and pipelined submission
 * retirement. */
#include "esp_heap_caps.h"
#include "freertos/FreeRTOS.h"
#include "freertos/semphr.h"
#include "freertos/task.h"
#include "pocket/render_lanes.h"
#include "pocket_spec.h"
#include "pocketjs/esp32s3_lanes.h"

#include <assert.h>
#include <pthread.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

extern long pocketjs_test_heap_fail_after;

/* ---------------------------- semaphores -------------------------------- */
struct pocket_test_semaphore {
  pthread_mutex_t lock;
  pthread_cond_t cond;
  bool given;
  unsigned gives;
};

static unsigned total_semaphore_gives;

SemaphoreHandle_t xSemaphoreCreateBinary(void) {
  SemaphoreHandle_t s = calloc(1, sizeof(*s));
  assert(s);
  pthread_mutex_init(&s->lock, NULL);
  pthread_cond_init(&s->cond, NULL);
  return s;
}

void vSemaphoreDelete(SemaphoreHandle_t s) {
  pthread_cond_destroy(&s->cond);
  pthread_mutex_destroy(&s->lock);
  free(s);
}

BaseType_t xSemaphoreGive(SemaphoreHandle_t s) {
  pthread_mutex_lock(&s->lock);
  s->given = true;
  s->gives++;
  total_semaphore_gives++;
  pthread_cond_signal(&s->cond);
  pthread_mutex_unlock(&s->lock);
  return pdTRUE;
}

BaseType_t xSemaphoreGiveFromISR(SemaphoreHandle_t s, BaseType_t *woken) {
  if (woken)
    *woken = pdFALSE;
  return xSemaphoreGive(s);
}

BaseType_t xSemaphoreTake(SemaphoreHandle_t s, TickType_t ticks) {
  assert(ticks == portMAX_DELAY);
  pthread_mutex_lock(&s->lock);
  while (!s->given)
    pthread_cond_wait(&s->cond, &s->lock);
  s->given = false;
  pthread_mutex_unlock(&s->lock);
  return pdTRUE;
}

/* ------------------------------ tasks ----------------------------------- */
struct pocket_test_task {
  pthread_t thread;
  void (*entry)(void *);
  void *context;
};

static struct pocket_test_task *last_task;

static void *run_task(void *argument) {
  struct pocket_test_task *t = argument;
  t->entry(t->context);
  return NULL;
}

BaseType_t xTaskCreatePinnedToCore(void (*entry)(void *), const char *name,
                                   uint32_t stack, void *context,
                                   UBaseType_t priority, TaskHandle_t *out,
                                   BaseType_t core) {
  (void)core;
  assert(entry && name && stack >= 4096U && priority > 0U && out);
  struct pocket_test_task *t = calloc(1, sizeof(*t));
  assert(t);
  t->entry = entry;
  t->context = context;
  if (pthread_create(&t->thread, NULL, run_task, t) != 0) {
    free(t);
    return pdFALSE;
  }
  *out = t;
  last_task = t;
  return pdPASS;
}

void vTaskDelete(TaskHandle_t handle) {
  assert(!handle);
  pthread_exit(NULL);
}

UBaseType_t uxTaskPriorityGet(TaskHandle_t handle) {
  assert(!handle);
  return 5U;
}

static void join_last_helper(void) {
  if (last_task) {
    pthread_join(last_task->thread, NULL);
    free(last_task);
    last_task = NULL;
  }
}

/* ---------------------------- test scene -------------------------------- */
enum {
  W = 160,
  H = 140,
  STRIDE = W * 2 + 4, /* padded stride to exercise non-tight row pitch */
  TEX_W = 16,
  TEX_H = 16,
};

static uint16_t tex4444[TEX_W * TEX_H];

static void init_texture(void) {
  for (unsigned y = 0; y < TEX_H; y++) {
    for (unsigned x = 0; x < TEX_W; x++) {
      const unsigned r = (x * 15U) / (TEX_W - 1U);
      const unsigned g = (y * 15U) / (TEX_H - 1U);
      const unsigned b = ((x ^ y) & 15U);
      /* Mix opaque interior and translucent border like Live2D parts. */
      const unsigned a =
          (x == 0 || y == 0 || x == TEX_W - 1 || y == TEX_H - 1) ? 7U : 15U;
      tex4444[y * TEX_W + x] =
          (uint16_t)((r << 12) | (g << 8) | (b << 4) | a);
    }
  }
}

static int32_t lookup_texture(const void *context, int32_t handle,
                              pocket_texture_view *out) {
  (void)context;
  if (handle != 1 || !out || out->struct_size < sizeof(*out))
    return POCKET_STATUS_INVALID;
  *out = (pocket_texture_view){
      .struct_size = sizeof(*out),
      .pixels = (const uint8_t *)tex4444,
      .byte_length = sizeof(tex4444),
      .width = TEX_W,
      .height = TEX_H,
      .psm = 2U, /* PSM_4444 */
      .palette = NULL,
      .palette_byte_length = 0,
      .revision = 1,
      .linear = 0,
  };
  return POCKET_STATUS_OK;
}

static uint32_t pack_xy(int16_t x, int16_t y) {
  return ((uint32_t)(uint16_t)x) | (((uint32_t)(uint16_t)y) << 16);
}

static uint32_t f32_bits(float v) {
  uint32_t b;
  memcpy(&b, &v, sizeof(b));
  return b;
}

static size_t build_draw_list(uint32_t *words) {
  size_t n = 0;
  /* Opaque background card */
  words[n++] = POCKET_DRAW_OP_RECT;
  words[n++] = pack_xy(6, 4);
  words[n++] = pack_xy(148, 130);
  words[n++] = 0xff283848U;

  /* Translucent overlay bars spanning multiple 16-row bands */
  words[n++] = POCKET_DRAW_OP_RECT;
  words[n++] = pack_xy(14, 12);
  words[n++] = pack_xy(132, 110);
  words[n++] = 0x8833aaeeU;

  /* Mesh of RGBA4444 textured triangles across all bands */
  for (int row = 0; row < 4; row++) {
    for (int col = 0; col < 4; col++) {
      const int16_t x0 = (int16_t)(12 + col * 34);
      const int16_t y0 = (int16_t)(10 + row * 30);
      const int16_t x1 = (int16_t)(x0 + 32);
      const int16_t y1 = (int16_t)(y0 + 28);

      words[n++] = POCKET_DRAW_OP_TEX_TRI;
      words[n++] = 1U;
      words[n++] = pack_xy(x0, y0);
      words[n++] = f32_bits(0.0f);
      words[n++] = f32_bits(0.0f);
      words[n++] = pack_xy(x1, y0);
      words[n++] = f32_bits(1.0f);
      words[n++] = f32_bits(0.0f);
      words[n++] = pack_xy(x1, y1);
      words[n++] = f32_bits(1.0f);
      words[n++] = f32_bits(1.0f);
      words[n++] = 0xffffffffU;

      words[n++] = POCKET_DRAW_OP_TEX_TRI;
      words[n++] = 1U;
      words[n++] = pack_xy(x0, y0);
      words[n++] = f32_bits(0.0f);
      words[n++] = f32_bits(0.0f);
      words[n++] = pack_xy(x1, y1);
      words[n++] = f32_bits(1.0f);
      words[n++] = f32_bits(1.0f);
      words[n++] = pack_xy(x0, y1);
      words[n++] = f32_bits(0.0f);
      words[n++] = f32_bits(1.0f);
      words[n++] = 0xd0ffe0c0U;
    }
  }
  return n;
}

typedef struct {
  pocket_surface *surface;
  const pocket_render_resources *resources;
  pocket_rect clip_rect;
} ref_visit_ctx_t;

static int32_t ref_visit_op(void *opaque, const pocket_draw_op *op) {
  ref_visit_ctx_t *ctx = opaque;
  pocket_logical_clip clipped = {
      .struct_size = sizeof(clipped),
      .x0 = (int32_t)ctx->clip_rect.x,
      .y0 = (int32_t)ctx->clip_rect.y,
      .x1 = (int32_t)(ctx->clip_rect.x + ctx->clip_rect.width),
      .y1 = (int32_t)(ctx->clip_rect.y + ctx->clip_rect.height),
  };
  if (op->clip) {
    if (op->clip->x0 > clipped.x0)
      clipped.x0 = op->clip->x0;
    if (op->clip->y0 > clipped.y0)
      clipped.y0 = op->clip->y0;
    if (op->clip->x1 < clipped.x1)
      clipped.x1 = op->clip->x1;
    if (op->clip->y1 < clipped.y1)
      clipped.y1 = op->clip->y1;
  }
  if (clipped.x0 >= clipped.x1 || clipped.y0 >= clipped.y1)
    return POCKET_STATUS_OK;
  pocket_draw_op sub = *op;
  sub.clip = &clipped;
  return pocket_raster_draw_op(ctx->surface, &sub, ctx->resources);
}

static void render_reference(uint8_t *buf, size_t buf_len,
                             const pocket_draw_list *list,
                             const pocket_render_resources *res,
                             const pocket_rect *damage, size_t damage_count) {
  const pocket_rect full = {
      .struct_size = sizeof(full), .x = 0, .y = 0, .width = W, .height = H};
  pocket_surface surf = {
      .struct_size = sizeof(surf),
      .pixels = buf,
      .byte_length = buf_len,
      .stride_bytes = STRIDE,
      .pixel_format = POCKET_PIXEL_FORMAT_RGB565,
      .region = &full,
  };
  const pocket_rect *rects = damage_count ? damage : &full;
  const size_t count = damage_count ? damage_count : 1U;
  for (size_t i = 0; i < count; i++) {
    pocket_rect r = rects[i];
    if (r.x >= W || r.y >= H)
      continue;
    if (r.x + r.width > W)
      r.width = W - r.x;
    if (r.y + r.height > H)
      r.height = H - r.y;
    for (uint32_t y = r.y; y < r.y + r.height; y++) {
      memset(buf + (size_t)y * STRIDE + (size_t)r.x * 2U, 0,
             (size_t)r.width * 2U);
    }
    ref_visit_ctx_t ctx = {.surface = &surf, .resources = res, .clip_rect = r};
    const int32_t st = pocket_draw_list_visit(list, res, 1U, ref_visit_op, &ctx);
    assert(st == POCKET_STATUS_OK);
  }
}

static void fill_canary(uint8_t *buf, size_t len) {
  for (size_t i = 0; i < len; i++)
    buf[i] = (uint8_t)((i * 97U + 0x3dU) & 0xffU);
}

static void test_validation_and_oom(void) {
  pocket_render_lanes_t *lanes = NULL;
  pocket_render_lanes_config_t cfg;
  pocket_render_lanes_config_defaults(&cfg);

  assert(pocket_render_lanes_create(NULL, &lanes) == ESP_ERR_INVALID_ARG);
  assert(pocket_render_lanes_create(&cfg, NULL) == ESP_ERR_INVALID_ARG);

  cfg.struct_size = sizeof(cfg) - 1U;
  assert(pocket_render_lanes_create(&cfg, &lanes) == ESP_ERR_INVALID_ARG);

  pocket_render_lanes_config_defaults(&cfg);
  cfg.band_rows = 17U;
  assert(pocket_render_lanes_create(&cfg, &lanes) == ESP_ERR_INVALID_ARG);

  pocket_render_lanes_config_defaults(&cfg);
  cfg.scale = 5U;
  assert(pocket_render_lanes_create(&cfg, &lanes) == ESP_ERR_INVALID_ARG);

  pocket_render_lanes_config_defaults(&cfg);
  pocketjs_test_heap_fail_after = 0;
  assert(pocket_render_lanes_create(&cfg, &lanes) == ESP_ERR_NO_MEM);
  assert(lanes == NULL);
  pocketjs_test_heap_fail_after = -1;
}

static void test_dual_lane_parity(uint32_t band_rows) {
  uint32_t words[512];
  const size_t word_count = build_draw_list(words);
  const pocket_draw_list list = {
      .struct_size = sizeof(list),
      .version = POCKET_DRAW_LIST_VERSION,
      .words = words,
      .word_count = word_count,
  };
  const pocket_render_resources res = {
      .struct_size = sizeof(res),
      .context = NULL,
      .viewport_width = (float)W,
      .viewport_height = (float)H,
      .raster_revision = 1,
      .texture = lookup_texture,
  };
  const pocket_rect region = {
      .struct_size = sizeof(region), .x = 0, .y = 0, .width = W, .height = H};

  pocketjs_esp32s3_lanes_config_t cfg;
  pocketjs_esp32s3_lanes_config_defaults(&cfg);
  cfg.band_rows = band_rows;

  pocketjs_esp32s3_lanes_t *lanes = NULL;
  assert(pocketjs_esp32s3_lanes_create(&cfg, &lanes) == ESP_OK);
  assert(lanes != NULL);
  const pocket_renderer_v1 *vtable = pocketjs_esp32s3_lanes_vtable();

  pocket_renderer_descriptor desc = {.struct_size = sizeof(desc)};
  assert(vtable->descriptor(lanes, &desc) == POCKET_STATUS_OK);
  assert(desc.pixel_format_count == 3U);
  assert(desc.synchronization == POCKET_SYNC_IMMEDIATE);

  const size_t buf_len = (size_t)STRIDE * H;
  uint8_t *expected = malloc(buf_len);
  uint8_t *actual = malloc(buf_len);
  assert(expected && actual);

  /* 1. Full-frame dual-core render + pipelined 2-submission retirement */
  fill_canary(expected, buf_len);
  fill_canary(actual, buf_len);
  render_reference(expected, buf_len, &list, &res, NULL, 0U);

  pocket_surface surf = {
      .struct_size = sizeof(surf),
      .pixels = actual,
      .byte_length = buf_len,
      .stride_bytes = STRIDE,
      .pixel_format = POCKET_PIXEL_FORMAT_RGB565,
      .region = &region,
  };
  pocket_target target = {
      .struct_size = sizeof(target),
      .kind = POCKET_TARGET_CPU_VISIBLE,
      .pixel_format = POCKET_PIXEL_FORMAT_RGB565,
      .region = &region,
      .surface = &surf,
  };
  pocket_frame_input frame = {
      .struct_size = sizeof(frame),
      .list = &list,
      .resources = &res,
      .target = &target,
      .damage = NULL,
      .damage_count = 0U,
  };

  uint64_t sub1 = 0, sub2 = 0;
  assert(vtable->render(lanes, &frame, &sub1) == POCKET_STATUS_OK);
  assert(memcmp(actual, expected, buf_len) == 0);

  /* 2. Partial multi-rect damage: preserves untouched background bytes */
  fill_canary(expected, buf_len);
  fill_canary(actual, buf_len);
  const pocket_rect damage[2] = {
      {.struct_size = sizeof(pocket_rect),
       .x = 18,
       .y = 10,
       .width = 55,
       .height = 62},
      {.struct_size = sizeof(pocket_rect),
       .x = 92,
       .y = 54,
       .width = 50,
       .height = 70},
  };
  render_reference(expected, buf_len, &list, &res, damage, 2U);
  frame.damage = damage;
  frame.damage_count = 2U;
  assert(vtable->render(lanes, &frame, &sub2) == POCKET_STATUS_OK);
  assert(memcmp(actual, expected, buf_len) == 0);

  /* Verify both pipelined submissions remain waitable until retired */
  assert(vtable->wait(lanes, sub1) == POCKET_STATUS_OK);
  assert(vtable->wait(lanes, sub2) == POCKET_STATUS_OK);
  vtable->retire(lanes, sub1);
  assert(vtable->wait(lanes, sub1) == POCKET_STATUS_INVALID);
  assert(vtable->wait(lanes, sub2) == POCKET_STATUS_OK);
  vtable->retire(lanes, sub2);
  assert(vtable->wait(lanes, sub2) == POCKET_STATUS_INVALID);

  /* 3. Single-band fast path must not wake helper_task */
  const pocket_rect tiny_damage = {
      .struct_size = sizeof(pocket_rect),
      .x = 20,
      .y = 18,
      .width = 24,
      .height = 8,
  };
  fill_canary(expected, buf_len);
  fill_canary(actual, buf_len);
  render_reference(expected, buf_len, &list, &res, &tiny_damage, 1U);
  frame.damage = &tiny_damage;
  frame.damage_count = 1U;
  const unsigned gives_before = total_semaphore_gives;
  uint64_t sub3 = 0;
  assert(vtable->render(lanes, &frame, &sub3) == POCKET_STATUS_OK);
  assert(total_semaphore_gives == gives_before);
  assert(memcmp(actual, expected, buf_len) == 0);
  vtable->retire(lanes, sub3);

  pocketjs_esp32s3_lanes_shrink_to_fit(lanes);
  pocketjs_esp32s3_lanes_destroy(lanes);
  join_last_helper();

  free(expected);
  free(actual);
}

int main(void) {
  init_texture();
  test_validation_and_oom();
  test_dual_lane_parity(16U);
  test_dual_lane_parity(32U);
  return 0;
}
