#include <math.h>
#include "scene.h"
#include "sprites.h"

static const Texture dashboard = {art_start + OFFSET_LEFT, NULL, 512, 256, TEX_RGBA, OPAQUE};
const Texture icons = {art_start + OFFSET_ICONS, NULL, 512, 512, TEX_RGBA, LINEAR};
const Texture atlas[] = {{art_start + OFFSET_CITY_0, NULL, 512, 256, TEX_565, OPAQUE},
                         {art_start + OFFSET_CITY_1, NULL, 512, 256, TEX_565, OPAQUE}};
static uint32_t coverage[256] __attribute__((aligned(64)));
const Texture letters = {fonts_start, coverage, 512, 512, TEX_T8, 0};

/* A GE submission borrows these arrays until PocketJS retires the list.
   Only render_cruise (after the wait) may overwrite them. */
static GeVertex pool[12288] __attribute__((aligned(64)));
static unsigned start;
static const Texture *bound;
static bool sprites_mode;
FrameStats frame_stats;
static const float sx = (float)PANEL / SPLIT, sy = (float)BAR / DOCK;

static uint32_t abgr(Color c) {
    return (c & 0xff00ff00u) | ((c & 255u) << 16) | ((c >> 16) & 255u);
}

void flush(void) {
    unsigned end = frame_stats.vertices;
    if (end == start)
        return;
    /* Each submission emits fewer than 64 words. Even at both limits
       (512 submissions + 64 clips) the underlay fits in 512 KiB. */
    if (++frame_stats.batches > 512)
        cruise_fail(0x3001);
    ge_submit(bound, pool + start, end - start, sprites_mode);
    start = end;
}

static inline GeVertex *reserve(const Texture *texture, unsigned n, bool rectangles) {
    if (texture != bound || sprites_mode != rectangles) {
        flush();
        bound = texture;
        sprites_mode = rectangles;
    }
    if (n > ARRAY_LEN(pool) - frame_stats.vertices)
        cruise_fail(0x3002);
    GeVertex *result = pool + frame_stats.vertices;
    frame_stats.vertices += n;
    return result;
}

void scissors(int x, int y, int right, int bottom) {
    flush();
    if (++frame_stats.clips > 64)
        cruise_fail(0x3003);
    ge_clip(x, y, right, bottom);
}

void clip(Rect r) {
    scissors((int)(r.x*sx), (int)(r.y*sy), (int)((r.x+r.w)*sx+.5f), (int)((r.y+r.h)*sy+.5f));
}

static inline GeVertex vertex(Point p, float u, float v, uint32_t color) {
    return (GeVertex){u, v, color, p.x, p.y, 0};
}

void triangle(Point a, Point b, Point c, Color color) {
    GeVertex *v = reserve(NULL, 3, false);
    uint32_t ink = abgr(color);
    v[0] = vertex(a, 0, 0, ink);
    v[1] = vertex(b, 0, 0, ink);
    v[2] = vertex(c, 0, 0, ink);
}

static void patch(const Texture *tex, Rect uv, Point a, Point b, Point c, Point d,
                  uint32_t upper, uint32_t lower) {
    GeVertex *v = reserve(tex, 6, false);
    v[0] = vertex(a, uv.x, uv.y, upper);
    v[1] = vertex(b, uv.x+uv.w, uv.y, upper);
    v[2] = vertex(c, uv.x+uv.w, uv.y+uv.h, lower);
    v[3] = v[0];
    v[4] = v[2];
    v[5] = vertex(d, uv.x, uv.y+uv.h, lower);
}

void quad(const Texture *tex, Rect uv, Point a, Point b, Point c, Point d, Color tint) {
    uint32_t ink = abgr(tint);
    patch(tex, uv, a, b, c, d, ink, ink);
}

