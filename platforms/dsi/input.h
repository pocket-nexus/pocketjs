#ifndef POCKET_DSI_INPUT_H
#define POCKET_DSI_INPUT_H
#include "input_source.h"

/* Scans the keys and the touch panel (libnds) and sets the input source's held
 * facts. Call once per frame, before the runtime ticks. */
void pocket_dsi_poll_input(pocket_dsi_input_source *input);

#endif
