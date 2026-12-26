#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include "drive.h"
#include "assets.h"
#include "overview.h"

/* One texture pixel per two metres. The eight-pixel gutter is rendered
   from overlapping OSM geometry, so bilinear rotation cannot expose seams. */
enum { SIDE = 528, PAD = 8, POOL = 20, CX = 733, CY = 305, GREEN = 1, WATER, RIVER, STREET };
typedef struct {
    Surface bitmap;
    int id;
    uint32_t used;
} Slot;
static Slot cache[POOL];
static uint32_t stamp;
static Path batch;
static Point points[1024];
static Matrix view;
static const Color *colors;
static const Color palette[][10] = {
    {RGB(0xdce3e9), RGB(0xc3dfcc), RGB(0x9dcfee), RGB(0xa5d6ee), RGB(0xf8fafb), WHITE, WHITE, WHITE,
     RGB(0xfffef8), RGB(0xfff5dd)},
    {RGB(0x212b39), RGB(0x203d39), RGB(0x122e49), RGB(0x163650), RGB(0x334050), RGB(0x424f60),
     RGB(0x4c5a6c), RGB(0x626f7e), RGB(0x6f7886), RGB(0x8b8271)}};

static Point to_screen(Point p) {
    float x = p.x - drive.position.x, y = p.y - drive.position.y;
    return (Point){x * view.a + y * view.b + CX, x * view.c + y * view.d + CY};
}

static void paint_tile(Surface dst, int id) {
    static const float widths[] = {0, 0, 0, 3.5f, 2.25f, 3.4f, 4.6f, 6.2f, 7.2f, 8};
    target(dst);
    clear(colors[0]);
    const uint16_t *start = (const uint16_t *)(drive.shapes + drive.tiles[id].geometry);
    const uint16_t *end = (const uint16_t *)(drive.shapes + drive.tiles[id + 1].geometry);
    for (unsigned pass = 0; pass < 2; pass++) {
        const uint16_t *src = start;
        while (src < end) {
            unsigned kind = src[0], n = src[1];
            src += 2;
            if (kind >= ARRAY_LEN(widths) || n >= ARRAY_LEN(points) || src + 2 * n > end)
                cruise_fail(0x2101);
            if (pass && kind < STREET + 2) {
                src += n * 2;
                continue;
            }
            for (unsigned i = 0; i < n; i++) {
                points[i] = (Point){PAD + .5f * (int16_t)src[0], PAD + .5f * (int16_t)src[1]};
                src += 2;
            }
            if (kind < RIVER) {
                polygon(&batch, points, n,
                        kind         ? colors[kind]
                        : trip.theme ? RGB(0x2a3545)
                                     : RGB(0xcdd6de));
            } else if (kind >= STREET + 2 && !pass) {
                stroke(&batch, points, n, widths[kind] + 2,
                       trip.theme ? RGB(0x172230) : RGB(0xcbd3dc));
            } else {
                stroke(&batch, points, n, widths[kind], colors[kind]);
            }
        }
        fill(&batch);
    }
    ++draws.tiles;
}

static Surface get_tile(int id) {
    unsigned key = (unsigned)id + 1 + trip.theme * ROWS * COLS;
    Slot *slot = cache;
    for (unsigned i = 0; i < POOL; i++) {
        if ((unsigned)cache[i].id == key) {
            cache[i].used = stamp;
            return cache[i].bitmap;
        }
        if (cache[i].used < slot->used)
            slot = cache + i;
    }
    if (slot->used == stamp)
        cruise_fail(0x2102);
    if (!slot->bitmap.data)
        slot->bitmap = surface(SIDE, SIDE, TILED565);
    slot->id = key;
    slot->used = stamp;
    paint_tile(slot->bitmap, id);
    return slot->bitmap;
}

static Point path[512];
static unsigned path_count;
/* Collapse at most eight samples when all interior points are within
   1/4 pixel of the chord. Keep the dense path for label collision tests. */
static unsigned simplify(unsigned start, unsigned end) {
    unsigned n = 0;
    points[n++] = path[start];
    while (start < end) {
        unsigned next = start + 8 < end ? start + 8 : end;
        while (next > start + 1) {
            Point a = path[start], b = path[next];
            float dx = b.x - a.x, dy = b.y - a.y;
            float bound = (dx * dx + dy * dy) * .0625f;
            unsigned i;
            for (i = start + 1; i < next; i++) {
                float distance = dx * (path[i].y - a.y) - dy * (path[i].x - a.x);
                if (distance * distance > bound)
                    break;
            }
            if (i == next)
                break;
            next = start + (next - start) / 2;
        }
        points[n++] = path[next];
        start = next;
    }
    return n;
}

