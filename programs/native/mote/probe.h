#pragma once
#include "pocket_drivers.h"
#include <stdbool.h>
#include <stdio.h>

static uint32_t frame_hash(const uint16_t *image) {
  uint32_t hash = 2166136261u;
  for (unsigned i = 0; i < SIDE * SIDE; ++i)
    hash = (hash ^ image[i]) * 16777619u;
  return hash;
}
/* Read back the completed RGB565 buffer. Skip solid background blocks.
 * A rolling checksum covers all pixels, including those skipped. */
static void dump(const uint16_t *image, void (*emit)(const char *)) {
  static const char hex[] = "0123456789abcdef";
  uint32_t hash = frame_hash(image);
  char line[8 + 24 * 4 + 1];
  snprintf(line, sizeof(line), "RGB565 %u %04x\n", SIDE, image[0]);
  emit(line);
  for (unsigned at = 0; at < SIDE * SIDE; at += 24) {
    /* Keep the probe's 24-pixel records, even on a 466-wide panel. */
    if (at + 24 > SIDE * SIDE)
      at = SIDE * SIDE - 24;
    bool solid = true;
    for (int j = 0; j < 24; j++) {
      uint16_t v = image[at + j];
      solid &= v == image[0];
      for (int k = 0; k < 4; k++)
        line[7 + 4 * j + k] = hex[(v >> (12 - k * 4)) & 15];
    }
    if (!solid) {
      line[0] = 'P';
      for (int k = 0; k < 6; ++k)
        line[1 + k] = hex[(at >> (20 - k * 4)) & 15];
      line[103] = '\n';
      line[104] = 0;
      emit(line);
    }
  }
  snprintf(line, sizeof(line), "END %08x\n", (unsigned)hash);
  emit(line);
}

enum command { IDLE, BENCH, SNAP, TAP, DRAG, RESET_VIEW, STATUS };
/* Run each probe gesture through the same hit test as a panel contact. */
typedef struct {
  unsigned step;
  int command;
} probe_input;
static uint32_t classes(void *ctx) {
  (void)ctx;
  return POCKET_INPUT_CLASS_CONTACT;
}
static int32_t poll_probe(void *ctx, pocket_input_frame_builder *builder) {
  probe_input *input = ctx;
  bool down = input->command != IDLE;
  pocket_contact contact = {.struct_size = sizeof(contact),
                            .id = 1,
                            .x = SIDE / 2 + 32 * input->step,
                            .y = input->command == TAP ? SIDE / 2 + 115 : SIDE / 2 - 30};
  pocket_input_frame frame = {.struct_size = sizeof(frame),
                              .contacts = down ? &contact : NULL,
                              .contact_count = down ? 1 : 0};
  if (input->command != DRAG || ++input->step == 4)
    *input = (probe_input){0};
  return builder->append(builder->context, &frame);
}
static const pocket_input_source_v1 probe = {
    .struct_size = sizeof(probe), .classes = classes, .poll = poll_probe};
