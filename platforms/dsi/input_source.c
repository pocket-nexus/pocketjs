/* The DS's keys and touch panel as the runtime's input source. This file is
 * portable C: the device reads keysHeld() and touchRead() (input.c), and the
 * host tests drive the same mapping with plain integers. */
#include "input_source.h"
#include <pocket_drivers.h>
#include <stdbool.h>

static const struct {
  uint32_t key;
  uint32_t button;
} KEY_MAP[] = {
  {POCKET_DSI_KEY_A, POCKET_BUTTON_CIRCLE},
  {POCKET_DSI_KEY_B, POCKET_BUTTON_CROSS},
  {POCKET_DSI_KEY_X, POCKET_BUTTON_TRIANGLE},
  {POCKET_DSI_KEY_Y, POCKET_BUTTON_SQUARE},
  {POCKET_DSI_KEY_L, POCKET_BUTTON_LTRIGGER},
  {POCKET_DSI_KEY_R, POCKET_BUTTON_RTRIGGER},
  {POCKET_DSI_KEY_START, POCKET_BUTTON_START},
  {POCKET_DSI_KEY_SELECT, POCKET_BUTTON_SELECT},
  {POCKET_DSI_KEY_UP, POCKET_BUTTON_UP},
  {POCKET_DSI_KEY_DOWN, POCKET_BUTTON_DOWN},
  {POCKET_DSI_KEY_LEFT, POCKET_BUTTON_LEFT},
  {POCKET_DSI_KEY_RIGHT, POCKET_BUTTON_RIGHT},
};

uint32_t pocket_dsi_buttons_from_keys(uint32_t keys) {
  uint32_t buttons = 0;
  for (size_t i = 0; i < sizeof KEY_MAP / sizeof KEY_MAP[0]; i++)
    if (keys & KEY_MAP[i].key) buttons |= KEY_MAP[i].button;
  return buttons;
}

uint32_t pocket_dsi_touch_pack(uint32_t x, uint32_t y) {
  return ((y & POCKET_DSI_TOUCH_MAX) << 9) | (x & POCKET_DSI_TOUCH_MAX);
}

void pocket_dsi_input_source_set(pocket_dsi_input_source *input,
  uint32_t buttons, uint32_t analog, const uint32_t *touches,
  size_t count, uint32_t right) {
  input->buttons = buttons;
  uint32_t sticks[2] = {analog, right};
  for (unsigned i = 0; i < 4; i++)
    input->axes[i] = (pocket_axis_sample){sizeof input->axes[i], i,
      (float)((sticks[i / 2] >> ((i & 1) ? 0 : 8)) & 255)};
  input->contact_count = touches ? (count < 8 ? count : 8) : 0;
  for (size_t i = 0; i < input->contact_count; i++) {
    uint32_t word = touches[i];
    bool wide = (word >> 31) != 0;
    input->contacts[i] = (pocket_contact){sizeof input->contacts[i], 1,
      (word >> (wide ? 20 : 18)) & 255,
      (float)(word & (wide ? 1023 : 511)),
      (float)((word >> (wide ? 10 : 9)) & (wide ? 1023 : 511)),
      (word >> 30) & 1};
  }
}

static uint32_t classes(void *context) {
  (void)context;
  return POCKET_INPUT_CLASS_BUTTONS | POCKET_INPUT_CLASS_AXIS_ABSOLUTE |
    POCKET_INPUT_CLASS_CONTACT;
}

static int32_t poll(void *context, pocket_input_frame_builder *builder) {
  pocket_dsi_input_source *input = context;
  pocket_input_frame frame = {.struct_size = sizeof frame,
    .buttons = input->buttons, .axes = input->axes, .axis_count = 4,
    .contacts = input->contacts, .contact_count = input->contact_count};
  return builder->append(builder->context, &frame);
}

const pocket_input_source_v1 *pocket_dsi_input_source_vtable(void) {
  static const pocket_input_source_v1 api = {sizeof api, classes, poll};
  return &api;
}
