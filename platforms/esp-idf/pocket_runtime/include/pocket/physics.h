#pragma once
#include <stddef.h>
#include <stdint.h>
#include "pocket_runtime.h"
#ifdef __cplusplus
extern "C" {
#endif
/* The native ports of the ui.physics engine (contracts/spec/physics.ts,
 * contracts/spec/diorama.ts) in an archive built with the `physics` feature.
 * Call between ticks on the task that runs the runtime. Neither function
 * crosses the guest. */

/* PHYSICS_INPUT channels. */
#define POCKET_PHYSICS_INPUT_TILT 1u

/* DIORAMA_FEEDBACK record kinds; each record is POCKET_DIORAMA_FEEDBACK_WORDS
 * floats: kind, a, b, c. */
#define POCKET_DIORAMA_FEEDBACK_WORDS 4u
#define POCKET_DIORAMA_FEEDBACK_VIBRATE 1u /* a = ms, b = strength 0..100 */
#define POCKET_DIORAMA_FEEDBACK_TONE 2u    /* a = MIDI note, b = seconds */

/* One sample of input `channel`: for POCKET_PHYSICS_INPUT_TILT, the
 * acceleration in g in the board's sensor axes (x, y, z). A world created
 * with `tilt` turns it into gravity on its next tick. Returns
 * POCKET_STATUS_OK or POCKET_STATUS_INVALID. */
int32_t pocket_runtime_physics_input(pocket_runtime *runtime, uint32_t channel,
                                     const float *values, size_t count);

/* Move up to `capacity` floats of the feedback records the engine queued
 * since the last call into `out`; returns the floats written, a multiple of
 * POCKET_DIORAMA_FEEDBACK_WORDS. Records past the capacity are dropped. */
size_t pocket_runtime_physics_feedback(pocket_runtime *runtime, float *out,
                                       size_t capacity);
#ifdef __cplusplus
}
#endif
