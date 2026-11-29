#pragma once
#include <pocket_drivers.h>
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#define POCKET_PS3_DEVSHELL_PORT 8623

typedef struct {
  uint32_t tv_width;
  uint32_t tv_height;
  uint32_t view_width;
  uint32_t view_height;
  uint32_t stride;
  uint32_t frame;
  uint32_t reloads;
  size_t bundle_bytes;
  bool app_running;
  const char *profile_id;
  const char *last_error;
  const uint8_t *last_pixels;
} pocket_ps3_devshell_state;

typedef struct {
  int (*on_reload)(void *ctx, uint8_t *bytes, size_t length, bool persist,
                   char *err_buf, size_t err_cap);
  void (*on_exit)(void *ctx);
  void *ctx;
} pocket_ps3_devshell_callbacks;

typedef struct {
  int listen_fd;
  bool net_ready;
  bool active;
  uint32_t inject_remaining;
  uint32_t inject_buttons;
  pocket_axis_sample inject_axes[4];
} pocket_ps3_devshell;

int pocket_ps3_devshell_init(pocket_ps3_devshell *shell, uint16_t port);
void pocket_ps3_devshell_poll(pocket_ps3_devshell *shell,
                              const pocket_ps3_devshell_state *state,
                              const pocket_ps3_devshell_callbacks *callbacks);
bool pocket_ps3_devshell_consume_input(pocket_ps3_devshell *shell,
                                       pocket_input_frame *frame);
void pocket_ps3_devshell_shutdown(pocket_ps3_devshell *shell);