static void route(float zoom) {
    int reach = (int)(480 / (zoom * drive.city->step)) + 3;
    if (reach >= (int)ARRAY_LEN(path) / 2)
        cruise_fail(0x2103);
    path_count = 0;
    for (int i = -reach; i <= reach; i++)
        path[path_count++] = to_screen(position_at(i * drive.city->step));
    const Color trail = trip.theme ? RGB(0x808e9c) : RGB(0x98aabe);
    unsigned n = simplify(0, reach);
    stroke(&batch, points, n, 11, trip.theme ? RGB(0x2c3a4d) : WHITE);
    stroke(&batch, points, n, 7, trail);
    n = simplify(reach, 2 * reach);
    stroke(&batch, points, n, 15, trip.theme ? RGB(0x13335f) : WHITE);
    stroke(&batch, points, n, 11, RGB(0x0451db));
    stroke(&batch, points, n, 7, RGB(0x1983ff));
    fill(&batch);
}

typedef struct {
    float x, y, w, h;
    unsigned id;
} Box;
static Box placed[22];
static unsigned placed_count;
static bool available(Box b) {
    if (b.x - b.w < SPLIT + 7 || b.x + b.w > WIDTH - 7 || b.y - b.h < 7 || b.y + b.h > DOCK - 7)
        return false;
    for (unsigned i = 0; i < placed_count; i++) {
        Box a = placed[i];
        if (b.id == a.id || (fabsf(b.x - a.x) < a.w + b.w && fabsf(b.y - a.y) < a.h + b.h))
            return false;
    }
    for (unsigned i = 0; i < path_count; i += 4)
        if (fabsf(path[i].x - b.x) < b.w && fabsf(path[i].y - b.y) < b.h)
            return false;
    return true;
}

static void label_at(Label label) {
    Point p = to_screen((Point){2 * label.x, 2 * label.y});
    if (p.x < SPLIT || p.x > WIDTH || p.y < 0 || p.y > DOCK)
        return;
    const char *s = name_of(label.name);
    bool road = label.kind <= 5;
    bool station = label.kind == 8;
    enum Font font = label.kind == 7 ? F_UI : F_MAP;
    float angle = 0;
    if (road) {
        angle = atan2f(view.c, view.a) + label.angle * .01745329252f;
        if (angle > 1.5708f)
            angle -= 3.141593f;
        if (angle < -1.5708f)
            angle += 3.141593f;
        if (fabsf(angle) > 1.06f)
            angle = 0;
    }
    float c = cosf(angle), sn = sinf(angle);
    float half = text_width(font, s) * .5f;
    Box b = {p.x, p.y, c * half + 13 + (station ? 10 : 0), fabsf(sn) * half + 16, label.name};
    if (!available(b))
        return;
    placed[placed_count++] = b;
    Color ink = trip.theme ? RGB(0xb4c2d6) : RGB(0x637285);
    if (!road) {
        if (label.kind == 6)
            ink = trip.theme ? RGB(0x77c69d) : RGB(0x397e59);
        if (label.kind == 7)
            ink = trip.theme ? RGB(0xdbe2ed) : RGB(0x3d515e);
        if (label.kind == 10)
            ink = trip.theme ? RGB(0xcbd6e9) : RGB(0x536478);
        if (label.kind == 9)
            ink = trip.theme ? RGB(0x72bedf) : RGB(0x277896);
        if (station) {
            ink = trip.theme ? RGB(0xb9aade) : RGB(0x776398);
            rect(p.x - half - 11, p.y - 4, 7, 8, ink);
        }
    }
    Matrix m = {c, -sn, p.x - half * c - 5 * sn, sn, c, p.y - half * sn + 5 * c};
    Matrix halo = m;
    halo.ty += 1;
    text_rotated(font, s, halo, trip.theme ? 0xca142130u : 0xecffffffu);
    text_rotated(font, s, m, ink);
}

static void labels(const int *visible, int count) {
    placed[0] = (Box){575, 67, 152, 64, ~0u};
    placed[1] = (Box){558, 468, 141, 64, ~0u};
    placed[2] = (Box){969, 53, 43, 43, ~0u};
    placed[3] = (Box){909, 510, 114, 26, ~0u};
    placed[4] = (Box){CX, CY, 33, 33, ~0u};
    placed_count = 5;
    for (int group = 0; group < 4; group++) {
        for (int i = 0; i < count; i++) {
            int id = visible[i];
            uint32_t end = drive.tiles[id + 1].labels;
            for (uint32_t j = drive.tiles[id].labels; j < end; j++) {
                Label label = drive.labels[j];
                int rank = label.kind == 10 ? 2 : label.kind > 5 ? 0 : label.kind >= 3 ? 1 : 3;
                if (rank != group)
                    continue;
                label_at(label);
                if (placed_count == ARRAY_LEN(placed))
                    return;
            }
        }
    }
}

