/* Optional capacitive touch input source over HPM6800 EVK I2C0.
 * Active when compiled with CONFIG_HPM_TOUCH=1; otherwise returns NULL on create. */
#include <string.h>

#include "FreeRTOS.h"
#include "pocket/hpm.h"

#if defined(CONFIG_HPM_TOUCH) && CONFIG_HPM_TOUCH
#include "board.h"
#include "hpm_touch.h"

struct pocket_hpm_touch {
  uint32_t panel_w;
  uint32_t panel_h;
  uint32_t logical_w;
  uint32_t logical_h;
  bool down;
  float last_x;
  float last_y;
};

pocket_hpm_touch *pocket_hpm_touch_create(const pocket_hpm_touch_config *c) {
  if (c == NULL || c->struct_size < sizeof(*c) || c->panel_width == 0u ||
      c->panel_height == 0u || c->logical_width == 0u || c->logical_height == 0u)
    return NULL;
  board_init_cap_touch();
  if (touch_init(BOARD_CAP_I2C_BASE) != status_success)
    return NULL;
  pocket_hpm_touch *t = pvPortMalloc(sizeof(*t));
  if (t == NULL)
    return NULL;
  memset(t, 0, sizeof(*t));
  t->panel_w = c->panel_width;
  t->panel_h = c->panel_height;
  t->logical_w = c->logical_width;
  t->logical_h = c->logical_height;
  return t;
}

static uint32_t classes(void *context) {
  (void)context;
  return POCKET_INPUT_CLASS_POINTER;
}

static int32_t poll(void *context, pocket_input_frame_builder *builder) {
  pocket_hpm_touch *t = context;
  if (t == NULL || builder == NULL || builder->struct_size < sizeof(*builder) ||
      builder->append == NULL)
    return POCKET_STATUS_INVALID;

  touch_point_t points[HPM_TOUCH_MAX_POINTS];
  uint8_t num = 0u;
  if (touch_get_data(points, &num) == status_success && num > 0u) {
    t->down = true;
    t->last_x = (float)points[0].x * (float)t->logical_w / (float)t->panel_w;
    t->last_y = (float)points[0].y * (float)t->logical_h / (float)t->panel_h;
  } else {
    t->down = false;
  }

  pocket_pointer ptr = {
      .struct_size = sizeof(ptr),
      .x = t->last_x,
      .y = t->last_y,
      .pressed = t->down ? 1u : 0u,
  };
  pocket_input_frame frame = {
      .struct_size = sizeof(frame),
      .pointer = &ptr,
  };
  return builder->append(builder->context, &frame);
}

static const pocket_input_source_v1 VTABLE = {
    .struct_size = sizeof(VTABLE),
    .classes = classes,
    .poll = poll,
};

const pocket_input_source_v1 *pocket_hpm_touch_vtable(void) { return &VTABLE; }

void pocket_hpm_touch_destroy(pocket_hpm_touch *touch) {
  if (touch != NULL)
    vPortFree(touch);
}

#else

pocket_hpm_touch *pocket_hpm_touch_create(const pocket_hpm_touch_config *config) {
  (void)config;
  return NULL;
}

const pocket_input_source_v1 *pocket_hpm_touch_vtable(void) { return NULL; }

void pocket_hpm_touch_destroy(pocket_hpm_touch *touch) { (void)touch; }

#endif