void bitmap(const Texture *tex, Rect uv, float x, float y, float w, float h, Color tint) {
    /* The sprite unit cannot represent the flipped, fractional minification
       used by road.c for turning cars. Keep those as textured triangles. */
    if (tex && (w != uv.w || h != uv.h)) {
        quad(tex, uv, (Point){x,y}, (Point){x+w,y}, (Point){x+w,y+h}, (Point){x,y+h}, tint);
        return;
    }
    /* GE sprites take two corners. Slice wide quads so subsequent scanlines
       reuse the 16-byte x 8-row texture blocks already in the GE cache. */
    unsigned strips = (uv.w + 31) / 32;
    if (strips < 1)
        strips = 1;
    GeVertex *v = reserve(tex, 2 * strips, true);
    uint32_t ink = abgr(tint);
    for (unsigned i = 0; i < strips; i++) {
        float a = (float)i / strips, b = (float)(i+1) / strips;
        v[2*i] = vertex((Point){x+a*w, y}, uv.x+a*uv.w, uv.y, ink);
        v[2*i+1] = vertex((Point){x+b*w, y+h}, uv.x+b*uv.w, uv.y+uv.h, ink);
    }
}

void box(float x, float y, float w, float h, Color color) {
    bitmap(NULL, (Rect){0}, x, y, w, h, color);
}

void stamp(unsigned id, float x, float y, float w, float h, Color tint) {
    if (id >= ARRAY_LEN(sprites) || !sprites[id].w)
        cruise_fail(0x3004);
    bitmap(&icons, sprites[id], x-w*.5f, y-h*.5f, w, h, tint);
}

void icon(enum Sprite id, float x, float y, float w, float h, Color tint) {
    stamp(id, x*sx, y*sy, w*sx, h*sy, tint);
}

static Point screen(Vertex v) {
    return (Point){v.x*sx, v.y*sy};
}

/* Across a projected lane, interpolate the coverage of both edges over
   one pixel. Distant lines narrower than a pixel lose opacity, avoiding
   alternating solid and missing dashes as they cross pixel boundaries. */
static void coverage_row(GeVertex row[4], Point left, Point right, uint32_t ink) {
    float w = right.x - left.x;
    if (w < 1) {
        uint32_t alpha = (unsigned)((ink >> 24) * clampf(w, 0, 1));
        ink = (ink & 0xffffffu) | (alpha << 24);
        left.x -= (1-w)*.5f;
        right.x = left.x + 1;
    }
    uint32_t clear = ink & 0xffffffu;
    row[0] = vertex((Point){left.x-.5f, left.y}, 0, 0, clear);
    row[1] = vertex((Point){left.x+.5f, left.y}, 0, 0, ink);
    row[2] = vertex((Point){right.x-.5f, right.y}, 0, 0, ink);
    row[3] = vertex((Point){right.x+.5f, right.y}, 0, 0, clear);
}

static void road_strip(const Vertex *v, unsigned n, Color color) {
    GeVertex rows[2][4];
    uint32_t ink = abgr(color);
    GeVertex *out = reserve(NULL, (n/2-1)*18, false);
    for (unsigned i = 0; i < n/2; ++i) {
        GeVertex *now = rows[i&1], *last = rows[(i+1)&1];
        // Four-corner bands start on the near edge. Longer strips go
        // down one side and return on the other in reverse order.
        unsigned a = n == 4 ? i*3 : i;
        unsigned b = n == 4 ? i+1 : n-1-i;
        coverage_row(now, screen(v[a]), screen(v[b]), ink);
        if (!i)
            continue;
        for (unsigned k = 0; k < 3; ++k) {
            out[0] = last[k];
            out[1] = last[k+1];
            out[2] = now[k+1];
            out[3] = last[k];
            out[4] = now[k+1];
            out[5] = now[k];
            out += 6;
        }
    }
}

/* road.c emits bands, strips and convex lamps in perimeter order.
   Join the two edges pairwise so a bend never gets a fan across its inside. */
void fill(Path *path) {
    unsigned first = 0;
    while (first < path->count) {
        unsigned end = first + 1;
        while (end < path->count && path->v[end].opcode != MOVE)
            end++;
        const Vertex *v = path->v + first;
        unsigned n = end - first - 1; // paint.c appends the closing vertex.
        if (n < 4 || (n & 1))
            cruise_fail(0x3005);
        if ((n == 4 && v[0].y == v[1].y) || (n > 4 && v[0].y == v[n-1].y)) {
            road_strip(v, n, path->color);
        } else {
            for (unsigned i = 0; i + 1 < n/2; ++i)
                quad(NULL, (Rect){0}, screen(v[i]), screen(v[i+1]), screen(v[n-2-i]),
                     screen(v[n-1-i]), path->color);
        }
        first = end;
    }
    path->count = 0;
}

