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

/* The inverse as the matrix layer reads it, for a canvas whose corner is
 * `area`'s: row-major, columns 0 and 1 in 12.20 and column 2 in 16.16. Any
 * scale gives the same map; this one makes the largest weight in `area` 1.
 * False when `area` lies behind the projection's horizon or the source is
 * too thin there for the engine's range. */
bool epic_matrix_to_fixed(const epic_matrix *inverse, const pocket_epic_rect *area,
                          int32_t out[9]);
