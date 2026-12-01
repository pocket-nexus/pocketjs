#pragma once
#include <pocket_runtime.h>

typedef struct {
  pocket_input_frame frame;
  pocket_axis_sample axes[4];
} pocket_ps3_input_source;

void pocket_ps3_input_source_init(pocket_ps3_input_source *src);
void pocket_ps3_input_source_set(pocket_ps3_input_source *src, const pocket_input_frame *frame);
const pocket_input_source_v1 *pocket_ps3_input_source_vtable(void);
