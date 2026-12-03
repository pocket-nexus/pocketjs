#pragma once
#include <stdbool.h>
#include "pocket_drivers.h"
/* newlib may expose a legacy `quad` macro before this header. */
#ifdef quad
#undef quad
#endif
#include "pocket/render_sifli_epic.h"

/* Row-major projective map over pixel indices: texel (i, j) of a source
 * rectangle lands on target pixel (x / w, y / w). */
typedef struct {
  float m[3][3];
} epic_matrix;

/* Map the edges of a `w` x `h` source rectangle onto `quad` (top left, bottom
 * left, bottom right, top right). False for a quad without area, a corner at
 * infinity or a fold. */
bool epic_matrix_from_quad(uint32_t w, uint32_t h, const pocket_epic_point quad[4],
                           epic_matrix *out);
bool epic_matrix_invert(const epic_matrix *in, epic_matrix *out);
/* False behind the projection's horizon. */
bool epic_matrix_apply(const epic_matrix *matrix, float x, float y, float *out_x, float *out_y);

/* The part of a `w` x `h` source that reaches `clip`, and the target bounds
 * of that part. False when nothing reaches it. */
bool epic_matrix_window(const epic_matrix *forward, const epic_matrix *inverse, uint32_t w,
                        uint32_t h, const pocket_epic_rect *clip, pocket_epic_rect *source,
                        float bounds[4]);
