/* Multi-contact capacitive touch input over RT-Thread rt_touch (e.g. gt911).
 * The device rx_indicate callback runs in ISR context, latches a pending flag
 * and masks the touch IRQ; poll() drains the points in runner thread context
 * and re-enables the IRQ. */
#include <rtdevice.h>
#include <rthw.h>
#include <rtthread.h>
#include <string.h>

#include "pocket/aic.h"

#define MAX_CONTACTS 5u

typedef struct {
  bool active;
  float x, y;
} contact_slot;

struct pocket_aic_touch {
  rt_device_t device;
  struct rt_touch_info info;
  uint32_t scale, logical_width, logical_height;
  uint32_t max_points;
  volatile bool irq_pending;
  contact_slot slots[MAX_CONTACTS];
  bool cancelled[MAX_CONTACTS];
  struct rt_touch_data read_buf[MAX_CONTACTS];
};

static pocket_aic_touch *g_touch;

static rt_err_t rx_indicate(rt_device_t dev, rt_size_t size) {
  (void)size;
  pocket_aic_touch *d = g_touch;
  if (d != NULL) {
    d->irq_pending = true;
    (void)rt_device_control(dev, RT_TOUCH_CTRL_DISABLE_INT, RT_NULL);
  }
  return RT_EOK;
}

static float scale_coord(int16_t raw, uint32_t scale, uint32_t limit) {
  if (raw <= 0)
    return 0.0f;
  const uint32_t v = (uint32_t)raw / scale;
  return (float)(v < limit ? v : limit - 1u);
}

static void drain(pocket_aic_touch *d) {
  const rt_base_t level = rt_hw_interrupt_disable();
  const bool pending = d->irq_pending;
  d->irq_pending = false;
  rt_hw_interrupt_enable(level);
  if (!pending)
    return;

  memset(d->read_buf, 0, sizeof(d->read_buf));
  const rt_size_t got = rt_device_read(d->device, 0, d->read_buf, d->max_points);
  if (got > 0) {
    const uint32_t count = got < d->max_points ? (uint32_t)got : d->max_points;
    for (uint32_t i = 0; i < count; ++i) {
      const struct rt_touch_data *pt = &d->read_buf[i];
      const uint8_t ev = pt->event;
      if (ev != RT_TOUCH_EVENT_DOWN && ev != RT_TOUCH_EVENT_MOVE && ev != RT_TOUCH_EVENT_UP)
        continue;
      const uint32_t id = pt->track_id < MAX_CONTACTS ? (uint32_t)pt->track_id : i;
      if (id >= MAX_CONTACTS)
        continue;
      if (ev == RT_TOUCH_EVENT_UP) {
        d->slots[id].active = false;
      } else {
        d->slots[id].x = scale_coord(pt->x_coordinate, d->scale, d->logical_width);
        d->slots[id].y = scale_coord(pt->y_coordinate, d->scale, d->logical_height);
        d->slots[id].active = true;
      }
    }
  }
  (void)rt_device_control(d->device, RT_TOUCH_CTRL_ENABLE_INT, RT_NULL);
}

pocket_aic_touch *pocket_aic_touch_create(const pocket_aic_touch_config *c) {
  if (c == NULL || c->struct_size < sizeof(*c) || c->scale == 0u || c->logical_width == 0u ||
      c->logical_height == 0u || g_touch != NULL)
    return NULL;

  const char *name = c->device != NULL ? c->device : "gt911";
  rt_device_t dev = rt_device_find(name);
  if (dev == RT_NULL) {
    rt_kprintf("[PocketJS] touch: device '%s' not found\n", name);
    return NULL;
  }
  if (rt_device_open(dev, RT_DEVICE_FLAG_INT_RX) != RT_EOK) {
    rt_kprintf("[PocketJS] touch: failed to open '%s'\n", name);
    return NULL;
  }

  pocket_aic_touch *d = rt_calloc(1, sizeof(*d));
  if (d == NULL) {
    rt_device_close(dev);
    return NULL;
  }
  d->device = dev;
  d->scale = c->scale;
  d->logical_width = c->logical_width;
  d->logical_height = c->logical_height;
  d->irq_pending = false;

  memset(&d->info, 0, sizeof(d->info));
  (void)rt_device_control(dev, RT_TOUCH_CTRL_GET_INFO, &d->info);
  d->max_points = d->info.point_num > 0 && d->info.point_num <= MAX_CONTACTS
                      ? (uint32_t)d->info.point_num
                      : MAX_CONTACTS;

  g_touch = d;
  rt_device_set_rx_indicate(dev, rx_indicate);
  rt_kprintf("[PocketJS] touch: '%s' ready (%ux%u, points=%u, scale=%u)\n",
             name, (unsigned)d->info.range_x, (unsigned)d->info.range_y,
             (unsigned)d->max_points, (unsigned)d->scale);
  return d;
}

static uint32_t classes(void *context) {
  (void)context;
  return POCKET_INPUT_CLASS_CONTACT;
}

static int32_t poll(void *context, pocket_input_frame_builder *builder) {
  pocket_aic_touch *d = context;
  if (d == NULL || builder == NULL || builder->struct_size < sizeof(*builder) ||
      builder->append == NULL)
    return POCKET_STATUS_INVALID;

  drain(d);

  pocket_contact contacts[MAX_CONTACTS];
  pocket_cancelled_contact cancelled[MAX_CONTACTS];
  size_t contact_count = 0u;
  size_t cancelled_count = 0u;

  for (uint32_t i = 0; i < MAX_CONTACTS; ++i) {
    if (d->cancelled[i]) {
      cancelled[cancelled_count++] = (pocket_cancelled_contact){
          .struct_size = sizeof(cancelled[0]),
          .surface = 0u,
          .id = i,
      };
    } else if (d->slots[i].active) {
      contacts[contact_count++] = (pocket_contact){
          .struct_size = sizeof(contacts[0]),
          .surface = 0u,
          .id = i,
          .x = d->slots[i].x,
          .y = d->slots[i].y,
      };
    }
  }

  const pocket_input_frame frame = {
      .struct_size = sizeof(frame),
      .contacts = contact_count > 0u ? contacts : NULL,
      .contact_count = contact_count,
      .cancelled = cancelled_count > 0u ? cancelled : NULL,
      .cancelled_count = cancelled_count,
  };
  const int32_t result = builder->append(builder->context, &frame);
  if (result == POCKET_STATUS_OK)
    memset(d->cancelled, 0, sizeof(d->cancelled));
  return result;
}

static const pocket_input_source_v1 VTABLE = {
    .struct_size = sizeof(VTABLE),
    .classes = classes,
    .poll = poll,
};

const pocket_input_source_v1 *pocket_aic_touch_vtable(void) { return &VTABLE; }

void pocket_aic_touch_cancel(pocket_aic_touch *d) {
  if (d == NULL)
    return;
  drain(d);
  for (uint32_t i = 0; i < MAX_CONTACTS; ++i) {
    if (d->slots[i].active) {
      d->cancelled[i] = true;
      d->slots[i].active = false;
    }
  }
}

void pocket_aic_touch_destroy(pocket_aic_touch *d) {
  if (d == NULL)
    return;
  (void)rt_device_control(d->device, RT_TOUCH_CTRL_DISABLE_INT, RT_NULL);
  rt_device_set_rx_indicate(d->device, RT_NULL);
  rt_device_close(d->device);
  if (g_touch == d)
    g_touch = NULL;
  rt_free(d);
}
