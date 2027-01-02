/* Unit checks for the DSi host's portable code: the present copy against a plain
 * reference on random frames, the key and touch mapping through the input source,
 * the memory package source's bounds, and the bundle slot's empty state. */
#include <assert.h>
#include <pocket_drivers.h>
#include <pocket_runtime.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include "bundle.h"
#include "input_source.h"
#include "package_source.h"
#include "present.h"

#define WIDTH 256u
#define HEIGHT 192u
#define STRIDE (WIDTH * 4u)

/* The value a DS pixel gets from the frame's pixel: the reference every path must match. */
static uint16_t reference_pixel(const uint8_t *p) {
  return (uint16_t)((p[2] >> 3) | ((p[1] >> 3) << 5) | ((p[0] >> 3) << 10) | 0x8000u);
}

static int32_t clamp_i32(int32_t v, int32_t hi) { return v < 0 ? 0 : v > hi ? hi : v; }

/* Random frames: the screen holds the previous frame, the new frame differs only
 * inside the damage. After present, the screen must equal the new frame everywhere. */
static void check_present(unsigned seed_base, uint32_t width, uint32_t height, unsigned offset) {
  size_t stride = width * 4u;
  size_t frame_bytes = stride * height;
  uint8_t *previous = malloc(frame_bytes + 8), *next = malloc(frame_bytes + 8);
  uint16_t *screen = malloc(width * height * 2 + 8);
  uint16_t *expected = malloc(width * height * 2 + 8);
  assert(previous && next && screen && expected);
  uint8_t *previous_frame = previous + offset, *next_frame = next + offset;
  for (unsigned trial = 0; trial < 400; trial++) {
    srand(seed_base + trial);
    for (size_t i = 0; i < frame_bytes; i++) previous_frame[i] = (uint8_t)rand();
    for (size_t i = 0; i < width * height; i++) screen[i] = reference_pixel(previous_frame + i * 4);
    memcpy(next_frame, previous_frame, frame_bytes);
    int32_t rect[4] = {rand() % (int)(width + 20) - 10, rand() % (int)(height + 20) - 10,
      rand() % (int)(width + 20) - 10, rand() % (int)(height + 20) - 10};
    if (trial % 5 == 0) { rect[0] = 0; rect[1] = 0; rect[2] = (int32_t)width; rect[3] = (int32_t)height; }
    int32_t x0 = clamp_i32(rect[0], width), y0 = clamp_i32(rect[1], height);
    int32_t x1 = clamp_i32(rect[2], width), y1 = clamp_i32(rect[3], height);
    for (int32_t y = y0; y < y1; y++)
      for (int32_t x = x0; x < x1; x++)
        for (int c = 0; c < 4; c++) next_frame[((size_t)y * stride) + (size_t)x * 4 + c] = (uint8_t)rand();
    for (size_t i = 0; i < width * height; i++) expected[i] = reference_pixel(next_frame + i * 4);
    pocket_dsi_present(screen, next_frame, (uint32_t)stride, width, height, rect);
    for (size_t i = 0; i < width * height; i++) {
      if (screen[i] != expected[i]) {
        fprintf(stderr, "present %ux%u offset %u trial %u rect %d,%d,%d,%d: pixel %zu is %04x, want %04x\n",
          width, height, offset, trial, rect[0], rect[1], rect[2], rect[3], i, screen[i], expected[i]);
        abort();
      }
    }
  }
  free(previous); free(next); free(screen); free(expected);
}

