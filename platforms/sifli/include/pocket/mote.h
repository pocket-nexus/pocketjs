#pragma once
#include "pocket/sifli.h"

/* Per-guest bindings for @pocketjs/framework/mote. The caller serializes
 * guest execution and drawing on the PocketJS runtime thread. */
typedef struct pocket_mote pocket_mote;
typedef struct {
  uint32_t frames, draw_cycles, upload_cycles;
} pocket_mote_stats;
pocket_mote *pocket_mote_create(pocket_sifli_guest *guest);
/* After boot_deferred or advance, before present. Updates dirty canvases. */
int32_t pocket_mote_draw(pocket_mote *mote, pocket_runtime *runtime, pocket_mote_stats *out);
/* Destroy the runtime first, then the adapter, then its guest. */
void pocket_mote_destroy(pocket_mote *mote);
