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

bool epic_matrix_to_fixed(const epic_matrix *inverse, const pocket_epic_rect *area,
                          int32_t out[9]) {
  const float x = (float)area->x, y = (float)area->y;
  const float *q = inverse->m[2];
  const float weight = q[0] * x + q[1] * y + q[2] + fmaxf(q[0] * (float)area->w, 0.0f) +
                       fmaxf(q[1] * (float)area->h, 0.0f);
  if (!(weight > 1e-6f))
    return false;
  for (unsigned row = 0; row < 3; ++row) {
    const float *m = inverse->m[row];
    const float values[3] = {m[0], m[1], m[0] * x + m[1] * y + m[2]};
    for (unsigned column = 0; column < 3; ++column) {
      const float unit = column == 2 ? 65536.0f : 1048576.0f;
      const float fixed = floorf(values[column] / weight * unit + 0.5f);
      if (!(fabsf(fixed) < 2147483648.0f))
        return false;
      out[row * 3u + column] = (int32_t)fixed;
    }
  }
  return true;
}