static void check_present_edges(void) {
  /* Word-aligned, so the fast path is the one under test. */
  static uint8_t frame[WIDTH * HEIGHT * 4] __attribute__((aligned(4)));
  static uint16_t screen[WIDTH * HEIGHT] __attribute__((aligned(4)));
  memset(frame, 0xff, sizeof frame);
  memset(screen, 0, sizeof screen);
  /* An empty or inverted rectangle copies nothing. */
  int32_t empty[4] = {10, 10, 10, 50}, inverted[4] = {50, 50, 10, 10};
  pocket_dsi_present(screen, frame, STRIDE, WIDTH, HEIGHT, empty);
  pocket_dsi_present(screen, frame, STRIDE, WIDTH, HEIGHT, inverted);
  for (unsigned i = 0; i < WIDTH * HEIGHT; i++) assert(screen[i] == 0);
  /* A rectangle entirely off the frame copies nothing. */
  int32_t off[4] = {300, 300, 400, 400};
  pocket_dsi_present(screen, frame, STRIDE, WIDTH, HEIGHT, off);
  for (unsigned i = 0; i < WIDTH * HEIGHT; i++) assert(screen[i] == 0);
  /* A null screen, frame or rectangle is ignored. */
  pocket_dsi_present(NULL, frame, STRIDE, WIDTH, HEIGHT, empty);
  pocket_dsi_present(screen, NULL, STRIDE, WIDTH, HEIGHT, empty);
  pocket_dsi_present(screen, frame, STRIDE, WIDTH, HEIGHT, NULL);
  /* An odd left edge widens to whole words: column 2 is written too, with the
   * frame's own pixel, and nothing beyond the rectangle's right edge is. */
  int32_t odd[4] = {3, 5, 8, 9};
  pocket_dsi_present(screen, frame, STRIDE, WIDTH, HEIGHT, odd);
  assert(screen[5 * WIDTH + 3] == 0xffff && screen[5 * WIDTH + 2] == 0xffff);
  assert(screen[5 * WIDTH + 1] == 0 && screen[5 * WIDTH + 8] == 0 && screen[4 * WIDTH + 3] == 0);
}

static void check_keys(void) {
  struct { uint32_t key, button; } pairs[] = {
    {POCKET_DSI_KEY_A, POCKET_BUTTON_CIRCLE}, {POCKET_DSI_KEY_B, POCKET_BUTTON_CROSS},
    {POCKET_DSI_KEY_X, POCKET_BUTTON_TRIANGLE}, {POCKET_DSI_KEY_Y, POCKET_BUTTON_SQUARE},
    {POCKET_DSI_KEY_L, POCKET_BUTTON_LTRIGGER}, {POCKET_DSI_KEY_R, POCKET_BUTTON_RTRIGGER},
    {POCKET_DSI_KEY_START, POCKET_BUTTON_START}, {POCKET_DSI_KEY_SELECT, POCKET_BUTTON_SELECT},
    {POCKET_DSI_KEY_UP, POCKET_BUTTON_UP}, {POCKET_DSI_KEY_DOWN, POCKET_BUTTON_DOWN},
    {POCKET_DSI_KEY_LEFT, POCKET_BUTTON_LEFT}, {POCKET_DSI_KEY_RIGHT, POCKET_BUTTON_RIGHT},
  };
  uint32_t all = 0, all_buttons = 0;
  for (unsigned i = 0; i < sizeof pairs / sizeof pairs[0]; i++) {
    assert(pocket_dsi_buttons_from_keys(pairs[i].key) == pairs[i].button);
    all |= pairs[i].key;
    all_buttons |= pairs[i].button;
  }
  assert(pocket_dsi_buttons_from_keys(all) == all_buttons);
  /* Keys with no contract button (touch, and the unused bits) map to nothing. */
  assert(pocket_dsi_buttons_from_keys(POCKET_DSI_KEY_TOUCH) == 0);
  assert(pocket_dsi_buttons_from_keys(0xf000u) == 0);
  assert(pocket_dsi_buttons_from_keys(0) == 0);
}

static void check_touch(void) {
  assert(pocket_dsi_touch_pack(0, 0) == 0);
  assert(pocket_dsi_touch_pack(255, 191) == ((191u << 9) | 255u));
  assert(pocket_dsi_touch_pack(511, 511) == ((511u << 9) | 511u));
  /* Coordinates beyond nine bits are masked, not carried into each other. */
  assert(pocket_dsi_touch_pack(512, 0) == 0);
  assert(pocket_dsi_touch_pack(0x3ff, 0) == 0x1ff);
}

typedef struct {
  pocket_input_frame frame;
  pocket_axis_sample axes[4];
  pocket_contact contacts[8];
  unsigned calls;
} Captured;

static int32_t capture(void *context, const pocket_input_frame *frame) {
  Captured *c = context;
  c->calls++;
  c->frame = *frame;
  c->frame.axes = NULL;
  c->frame.contacts = NULL;
  return 0;
}

