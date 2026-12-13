#include <math.h>
#include <stdlib.h>
#include <string.h>
#include "scene.h"
#include "glyphs.h"
#include "overview.h"

enum { SIDE = 256, PAD = 4, POOL = 20, CX = 342, CY = 138 };
static struct {
    Texture texture;
    unsigned key, used;
    uint8_t pixels[SIDE * SIDE] __attribute__((aligned(64)));
} cache[POOL];
static unsigned generation;
static float a, b;
static Point track[512];
static unsigned count;
unsigned zoom_level;

static Point project(Point p) {
    float x = p.x - drive.position.x, y = p.y - drive.position.y;
    return (Point){CX + a*x + b*y, CY - b*x + a*y};
}

static const Texture *get_tile(unsigned id) {
    unsigned slot = 0;
    for (unsigned i = 0; i < POOL; i++) {
        if (cache[i].key == id+1) {
            cache[i].used = generation;
            cache[i].texture.palette = palettes[trip.theme];
            return &cache[i].texture;
        }
        if (cache[i].used < cache[slot].used)
            slot = i;
    }
    if (cache[slot].used == generation)
        cruise_fail(0x3101);
    unsigned from = drive.tiles[id].geometry, to = drive.tiles[id+1].geometry;
    if (to < from || to > drive.city->shapes.count)
        cruise_fail(0x3102);
    uint8_t *dst = cache[slot].pixels;
    if (from != to) {
        if (!inflate_tile(dst, SIDE * SIDE, drive.shapes + from, to - from))
            cruise_fail(0x3103);
    } else {
        /* Tiles outside the extracted corridor are blank. */
        memset(dst, 0, SIDE * SIDE);
    }
    ge_publish(dst, SIDE*SIDE);
    cache[slot].used = generation;
    cache[slot].key = id+1;
    cache[slot].texture = (Texture){dst, palettes[trip.theme], SIDE, SIDE, TEX_T8, LINEAR | OPAQUE};
    frame_stats.tiles++;
    return &cache[slot].texture;
}

static unsigned tiles(unsigned *ids) {
    if (++generation == 0) {
        for (unsigned i = 0; i < POOL; i++)
            cache[i].used = 0;
        generation = 1;
    }
    int tx = (int)(drive.position.x / TILE_SIZE), ty = (int)(drive.position.y / TILE_SIZE);
    float half = (fabsf(a) + fabsf(b)) * (TILE_SIZE / 2);
    unsigned n = 0;
    for (int y = ty-2; y <= ty+2; y++) {
        for (int x = tx-2; x <= tx+2; x++) {
            Point c = project((Point){(x+.5f)*TILE_SIZE, (y+.5f)*TILE_SIZE});
            if (c.x+half < PANEL || c.x-half > LCD_W || c.y+half < 0 || c.y-half > BAR)
                continue;
            if (n >= POOL || x < 0 || x >= COLS || y < 0 || y >= ROWS)
                cruise_fail(0x3104);
            unsigned id = y * COLS + x;
            ids[n++] = id;
            /* Project shared corners from identical world coordinates.
               PAD texels outside each edge supply bilinear filter taps. */
            float u = x*TILE_SIZE, v = y*TILE_SIZE;
            quad(get_tile(id), (Rect){PAD, PAD, SIDE-2*PAD, SIDE-2*PAD},
                 project((Point){u, v}), project((Point){u+TILE_SIZE, v}),
                 project((Point){u+TILE_SIZE, v+TILE_SIZE}),
                 project((Point){u, v+TILE_SIZE}), WHITE);
        }
    }
    return n;
}

static unsigned simplify(Point *out, unsigned first, unsigned end) {
    unsigned n = 0;
    out[n++] = track[first];
    while (first < end) {
        unsigned k = first + 12 < end ? first + 12 : end;
        while (k > first + 1) {
            Point p = track[first], q = track[k];
            float dx = q.x-p.x, dy = q.y-p.y;
            float limit = (dx*dx+dy*dy)*.0625f;
            unsigned i;
            for (i = first+1; i < k; i++) {
                float error = (track[i].x-p.x)*dy - (track[i].y-p.y)*dx;
                if (error*error > limit)
                    break;
            }
            if (i == k)
                break;
            k = first + (k-first)/2;
        }
        out[n++] = track[k];
        first = k;
    }
    return n;
}

