#include "input.h"
#include <io/pad.h>
#include <string.h>

void pocket_ps3_input_init(pocket_ps3_input *input) {
  memset(input, 0, sizeof *input);
  for (unsigned i = 0; i < 4; i++) {
    input->axes[i] = (pocket_axis_sample){
      .struct_size = sizeof input->axes[i],
      .axis = i,
      .value = 128.0f,
    };
  }
  ioPadInit(7);
}

void pocket_ps3_input_shutdown(void) {
  ioPadEnd();
}

void pocket_ps3_input_poll(pocket_ps3_input *input, pocket_input_frame *out) {
  padInfo info;
  padData data;
  memset(&info, 0, sizeof info);
  ioPadGetInfo(&info);

  for (int i = 0; i < MAX_PADS; i++) {
    if (!info.status[i]) continue;
    memset(&data, 0, sizeof data);
    if (ioPadGetData(i, &data) != 0 || data.len <= 0) continue;

    uint32_t buttons = 0;
    if (data.BTN_SELECT)   buttons |= POCKET_BUTTON_SELECT;
    if (data.BTN_START)    buttons |= POCKET_BUTTON_START;
    if (data.BTN_UP)       buttons |= POCKET_BUTTON_UP;
    if (data.BTN_RIGHT)    buttons |= POCKET_BUTTON_RIGHT;
    if (data.BTN_DOWN)     buttons |= POCKET_BUTTON_DOWN;
    if (data.BTN_LEFT)     buttons |= POCKET_BUTTON_LEFT;
    if (data.BTN_L1)       buttons |= POCKET_BUTTON_LTRIGGER;
    if (data.BTN_R1)       buttons |= POCKET_BUTTON_RTRIGGER;
    if (data.BTN_L2)       buttons |= POCKET_BUTTON_ZL;
    if (data.BTN_R2)       buttons |= POCKET_BUTTON_ZR;
    if (data.BTN_TRIANGLE) buttons |= POCKET_BUTTON_TRIANGLE;
    if (data.BTN_CIRCLE)   buttons |= POCKET_BUTTON_CIRCLE;
    if (data.BTN_CROSS)    buttons |= POCKET_BUTTON_CROSS;
    if (data.BTN_SQUARE)   buttons |= POCKET_BUTTON_SQUARE;

    input->buttons = buttons;
    input->axes[0].value = (float)(data.ANA_L_H & 0xFF);
    input->axes[1].value = (float)(data.ANA_L_V & 0xFF);
    input->axes[2].value = (float)(data.ANA_R_H & 0xFF);
    input->axes[3].value = (float)(data.ANA_R_V & 0xFF);
    input->exit_combo = (data.BTN_L1 && data.BTN_R1 && data.BTN_START);
    break;
  }

  memset(out, 0, sizeof *out);
  out->struct_size = sizeof *out;
  out->buttons = input->buttons;
  out->axes = input->axes;
  out->axis_count = 4;
}
