#pragma once

#include <stddef.h>
#include <stdint.h>

#include "esp_err.h"
#include "pocket_runtime.h"

#ifdef __cplusplus
extern "C" {
#endif

/* Dual-core software `pocket_renderer_v1` over a single shared DrawList spatial
 * index. On every frame touching two or more horizontal bands, the caller's
 * core prepares the 32-row spatial index once, wakes a persistent helper task
 * pinned to `helper_core`, and both cores dynamically claim disjoint
 * `band_rows`-high horizontal strips via lock-free atomic work stealing.
 * Single-band partial updates run on the caller core without waking the helper
 * task. */
typedef struct pocket_render_lanes pocket_render_lanes_t;

typedef struct {
  size_t struct_size;
  /* Physical-pixels-per-logical-pixel scale (1..4; 0 selects 1). */
  uint32_t scale;
  /* Core affinity for the persistent helper task (e.g. 0 when the runtime
   * runs on Core 1, or tskNO_AFFINITY). */
  int helper_core;
  /* FreeRTOS priority for the helper task; <= 0 inherits the caller task's
   * current priority. */
  int helper_priority;
  /* Internal-SRAM stack bytes for the helper task; 0 selects 16 KiB. */
  uint32_t helper_stack_bytes;
  /* Horizontal strip height per atomic band job (must divide 32; 0 selects 16). */
  uint32_t band_rows;
} pocket_render_lanes_config_t;

void pocket_render_lanes_config_defaults(pocket_render_lanes_config_t *config);

esp_err_t pocket_render_lanes_create(const pocket_render_lanes_config_t *config,
                                     pocket_render_lanes_t **out);

const pocket_renderer_v1 *pocket_render_lanes_vtable(void);

void pocket_render_lanes_shrink_to_fit(pocket_render_lanes_t *lanes);

/* Destroy after runtime destruction has retired all in-flight submissions. */
void pocket_render_lanes_destroy(pocket_render_lanes_t *lanes);

#ifdef __cplusplus
}
#endif
