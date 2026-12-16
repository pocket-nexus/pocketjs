#pragma once
#include "pocket_runtime.h"

struct JSContext;

/* Per-guest bindings for @pocketjs/framework/mote. The caller serializes
 * guest execution and drawing on the PocketJS runtime thread. */
typedef struct pocket_mote pocket_mote;
typedef struct {
  uint32_t frames, draw_cycles, upload_cycles;
} pocket_mote_stats;
/* Both clocks wrap at 32 bits. Use the same core for each pair of cycle reads. */
pocket_mote *pocket_mote_attach(struct JSContext *ctx, uint32_t (*millis)(void),
                                uint32_t (*cycles)(void));
/* After boot_deferred or advance, before present. Updates dirty canvases. */
int32_t pocket_mote_draw(pocket_mote *mote, pocket_runtime *runtime, pocket_mote_stats *out);
/* Destroy the runtime first, then the adapter, then its guest. */
void pocket_mote_destroy(pocket_mote *mote);