static void guide(Color ink, Color sub, Color paper) {
    const Event *sign = drive.signs + drive.sign;
    int angle = abs(sign->angle);
    enum Sprite turn = angle < 8 ? S_AHEAD : angle < 48 ? S_EXIT : angle < 126 ? S_TURN : S_BACK;
    char digits[16];
    unsigned scale = drive.to_sign >= 995 ? 1000 : 1;
    measure_distance(digits, (unsigned)(drive.to_sign + .5f), scale);
    image_at(S_GUIDE_SHADOW, 422, 5, 1, RGB(0x152435));
    image_at(S_GUIDE, 422, 5, 1, paper);
    icon(turn, 476, 66, sign->angle < 0 ? -56 : 56, 56, trip.theme ? RGB(0x4c9aff) : BLUE);
    text(F_DISTANCE, digits, 515, 64, LEFT, ink);
    text(F_UI, scale == 1 ? "米" : "公里", 521 + text_width(F_DISTANCE, digits), 63, LEFT, ink);
    const char *name = name_of(sign->value);
    text(text_width(F_ROAD, name) < 188 ? F_ROAD : F_UI, name, 515, 95, LEFT, sub);
}

static void arrival(Color ink, Color sub, Color paper) {
    char digits[16];
    unsigned scale;
    image_at(S_ARRIVAL_SHADOW, 422, 412, 1, RGB(0x152435));
    image_at(S_ARRIVAL, 422, 412, 1, paper);
    icon(S_PIN, 461, 452, 25, 25, trip.theme ? RGB(0x68abff) : BLUE);
    text(F_ROAD, name_of(drive.legs[drive.next].value), 482, 460, LEFT, ink);
    char line[64];
    unsigned eta = (unsigned)ceilf(drive.next_eta / 60);
    if (!eta)
        eta = 1;
    scale = drive.to_leg >= 995 ? 1000 : 1;
    measure_distance(digits, (unsigned)(drive.to_leg + .5f), scale);
    snprintf(line, sizeof(line), "%s %s   ·   约 %u 分钟", digits, scale == 1 ? "米" : "km", eta);
    text(F_UI, line, 453, 491, LEFT, sub);
}

static void compass(Color ink, Color paper) {
    float x = 969, y = 54;
    icon(S_COMPASS_SHADOW, x, y, 82, 82, RGB(0x152435));
    icon(S_COMPASS, x, y, 82, 82, paper);
    float k = 1 / sqrtf(view.a * view.a + view.b * view.b);
    float dx = -view.b * k, dy = -view.a * k;
    Point arrow[3] = {
        {x + dy * 6, y - dx * 6}, {x + dx * 19, y + dy * 19}, {x - dy * 6, y + dx * 6}};
    polygon(&batch, arrow, 3, RGB(0xf24645));
    arrow[1] = (Point){x - dx * 19, y - dy * 19};
    polygon(&batch, arrow, 3, ink);
    fill(&batch);
}

static Point atlas(Point p) {
    return (Point){(p.x - OVERVIEW_X) * OVERVIEW_SCALE, (p.y - OVERVIEW_Y) * OVERVIEW_SCALE};
}

static void overview(Surface screen, Color ink, Color sub) {
    static bool prepared[2];
    enum { STRIDE = 73 };
    Surface base = sprite(S_ATLAS_0 + trip.theme);
    if (!prepared[trip.theme]) {
        target(base);
        unsigned n = 0;
        if (drive.city->road.count / STRIDE + 2 > ARRAY_LEN(points))
            cruise_fail(0x2105);
        for (unsigned i = 0; i < drive.city->road.count; i += STRIDE)
            points[n++] = atlas(drive.road[i].p);
        points[n++] = points[0];
        stroke(&batch, points, n, 7, trip.theme ? RGB(0x18253a) : WHITE);
        stroke(&batch, points, n, 4, BLUE);
        fill(&batch);
        for (unsigned i = 0; i < drive.city->legs.count; i++) {
            Point p = atlas(drive.road[drive.legs[i].at].p);
            disk(p.x, p.y, 4, BLUE);
            disk(p.x, p.y, 2.5f, WHITE);
        }
        for (unsigned i = 0; i < ARRAY_LEN(overview_titles); i++) {
            const char *s = overview_titles[i].name;
            int x = overview_titles[i].x, y = overview_titles[i].y;
            text(F_MAP, s, x, y + 1, CENTER, trip.theme ? RGB(0x172130) : WHITE);
            text(F_MAP, s, x, y, CENTER, sub);
        }
        finish();
        prepared[trip.theme] = true;
    }
    target(screen);
    view = translate(0, 0);
    clip((Rect){SPLIT, 0, WIDTH - SPLIT, DOCK});
    image_at(S_ATLAS_0 + trip.theme, SPLIT, 0, 1, WHITE);
    submit();
    Point car = atlas(drive.position);
    car.x += SPLIT;
    unsigned n = 0;
    for (unsigned i = 0; i <= drive.at; i += STRIDE) {
        Point p = atlas(drive.road[i].p);
        points[n++] = (Point){SPLIT + p.x, p.y};
    }
    points[n++] = car;
    stroke(&batch, points, n, 3, trip.theme ? RGB(0x7e94ab) : RGB(0x87a5c0));
    fill(&batch);
    icon(S_HALO, car.x, car.y, 64, 64, BLUE);
    icon(S_DISC, car.x, car.y, 25, 25, WHITE);
    icon(S_DISC, car.x, car.y, 17, 17, BLUE);
    text(F_ROAD, "深圳全城巡航", SPLIT + 24, 43, LEFT, ink);
    char stats[80];
    snprintf(stats, sizeof(stats), "第 %u 圈   ·   %u 站   ·   %u km", trip.lap,
             drive.city->legs.count, (unsigned)(drive.length / 1000 + .5f));
    text(F_UI, stats, SPLIT + 24, 72, LEFT, sub);
    char value[16];
    snprintf(value, sizeof(value), "%u%%", (unsigned)(drive.distance * 100 / drive.length));
    text(F_DISTANCE, value, 910, 56, RIGHT, ink);
}