static void route(float zoom) {
    int reach = (int)(234 / (zoom * drive.city->step)) + 3;
    if (reach >= (int)ARRAY_LEN(track)/2)
        cruise_fail(0x3105);
    count = 0;
    /* Project the fixed arc samples and only interpolate the current point.
       This avoids hundreds of floorf calls and keeps bend anchors stable. */
    unsigned total = drive.city->road.count;
    unsigned at = (drive.at + total - reach) % total;
    for (int i = -reach; i <= reach; i++) {
        track[count++] = i == 0 ? (Point){CX, CY} : project(drive.road[at].p);
        if (++at == total)
            at = 0;
    }
    Point p[ARRAY_LEN(track)/2+1];
    unsigned n = simplify(p, 0, reach);
    ribbon(p, n, 5, trip.theme ? RGB(0x2c3a4d) : WHITE);
    ribbon(p, n, 3, trip.theme ? RGB(0x808e9c) : RGB(0x98aabe));
    n = simplify(p, reach, 2*reach);
    ribbon(p, n, 8, trip.theme ? RGB(0x123762) : WHITE);
    ribbon(p, n, 6, RGB(0x004fd0));
    ribbon(p, n, 4, RGB(0x1685ff));
}

typedef struct {
    int x, y, hw, hh;
    unsigned name;
} Box;
static Box placed[13];

static bool free_space(Box box, unsigned num) {
    if (box.x-box.hw < PANEL+2 || box.x+box.hw > LCD_W-2 ||
        box.y-box.hh < 1 || box.y+box.hh > BAR-2)
        return false;
    for (unsigned j = 0; j < num; j++) {
        Box prev = placed[j];
        if (box.name == prev.name || (abs(box.x-prev.x) < box.hw+prev.hw &&
                                     abs(box.y-prev.y) < box.hh+prev.hh))
            return false;
    }
    for (unsigned i = 0; i < count; i += 2)
        if (fabsf(track[i].x-box.x) < box.hw && fabsf(track[i].y-box.y) < box.hh)
            return false;
    return true;
}

static unsigned glyph(const char **text) {
    const unsigned char *p = (const unsigned char *)*text;
    unsigned cp = *p++;
    if (cp >= 0xc0) {
        unsigned extra = cp < 0xe0 ? 1 : cp < 0xf0 ? 2 : 3;
        cp &= 0x3fu >> extra;
        while (extra-- && (*p & 0xc0) == 0x80)
            cp = (cp << 6) | (*p++ & 63);
    }
    *text = (const char *)p;
    unsigned lo = 0, hi = ARRAY_LEN(glyphs);
    while (lo < hi) {
        unsigned mid = (lo+hi)/2;
        if (glyphs[mid].code < cp)
            lo = mid+1;
        else
            hi = mid;
    }
    if (lo == ARRAY_LEN(glyphs) || glyphs[lo].code != cp)
        cruise_fail(0x3106);
    return lo;
}

static void label(Label label, unsigned *num) {
    Point p = project((Point){2*label.x, 2*label.y});
    if (p.x < PANEL || p.x > LCD_W || p.y < 0 || p.y > BAR)
        return;
    const char *s = name_of(label.name);
    unsigned ids[16], n = 0;
    int w = 0;
    while (*s) {
        if (n == ARRAY_LEN(ids))
            return;
        unsigned id = glyph(&s);
        ids[n++] = id;
        w += glyphs[id].x_adv;
    }
    Box area = {(int)(p.x+.5f), (int)(p.y+.5f), w/2+7, 9, label.name};
    if (!free_space(area, *num))
        return;
    placed[(*num)++] = area;
    frame_stats.labels++;
    bool night = trip.theme;
    Color ink = night ? RGB(0xb6c5d8) : RGB(0x52667c);
    switch (label.kind) {
    case 6: ink = night ? RGB(0x79d1ab) : RGB(0x29734d); break;
    case 7: ink = night ? WHITE : RGB(0x314b60); break;
    case 8:
        ink = night ? RGB(0xc4b3f9) : RGB(0x685399);
        box(area.x-w/2-5, area.y-2, 4, 4, ink);
        break;
    case 9: ink = night ? RGB(0x72bedf) : RGB(0x277896); break;
    }
    for (int halo = 1; halo >= 0; --halo) {
        int x = area.x-w/2-1;
        for (unsigned j = 0; j < n; j++) {
            unsigned id = ids[j];
            Rect uv = {(int)(id%36)*14, (int)(id/36)*14, 14, 14};
            bitmap(&letters, uv, x, area.y-6+halo, 14, 14,
                   halo ? (night ? RGB(0x152131) : WHITE) : ink);
            x += glyphs[id].x_adv;
        }
    }
}

