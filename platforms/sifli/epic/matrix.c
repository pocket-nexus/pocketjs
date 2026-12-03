#include "matrix.h"
#include <math.h>

/* Texels cut from each end of an axis that is `pixels` long on the target at
 * its longer side. The engine draws nothing beyond the outermost texel
 * centres; a magnified source would fall short of its edge by half a texel.
 * The margin covers the engine's fixed-point rounding. */
static float inset(uint32_t texels, float pixels) {
  return pixels > (float)texels ? 0.5f + 0.0625f - 0.5f * (float)texels / pixels : 0.0f;
}

bool epic_matrix_from_quad(uint32_t w, uint32_t h, const pocket_epic_point quad[4],
                           epic_matrix *out) {
  if (w == 0 || h == 0)
    return false;
  const float x0 = quad[0].x, y0 = quad[0].y; /* (0, 0) */
  const float x1 = quad[3].x, y1 = quad[3].y; /* (1, 0) */
  const float x2 = quad[2].x, y2 = quad[2].y; /* (1, 1) */
  const float x3 = quad[1].x, y3 = quad[1].y; /* (0, 1) */
  const float dx1 = x1 - x2, dy1 = y1 - y2, dx2 = x3 - x2, dy2 = y3 - y2;
  const float sx = x0 - x1 + x2 - x3, sy = y0 - y1 + y2 - y3;
  const float det = dx1 * dy2 - dx2 * dy1;
  if (fabsf(det) < 1.0f)
    return false;
  const float g = (sx * dy2 - dx2 * sy) / det;
  const float k = (dx1 * sy - sx * dy1) / det;
  /* The projection weight is positive at every corner of a convex quad. */
  if (1.0f + g < 1e-3f || 1.0f + k < 1e-3f || 1.0f + g + k < 1e-3f)
    return false;
  const float eu = inset(w, fmaxf(hypotf(x1 - x0, y1 - y0), hypotf(x2 - x3, y2 - y3)));
  const float ev = inset(h, fmaxf(hypotf(x3 - x0, y3 - y0), hypotf(x2 - x1, y2 - y1)));
  const float u = 1.0f / ((float)w - 2.0f * eu), v = 1.0f / ((float)h - 2.0f * ev);
  const float a = (x1 - x0 + g * x1) * u, b = (x3 - x0 + k * x3) * v;
  const float d = (y1 - y0 + g * y1) * u, e = (y3 - y0 + k * y3) * v;
  const float gu = g * u, kv = k * v;
  /* Edges to pixel indices: an index names the centre half a pixel in. */
  const float i = 0.5f - eu, j = 0.5f - ev;
  const float p = i * a + j * b + x0, q = i * d + j * e + y0, r = i * gu + j * kv + 1.0f;
  *out = (epic_matrix){{{a - 0.5f * gu, b - 0.5f * kv, p - 0.5f * r},
                        {d - 0.5f * gu, e - 0.5f * kv, q - 0.5f * r},
                        {gu, kv, r}}};
  return true;
}

bool epic_matrix_invert(const epic_matrix *in, epic_matrix *out) {
  const float (*m)[3] = in->m;
  const float c0 = m[1][1] * m[2][2] - m[1][2] * m[2][1];
  const float c1 = m[1][2] * m[2][0] - m[1][0] * m[2][2];
  const float c2 = m[1][0] * m[2][1] - m[1][1] * m[2][0];
  const float det = m[0][0] * c0 + m[0][1] * c1 + m[0][2] * c2;
  if (!(fabsf(det) > 1e-9f))
    return false;
  const float s = 1.0f / det;
  *out = (epic_matrix){{{c0 * s, (m[0][2] * m[2][1] - m[0][1] * m[2][2]) * s,
                         (m[0][1] * m[1][2] - m[0][2] * m[1][1]) * s},
                        {c1 * s, (m[0][0] * m[2][2] - m[0][2] * m[2][0]) * s,
                         (m[0][2] * m[1][0] - m[0][0] * m[1][2]) * s},
                        {c2 * s, (m[0][1] * m[2][0] - m[0][0] * m[2][1]) * s,
                         (m[0][0] * m[1][1] - m[0][1] * m[1][0]) * s}}};
  return true;
}

