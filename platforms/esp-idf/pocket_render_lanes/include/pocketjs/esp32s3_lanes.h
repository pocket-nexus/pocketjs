#pragma once

#include "pocket/render_lanes.h"

#ifdef __cplusplus
extern "C" {
#endif

typedef pocket_render_lanes_t pocketjs_esp32s3_lanes_t;
typedef pocket_render_lanes_config_t pocketjs_esp32s3_lanes_config_t;

static inline void
pocketjs_esp32s3_lanes_config_defaults(pocketjs_esp32s3_lanes_config_t *config) {
  pocket_render_lanes_config_defaults(config);
}

static inline esp_err_t
pocketjs_esp32s3_lanes_create(const pocketjs_esp32s3_lanes_config_t *config,
                              pocketjs_esp32s3_lanes_t **out) {
  return pocket_render_lanes_create(config, out);
}

static inline const pocket_renderer_v1 *pocketjs_esp32s3_lanes_vtable(void) {
  return pocket_render_lanes_vtable();
}

static inline void
pocketjs_esp32s3_lanes_shrink_to_fit(pocketjs_esp32s3_lanes_t *lanes) {
  pocket_render_lanes_shrink_to_fit(lanes);
}

static inline void
pocketjs_esp32s3_lanes_destroy(pocketjs_esp32s3_lanes_t *lanes) {
  pocket_render_lanes_destroy(lanes);
}

#ifdef __cplusplus
}
#endif