static void labels(const unsigned *ids, unsigned visible) {
    placed[0] = (Box){275, 32, 77, 33, 0};
    placed[1] = (Box){268, 214, 73, 28, 0};
    placed[2] = (Box){455, 25, 21, 21, 0};
    placed[3] = (Box){415, 235, 66, 10, 0};
    placed[4] = (Box){CX, CY, 18, 18, 0};
    unsigned num = 5;
    for (unsigned group = 0; group < 4; group++) {
        for (unsigned i = 0; i < visible; i++) {
            unsigned id = ids[i];
            for (unsigned j = drive.tiles[id].labels; j < drive.tiles[id+1].labels; j++) {
                Label item = drive.labels[j];
                unsigned rank = item.kind == 10 ? 2 : item.kind > 5 ? 0 : item.kind >= 3 ? 1 : 3;
                if (rank == group)
                    label(item, &num);
                if (num == ARRAY_LEN(placed))
                    return;
            }
        }
    }
}

static Point city_xy(Point p) {
    return (Point){PANEL + (p.x-OVERVIEW_X) * (OVERVIEW_SCALE*MAP_W/608),
                   (p.y-OVERVIEW_Y) * (OVERVIEW_SCALE*BAR/536)};
}

static void city_view(void) {
    bitmap(&atlas[trip.theme], (Rect){0,0,MAP_W,BAR}, PANEL,0,MAP_W,BAR,WHITE);
    Point pos = city_xy(drive.position);
    unsigned n = 0;
    _Static_assert(ARRAY_LEN(city_samples) < ARRAY_LEN(track), "overview vertices");
    for (unsigned i = 0; i < ARRAY_LEN(city_samples) && city_samples[i] < drive.at; i++)
        track[n++] = city_xy(drive.road[city_samples[i]].p);
    track[n++] = pos;
    ribbon(track, n, 1.7f, trip.theme ? RGB(0x8da4bf) : RGB(0x7598b7));
    stamp(S_HALO, pos.x, pos.y, 37, 37, BLUE);
    stamp(S_DISC, pos.x, pos.y, 14, 14, WHITE);
    stamp(S_DISC, pos.x, pos.y, 10, 10, BLUE);
}

void navigation(void) {
    Color paper = trip.theme ? RGB(0x222e3e) : WHITE;
    Color accent = trip.theme ? RGB(0x59a7ff) : BLUE;
    Point direction = {0, -1};
    if (drive.overview) {
        city_view();
    } else {
        float zoom = clampf(.254f - .00316f*drive.mps, .177f, .254f) * (1 + .35f*zoom_level);
        direction = direction_at(3, 14 + drive.mps*.78f);
        a = -direction.y * zoom;
        b = direction.x * zoom;
        unsigned ids[POOL];
        unsigned visible = tiles(ids);
        route(zoom);
        labels(ids, visible);
        stamp(S_HALO, CX, CY, 49, 49, BLUE);
        stamp(S_CURSOR, CX, CY, 34, 34, WHITE);
        const Event *sign = drive.signs + drive.sign;
        unsigned angle = abs(sign->angle);
        unsigned turn = angle < 8 ? S_AHEAD : angle < 48 ? S_EXIT : angle < 126 ? S_TURN : S_BACK;
        stamp(S_GUIDE_SHADOW, 274, 33, 158, 65, RGB(0x14233b));
        stamp(S_GUIDE, 274, 33, 158, 65, paper);
        stamp(turn, 221, 33, sign->angle < 0 ? -27 : 27, 27, accent);
    }
    stamp(S_ARRIVAL_SHADOW, 268.5f, 213.5f, 145, 57, RGB(0x14233b));
    stamp(S_ARRIVAL, 268.5f, 213.5f, 145, 57, paper);
    stamp(S_PIN, 218.5f, 205.5f, 15, 15, accent);
    stamp(S_COMPASS_SHADOW, 455, 25, 44, 44, RGB(0x14233b));
    stamp(S_COMPASS, 455, 25, 44, 44, paper);
    stamp(SPRITES+trip.theme, 415, 235.5f, 130, 13, WHITE);
    float dx = -direction.x, dy = direction.y;
    Point l = {455+dy*3.6f, 25-dx*3.6f}, r = {455-dy*3.6f, 25+dx*3.6f};
    triangle(l, (Point){455+dx*10, 25+dy*10}, r, RGB(0xf34643));
    triangle(l, (Point){455-dx*10, 25-dy*10}, r, trip.theme ? WHITE : RGB(0x101822));
    box(PANEL, 0, 1, BAR, 0x21071423u);
}