/* Antialiased navigation stroke. A bounded miter joins successive samples.
   The edge pixels use the GE's smooth-shaded alpha interpolation. */
void ribbon(const Point *p, unsigned n, float width, Color color) {
    Point normal = {0,0}, last[4];
    uint32_t ink = abgr(color), transparent = ink & 0xffffffu;
    float half = width*.5f;
    for (unsigned i = 0; i < n; i++) {
        Point prev = normal;
        if (i + 1 < n) {
            float dx = p[i+1].x-p[i].x, dy = p[i+1].y-p[i].y;
            float len = sqrtf(dx*dx+dy*dy);
            if (len > .001f)
                normal = (Point){-dy/len, dx/len};
        }
        if (!i)
            prev = normal;
        float inv = 1 / fmaxf(.48f, 1 + prev.x*normal.x + prev.y*normal.y);
        Point m = {(prev.x+normal.x)*inv, (prev.y+normal.y)*inv};
        Point now[4];
        for (unsigned j = 0; j < 4; j++) {
            float r = (j < 2 ? -half : half) + (j & 1 ? .5f : -.5f);
            now[j] = (Point){p[i].x + m.x*r, p[i].y + m.y*r};
        }
        if (i)
            for (unsigned j = 0; j < 3; j++)
                patch(NULL, (Rect){0}, last[j], now[j], now[j+1], last[j+1],
                      j == 0 ? transparent : ink, j == 2 ? transparent : ink);
        for (unsigned j = 0; j < 4; j++)
            last[j] = now[j];
    }
}

void init_cruise(void) {
    drive_init();
    for (unsigned i = 0; i < 256; i++)
        coverage[i] = (i << 24) | 0xffffff;
    ge_publish(coverage, sizeof(coverage));
}

static void instruments(void) {
    uint32_t theme = trip.theme;
    bitmap(&dashboard, (Rect){256 * (int)theme, 0, PANEL, BAR}, 0, 0, PANEL, BAR, WHITE);
    float battery = 82 - (unsigned)(drive.distance * .000222f);
    box(166, 10, roundf(battery*.13f), 5, RGB(0x11b376));
    float accel = drive.road[(drive.at+2) % drive.city->road.count].cm_s * .01f - drive.mps;
    if (drive.wait <= 0) {
        if (accel < -.12f) {
            float w = clampf(-accel*6, 0, 39);
            box(97-w, 23, w, 1, RGB(0x159659));
        } else {
            box(97, 23, clampf(drive.mps*.61f+accel*3.5f, 0, 39), 1,
                theme ? RGB(0xf4f6fc) : RGB(0x121b26));
        }
    }
    road_view();
}

static void dock(void) {
    scissors(0, BAR, LCD_W, LCD_H);
    patch(NULL, (Rect){0}, (Point){0, BAR}, (Point){LCD_W, BAR}, (Point){LCD_W, LCD_H},
          (Point){0, LCD_H}, abgr(RGB(0x192029)), abgr(RGB(0x0a0e14)));
    for (int i = 0; i < 3; i++) {
        const int divs[] = {34, PANEL, 388};
        box(divs[i], BAR+7, 1, 16, RGB(0x414752));
    }
    float dx = 33 * drive.distance / drive.length;
    box(271, 256, 33, 2, RGB(0x495563));
    box(271, 256, dx, 2, RGB(0x2b90ff));
    stamp(S_EV, 17, 257, 21, 21, WHITE);
    stamp(S_LOOP, 207, 257, 16, 16, RGB(0x55a9ff));
    stamp(S_DISC, 271+dx, 257, 5, 5, RGB(0x60aaff));
}

void render_cruise(void) {
    start = 0;
    bound = NULL;
    frame_stats = (FrameStats){0};
    scissors(0, 0, PANEL, BAR);
    instruments();
    scissors(PANEL, 0, LCD_W, BAR);
    navigation();
    dock();
    flush();
}
