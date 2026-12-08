/* Onboard GPIO keys (KEY1/KEY2 on HPM6800 EVK) + optional UART0 key injection. */
#include <string.h>

#include "FreeRTOS.h"

#include "board.h"
#include "hpm_gpio_drv.h"
#include "hpm_uart_drv.h"
#include "pocket/hpm.h"

#define MAX_KEYS 16u

struct pocket_hpm_keys {
  pocket_hpm_key keys[MAX_KEYS];
  size_t count;
  uint64_t debounce_us;
  uint64_t since_us;
  uint32_t candidate;
  uint32_t stable;
  bool enable_uart;
  uint64_t uart_hold_us;
  uint32_t uart_buttons;
  uint64_t uart_until_us;
  uint8_t esc_state;
  void (*on_uart_command)(uint8_t ch, void *user);
  void *user;
};

static uint32_t map_uart_char(pocket_hpm_keys *d, uint8_t ch) {
  if (d->esc_state == 1u) {
    d->esc_state = (ch == '[') ? 2u : 0u;
    return 0u;
  }
  if (d->esc_state == 2u) {
    d->esc_state = 0u;
    switch (ch) {
    case 'A':
      return POCKET_BUTTON_UP;
    case 'B':
      return POCKET_BUTTON_DOWN;
    case 'C':
      return POCKET_BUTTON_RIGHT;
    case 'D':
      return POCKET_BUTTON_LEFT;
    default:
      return 0u;
    }
  }
  switch (ch) {
  case 0x1Bu: /* ESC or ANSI arrow prefix */
    d->esc_state = 1u;
    return POCKET_BUTTON_CIRCLE;
  case 'w':
  case 'W':
    return POCKET_BUTTON_UP;
  case 's':
  case 'S':
    return POCKET_BUTTON_DOWN;
  case 'a':
  case 'A':
    return POCKET_BUTTON_LEFT;
  case 'd':
  case 'D':
    return POCKET_BUTTON_RIGHT;
  case '\r':
  case '\n':
  case ' ':
  case 'z':
  case 'Z':
    return POCKET_BUTTON_CROSS;
  case 'x':
  case 'X':
    return POCKET_BUTTON_CIRCLE;
  case 'q':
  case 'Q':
    return POCKET_BUTTON_LTRIGGER;
  case 'e':
  case 'E':
    return POCKET_BUTTON_RTRIGGER;
  case '\t':
    return POCKET_BUTTON_SELECT;
  default:
    if (d->on_uart_command != NULL)
      d->on_uart_command(ch, d->user);
    return 0u;
  }
}

pocket_hpm_keys *pocket_hpm_keys_create(const pocket_hpm_keys_config *c) {
  if (c == NULL || c->struct_size < sizeof(*c) || c->key_count > MAX_KEYS ||
      (c->key_count != 0u && c->keys == NULL))
    return NULL;
  for (size_t i = 0; i < c->key_count; ++i) {
    if (c->keys[i].buttons == 0u)
      return NULL;
  }

  pocket_hpm_keys *d = pvPortMalloc(sizeof(*d));
  if (d == NULL)
    return NULL;
  memset(d, 0, sizeof(*d));
  if (c->key_count != 0u) {
    memcpy(d->keys, c->keys, c->key_count * sizeof(c->keys[0]));
    d->count = c->key_count;
    for (size_t i = 0; i < d->count; ++i)
      gpio_set_pin_input(HPM_GPIO0, d->keys[i].gpio_index, d->keys[i].pin);
  }
  d->debounce_us = (uint64_t)c->debounce_ms * 1000ULL;
  d->since_us = pocket_hpm_now_us();
  d->enable_uart = c->enable_uart_keys;
  d->uart_hold_us = (uint64_t)(c->uart_hold_ms != 0u ? c->uart_hold_ms : 120u) * 1000ULL;
  d->on_uart_command = c->on_uart_command;
  d->user = c->user;
  return d;
}

static uint32_t classes(void *context) {
  (void)context;
  return POCKET_INPUT_CLASS_BUTTONS;
}

static int32_t poll(void *context, pocket_input_frame_builder *builder) {
  pocket_hpm_keys *d = context;
  if (d == NULL || builder == NULL || builder->struct_size < sizeof(*builder) ||
      builder->append == NULL)
    return POCKET_STATUS_INVALID;

  const uint64_t now = pocket_hpm_now_us();
  uint32_t gpio_buttons = 0u;
  for (size_t i = 0; i < d->count; ++i) {
    const bool high = gpio_read_pin(HPM_GPIO0, d->keys[i].gpio_index, d->keys[i].pin) != 0u;
    if (high == d->keys[i].active_high)
      gpio_buttons |= d->keys[i].buttons;
  }
  if (gpio_buttons != d->candidate) {
    d->candidate = gpio_buttons;
    d->since_us = now;
  }
  uint32_t stable = d->stable;
  if (now - d->since_us >= d->debounce_us)
    stable = gpio_buttons;

  if (d->enable_uart) {
    uint8_t ch = 0u;
    while (uart_try_receive_byte(BOARD_CONSOLE_UART_BASE, &ch) == status_success) {
      const uint32_t mapped = map_uart_char(d, ch);
      if (mapped != 0u) {
        d->uart_buttons = mapped;
        d->uart_until_us = now + d->uart_hold_us;
      }
    }
    if (d->uart_buttons != 0u && now >= d->uart_until_us)
      d->uart_buttons = 0u;
  }

  const uint32_t combined = stable | d->uart_buttons;
  pocket_input_frame frame = {
      .struct_size = sizeof(frame),
      .buttons = combined,
  };
  const int32_t result = builder->append(builder->context, &frame);
  if (result == POCKET_STATUS_OK)
    d->stable = stable;
  return result;
}

static const pocket_input_source_v1 VTABLE = {
    .struct_size = sizeof(VTABLE),
    .classes = classes,
    .poll = poll,
};

const pocket_input_source_v1 *pocket_hpm_keys_vtable(void) { return &VTABLE; }

uint32_t pocket_hpm_keys_state(const pocket_hpm_keys *keys) {
  return keys != NULL ? (keys->stable | keys->uart_buttons) : 0u;
}

void pocket_hpm_keys_destroy(pocket_hpm_keys *keys) {
  if (keys != NULL)
    vPortFree(keys);
}
