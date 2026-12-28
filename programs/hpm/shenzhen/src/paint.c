#include <math.h>
#include <string.h>
#include "paint.h"

DrawStats draws;
static Path simple;

/* Subpaths of the same color are emitted in one non-zero fill. */
void polygon(Path *path, const Point *points, unsigned n, Color color) {
    if (n < 3)
        return;
    if (n + 1 > MAX_VERTICES)
        cruise_fail(0x1200);
    if (path->count && (path->color != color || path->count + n + 1 > MAX_VERTICES))
        fill(path);
    path->color = color;
    for (unsigned i = 0; i < n; ++i)
        path->v[path->count++] = (Vertex){i ? LINE : MOVE, points[i].x, points[i].y};
    path->v[path->count++] = (Vertex){LINE, points[0].x, points[0].y};
}

void stroke(Path *path, const Point *p, unsigned n, float width, Color color) {
    /* A strip with bounded miter joins and square end caps. Chunking keeps
       the stack independent of the length of an OSM way. */
    Point strip[2 * 96];
    while (n >= 2) {
        unsigned count = n > 96 ? 96 : n;
        float nx = 0, ny = 0, half = width * .5f;
        for (unsigned i = 0; i < count; ++i) {
            float sx = nx, sy = ny;
            if (i + 1 < count) {
                float dx = p[i + 1].x - p[i].x, dy = p[i + 1].y - p[i].y;
                float len = sqrtf(dx * dx + dy * dy);
                if (len > .001f) {
                    nx = -dy / len;
                    ny = dx / len;
                }
            }
            float x = p[i].x, y = p[i].y, ox, oy;
            if (!i || i + 1 == count) {
                float along = !i ? -half : half;
                x += ny * along;
                y -= nx * along;
                ox = nx * half;
                oy = ny * half;
            } else {
                float k = half / fmaxf(0.45f, 1 + nx * sx + ny * sy);
                ox = (nx + sx) * k;
                oy = (ny + sy) * k;
            }
            strip[i] = (Point){x + ox, y + oy};
            strip[2 * count - 1 - i] = (Point){x - ox, y - oy};
        }
        polygon(path, strip, 2 * count, color);
        n -= count - 1;
        p += count - 1;
    }
}

void rect(float x, float y, float w, float h, Color color) {
    if (w <= 0 || h <= 0)
        return;
    Point p[] = {{x, y}, {x + w, y}, {x + w, y + h}, {x, y + h}};
    polygon(&simple, p, 4, color);
    fill(&simple);
}

void disk(float x, float y, float r, Color color) {
    Point p[40];
    for (unsigned i = 0; i < ARRAY_LEN(p); i++) {
        float a = i * 6.28318531f / ARRAY_LEN(p);
        p[i] = (Point){x + r * cosf(a), y + r * sinf(a)};
    }
    polygon(&simple, p, ARRAY_LEN(p), color);
    fill(&simple);
}
