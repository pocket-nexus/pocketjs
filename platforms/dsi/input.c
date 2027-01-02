/* Device input: libnds scans the keys and reads the resistive touch panel. The
 * mapping from those bits to the contract lives in input_source.c. */
#include "input.h"
#include <nds.h>

void pocket_dsi_poll_input(pocket_dsi_input_source *input) {
  scanKeys();
  uint32_t keys = keysHeld();
  uint32_t touch = 0;
  size_t contacts = 0;
  if (keys & POCKET_DSI_KEY_TOUCH) {
    touchPosition position;
    touchRead(&position);
    touch = pocket_dsi_touch_pack(position.px, position.py);
    contacts = 1;
  }
  pocket_dsi_input_source_set(input, pocket_dsi_buttons_from_keys(keys),
    POCKET_DSI_NEUTRAL_AXES, &touch, contacts, POCKET_DSI_NEUTRAL_AXES);
}
