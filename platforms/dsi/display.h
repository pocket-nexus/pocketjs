#ifndef POCKET_DSI_DISPLAY_H
#define POCKET_DSI_DISPLAY_H
#include <pocket_drivers.h>
#include <stdbool.h>
#include <stdint.h>

/* One of the DSi's screens: the runtime's display for the role it names. */
struct dsi_display {
  uint32_t role, width, height;
  uint64_t id, token;
  bool acquired, flushed;
  pocket_rect region;
};

const pocket_renderer_v1 *dsi_renderer_vtable(void);
const pocket_display_output_v1 *dsi_display_vtable(void);
void dsi_display_set(struct dsi_display *display, uint32_t role, uint32_t width, uint32_t height, uint64_t id);

#endif