bool epic_matrix_apply(const epic_matrix *matrix, float x, float y, float *out_x, float *out_y) {
  const float (*m)[3] = matrix->m;
  const float w = m[2][0] * x + m[2][1] * y + m[2][2];
  if (!(w > 1e-6f))
    return false;
  *out_x = (m[0][0] * x + m[0][1] * y + m[0][2]) / w;
  *out_y = (m[1][0] * x + m[1][1] * y + m[1][2]) / w;
  return true;
}

static void grow(float box[4], float x, float y) {
  box[0] = fminf(box[0], x);
  box[1] = fminf(box[1], y);
  box[2] = fmaxf(box[2], x);
  box[3] = fmaxf(box[3], y);
}

/* Whether every corner of `clip` lies beyond one edge of the source. Each
 * edge is a line on the target, on either side of the horizon. */
static bool beyond_edge(const epic_matrix *inverse, uint32_t w, uint32_t h,
                        const pocket_epic_rect *clip) {
  const float (*m)[3] = inverse->m;
  unsigned outside = 15u;
  for (unsigned i = 0; i < 4; ++i) {
    const float x = (float)clip->x + (i & 1u ? (float)clip->w : -1.0f);
    const float y = (float)clip->y + (i & 2u ? (float)clip->h : -1.0f);
    const float u = m[0][0] * x + m[0][1] * y + m[0][2];
    const float v = m[1][0] * x + m[1][1] * y + m[1][2];
    const float q = m[2][0] * x + m[2][1] * y + m[2][2];
    outside &= (u < -q ? 1u : 0u) | (v < -q ? 2u : 0u) | (u > (float)w * q ? 4u : 0u) |
               (v > (float)h * q ? 8u : 0u);
  }
  return outside != 0;
}

bool epic_matrix_window(const epic_matrix *forward, const epic_matrix *inverse, uint32_t w,
                        uint32_t h, const pocket_epic_rect *clip, pocket_epic_rect *source,
                        float bounds[4]) {
  float box[4] = {INFINITY, INFINITY, -INFINITY, -INFINITY};
  bool whole = false;
  if (beyond_edge(inverse, w, h, clip))
    return false;
  for (unsigned i = 0; i < 4 && !whole; ++i) {
    float x, y;
    if (epic_matrix_apply(inverse, (float)clip->x + (i & 1u ? (float)clip->w : -1.0f),
                          (float)clip->y + (i & 2u ? (float)clip->h : -1.0f), &x, &y))
      grow(box, x, y);
    else
      whole = true; /* past the horizon: the corners bound nothing */
  }
  if (whole) {
    box[0] = box[1] = 0.0f;
    box[2] = (float)w;
    box[3] = (float)h;
  }
  /* One texel of margin feeds the bilinear filter. */
  const float left = fmaxf(floorf(box[0]) - 1.0f, 0.0f), top = fmaxf(floorf(box[1]) - 1.0f, 0.0f);
  const float right = fminf(ceilf(box[2]) + 2.0f, (float)w);
  const float bottom = fminf(ceilf(box[3]) + 2.0f, (float)h);
  if (right <= left || bottom <= top)
    return false;
  *source = (pocket_epic_rect){(uint32_t)left, (uint32_t)top, (uint32_t)(right - left),
                               (uint32_t)(bottom - top)};
  bounds[0] = bounds[1] = INFINITY;
  bounds[2] = bounds[3] = -INFINITY;
  for (unsigned i = 0; i < 4; ++i) {
    float x, y;
    if (!epic_matrix_apply(forward, i & 1u ? right : left - 1.0f, i & 2u ? bottom : top - 1.0f, &x,
                           &y))
      return false;
    grow(bounds, x, y);
  }
  return bounds[0] < (float)(clip->x + clip->w) && bounds[2] >= (float)clip->x - 1.0f &&
         bounds[1] < (float)(clip->y + clip->h) && bounds[3] >= (float)clip->y - 1.0f;
}
