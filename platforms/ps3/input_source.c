#include "input_source.h"
#include <string.h>

void pocket_ps3_input_source_init(pocket_ps3_input_source *src) {
  memset(src, 0, sizeof *src);
  for (unsigned i = 0; i < 4; i++) {
    src->axes[i] = (pocket_axis_sample){
      .struct_size = sizeof src->axes[i],
      .axis = i,
      .value = 128.0f,
    };
  }
  src->frame.struct_size = sizeof src->frame;
  src->frame.axes = src->axes;
  src->frame.axis_count = 4;
}

void pocket_ps3_input_source_set(pocket_ps3_input_source *src, const pocket_input_frame *frame) {
  if (!src || !frame) return;
  src->frame = *frame;
  src->frame.struct_size = sizeof src->frame;
  if (frame->axes && frame->axis_count > 0) {
    size_t n = frame->axis_count < 4 ? frame->axis_count : 4;
    memcpy(src->axes, frame->axes, n * sizeof(pocket_axis_sample));
    src->frame.axes = src->axes;
    src->frame.axis_count = n;
  } else {
    src->frame.axes = src->axes;
    src->frame.axis_count = 4;
  }
}

static uint32_t input_classes(void *context) {
  (void)context;
  return POCKET_INPUT_CLASS_BUTTONS | POCKET_INPUT_CLASS_AXIS_ABSOLUTE;
}

static int32_t input_poll(void *context, pocket_input_frame_builder *builder) {
  pocket_ps3_input_source *src = (pocket_ps3_input_source *)context;
  if (!src || !builder || !builder->append) return POCKET_STATUS_INVALID;
  return builder->append(builder->context, &src->frame);
}

static const pocket_input_source_v1 input_source_api = {
  sizeof input_source_api,
  input_classes,
  input_poll,
};

const pocket_input_source_v1 *pocket_ps3_input_source_vtable(void) {
  return &input_source_api;
}