/* Build only the tiles touched by this rotated viewport. A slot may not be
   evicted while another pending blit still samples it. */
static void detail(Surface screen) {
    float kmh = drive.mps * 3.6f;
    float zoom = clampf(.544f - .00189f * kmh, .378f, .544f);
    Point dir = direction_at(3, 14 + drive.mps * .78f);
    view = (Matrix){-dir.y * zoom, dir.x * zoom, CX, -dir.x * zoom, -dir.y * zoom, CY};
    colors = palette[trip.theme];
    if (++stamp == 0) {
        for (unsigned i = 0; i < POOL; i++)
            cache[i].used = 0;
        ++stamp;
    }
    int tx = (int)(drive.position.x / TILE_SIZE), ty = (int)(drive.position.y / TILE_SIZE);
    int count = 0;
    int visible[POOL];
    Surface texture[POOL];
    Matrix transforms[POOL];
    float half = (fabsf(view.a) + fabsf(view.b)) * SIDE;
    for (int y = ty - 2; y <= ty + 2; y++)
        for (int x = tx - 2; x <= tx + 2; x++) {
            Point c = to_screen((Point){(x + .5f) * TILE_SIZE, (y + .5f) * TILE_SIZE});
            if (c.x + half < SPLIT || c.x - half > WIDTH || c.y + half < 0 || c.y - half > DOCK)
                continue;
            if (x < 0 || y < 0 || x >= COLS || y >= ROWS || count >= POOL)
                cruise_fail(0x2104);
            Point o = to_screen((Point){x * TILE_SIZE - 2 * PAD, y * TILE_SIZE - 2 * PAD});
            transforms[count] = (Matrix){2 * view.a, 2 * view.b, o.x, 2 * view.c, 2 * view.d, o.y};
            visible[count] = y * COLS + x;
            texture[count] = get_tile(visible[count]);
            ++count;
        }
    if (draws.tiles)
        finish();
    MARK(1);
    target(screen);
    clip((Rect){SPLIT, 0, WIDTH - SPLIT, DOCK});
    for (int i = 0; i < count; i++)
        blit(texture[i], bounds(texture[i]), transforms[i], WHITE, true);
    MARK(2);
    submit();
    MARK(3);
    route(zoom);
    MARK(4);
    labels(visible, count);
    MARK(5);
    image_at(S_HALO, CX - 48, CY - 48, 1, BLUE);
    image_at(S_CURSOR, CX - 32, CY - 32, 1, WHITE);
}

void draw_map(Surface screen) {
    Color ink = trip.theme ? WHITE : RGB(0x131923);
    Color sub = trip.theme ? RGB(0xc3d1dd) : RGB(0x404954);
    Color paper = trip.theme ? RGB(0x232d3a) : WHITE;
    if (drive.overview) {
        overview(screen, ink, sub);
    } else {
        detail(screen);
        guide(ink, sub, paper);
    }
    arrival(ink, sub, paper);
    MARK(6);
    compass(ink, paper);
    rect(821, 505, 203, 31, trip.theme ? 0xdc1e2836u : 0xd4ffffffu);
    text(F_CREDIT, "© OpenStreetMap contributors", 1014, 525, RIGHT, sub);
    rect(SPLIT, 0, 2, DOCK, 0x1f071423u);
}
