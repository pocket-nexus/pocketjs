#pragma once
#include <pocket_drivers.h>
#include <stdbool.h>
#include <stdint.h>

typedef struct {
  uint32_t buttons;
  pocket_axis_sample axes[4];
  bool exit_combo;
} pocket_ps3_input;

void pocket_ps3_input_init(pocket_ps3_input *input);
void pocket_ps3_input_shutdown(void);
void pocket_ps3_input_poll(pocket_ps3_input *input, pocket_input_frame *out);