static void check_input_source(void) {
  const pocket_input_source_v1 *api = pocket_dsi_input_source_vtable();
  pocket_dsi_input_source input = {0};
  uint32_t touches[2] = {pocket_dsi_touch_pack(100, 50), pocket_dsi_touch_pack(7, 8)};
  pocket_dsi_input_source_set(&input, POCKET_BUTTON_CROSS | POCKET_BUTTON_DOWN, 0x8080, touches, 2, 0x8080);
  assert(input.buttons == (POCKET_BUTTON_CROSS | POCKET_BUTTON_DOWN));
  assert(input.contact_count == 2);
  assert(input.contacts[0].x == 100.0f && input.contacts[0].y == 50.0f);
  assert(input.contacts[1].x == 7.0f && input.contacts[1].y == 8.0f);
  for (unsigned i = 0; i < 4; i++) assert(input.axes[i].value == 128.0f);
  assert(api->classes(&input) == (POCKET_INPUT_CLASS_BUTTONS | POCKET_INPUT_CLASS_AXIS_ABSOLUTE | POCKET_INPUT_CLASS_CONTACT));
  /* More contacts than the source holds are truncated, not written past the array. */
  uint32_t many[12];
  for (unsigned i = 0; i < 12; i++) many[i] = pocket_dsi_touch_pack(i, i);
  pocket_dsi_input_source_set(&input, 0, 0x8080, many, 12, 0x8080);
  assert(input.contact_count == 8);
  pocket_dsi_input_source_set(&input, 0, 0x8080, NULL, 5, 0x8080);
  assert(input.contact_count == 0);
  /* The poll hands the frame to the builder as set. */
  pocket_dsi_input_source_set(&input, POCKET_BUTTON_START, 0x8080, touches, 1, 0x8080);
  Captured captured = {0};
  pocket_input_frame_builder builder = {sizeof builder, &captured, capture};
  assert(api->poll(&input, &builder) == 0 && captured.calls == 1);
  assert(captured.frame.buttons == POCKET_BUTTON_START);
}

static void check_memory_source(void) {
  const pocket_package_source_v1 *api = pocket_dsi_memory_source_vtable();
  uint8_t data[10];
  for (unsigned i = 0; i < 10; i++) data[i] = (uint8_t)(i + 1);
  pocket_dsi_memory_source source = {.bytes = data, .length = 10};
  size_t length = 0;
  assert(api->length(&source, &length) == POCKET_STATUS_OK && length == 10);
  uint8_t out[4];
  size_t read = 99;
  assert(api->range(&source, 2, out, sizeof out, &read) == POCKET_STATUS_OK && read == 4);
  assert(!memcmp(out, data + 2, 4));
  /* The last bytes come back short, and reading at the end returns none. */
  assert(api->range(&source, 8, out, sizeof out, &read) == POCKET_STATUS_OK && read == 2);
  assert(api->range(&source, 10, out, sizeof out, &read) == POCKET_STATUS_OK && read == 0);
  assert(api->range(&source, 11, out, sizeof out, &read) == POCKET_STATUS_INVALID);
  assert(api->range(&source, 0, out, 0, &read) == POCKET_STATUS_OK && read == 0);
  assert(api->range(&source, 0, NULL, 4, &read) == POCKET_STATUS_INVALID);
  assert(api->range(NULL, 0, out, sizeof out, &read) == POCKET_STATUS_INVALID);
  assert(api->length(NULL, &length) == POCKET_STATUS_INVALID);
}

static void check_bundle_slot(void) {
  /* The generic ROM's slot is empty in a build that never had a bundle packed. */
  const uint8_t *bytes = (const uint8_t *)1;
  size_t length = 7;
  assert(pocket_dsi_bundle_view(&bytes, &length) == 0);
  assert(!pocket_dsi_bundle_view(NULL, &length) && !pocket_dsi_bundle_view(&bytes, NULL));
}

int main(void) {
  check_present(1000, WIDTH, HEIGHT, 0);
  check_present(2000, WIDTH, HEIGHT, 1);   /* unaligned source: the per-pixel path */
  check_present(3000, 255, 40, 0);         /* odd width: the per-pixel path */
  check_present(4000, 64, 8, 2);
  check_present_edges();
  check_keys();
  check_touch();
  check_input_source();
  check_memory_source();
  check_bundle_slot();
  puts("DSi host units: present, keys, touch, input source, memory source and bundle slot passed");
  return 0;
}
