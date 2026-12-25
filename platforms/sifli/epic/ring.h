/* A ring of drawings the EPIC engine runs one after another (ring.c).
 *
 * The renderer's thread fills a job with everything one drawing needs and
 * pushes it. The end-of-frame interrupt programs the next job, so the engine
 * goes from one drawing to the next without a thread. */
#pragma once
#include "../ll/ll_epic.h"
#include "internal.h"

/* What a job uses beyond its canvas. EPIC_JOB_DECODE stands alone. */
#define EPIC_JOB_BELOW (1u << 0)    /* `below` on layer 0 */
#define EPIC_JOB_ABOVE (1u << 1)    /* `above` on layer 1 */
#define EPIC_JOB_VIDEO (1u << 2)    /* `above` on the video layer, with `sampling` */
#define EPIC_JOB_MATRIX (1u << 3)   /* `above` on the matrix layer, with `matrix` */
#define EPIC_JOB_ROTATION (1u << 4) /* the video layer turns by `rotation` */
#define EPIC_JOB_DITHER (1u << 5)   /* noise in the bits RGB565 drops */
#define EPIC_JOB_BYPASS (1u << 6)   /* the layer's pixels unblended, with their alpha */
#define EPIC_JOB_STREAM (1u << 7)   /* the decoder feeds the topmost layer from `stream` */
#define EPIC_JOB_DECODE (1u << 8)   /* no drawing: decode `stream` to `address` */

typedef struct {
  uint32_t command;              /* number of the command it belongs to */
  uint32_t parts;                /* EPIC_JOB_* */
  uint32_t width, height, color; /* canvas and the 0xRRGGBB below every layer */
  uint32_t format, address, gap; /* output, as ll_epic_set_output takes it */
  const uint32_t *palette;       /* 256 colors of an L8 layer, or NULL */
  struct {
    uint32_t address; /* bus address of an EZIP stream */
    uint16_t x, y, width, height;
  } stream; /* and the part of its image that the layer samples or `address` receives */
  ll_epic_layer_config_t below, above;
  ll_epic_sampling_config_t sampling;
  union {
    ll_epic_rotation_config_t rotation;
    struct {
      uint32_t max_col, max_line;
      int32_t values[9];
    } matrix;
    uint32_t texels[3][3]; /* ARGB8888 source of a gradient */
  };
} epic_job;

/* The next free job, after a wait when the ring is full. Its canvas and layers
 * are undefined, `command` is set, `parts` and `palette` are zero. A job that is
 * not pushed is free again. */
epic_job *epic_ring_reserve(void);
/* Submit the reserved job. An idle engine starts it. */
void epic_ring_push(void);
