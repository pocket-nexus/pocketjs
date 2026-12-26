#include <math.h>
#include <string.h>
#include "drive.h"

_Static_assert(sizeof(City) == 88 && sizeof(Sample) == 20 && sizeof(Label) == 8 &&
                   sizeof(Event) == 8 && sizeof(Tile) == 8,
               "city.bin layout");
extern const uint8_t city_start[], city_end[];
#ifdef CRUISE_CITY_IN_RAM
/* A RAM-loaded program already has an aligned, resident city section. */
#define city_data city_start
#else
/* Keep the current street network cached in DDR instead of reading random
   NOR addresses in the rendering loop. */
static uint8_t city_data[5 << 20] __attribute__((aligned(64)));
#endif
Drive drive;
Trip trip;

static const void *section(Span s, unsigned size) {
    if (s.offset > drive.city->bytes || !s.count ||
        s.count > (drive.city->bytes - s.offset) / size || (s.offset & 3))
        cruise_fail(0x1102);
    return city_data + s.offset;
}

const char *name_of(unsigned id) {
    if (id >= drive.city->names.count || drive.names[id] >= drive.city->strings.count)
        cruise_fail(0x1103);
    return drive.strings + drive.names[id];
}

static unsigned wrap(int i) {
    int n = (int)drive.city->road.count;
    return (unsigned)(i < 0 ? i + n : i >= n ? i - n : i);
}

static Point interpolate(unsigned i, float f) {
    Point a = drive.road[i].p, b = drive.road[wrap(i + 1)].p;
    return (Point){mixf(a.x, b.x, f), mixf(a.y, b.y, f)};
}

Point position_at(float ahead) {
    float t = drive.part + ahead / drive.city->step;
    int offset = (int)floorf(t);
    return interpolate(wrap((int)drive.at + offset), t - offset);
}

Point direction_at(float ahead, float radius) {
    Point a = position_at(ahead - radius), b = position_at(ahead + radius);
    float dx = b.x - a.x, dy = b.y - a.y;
    float len = sqrtf(dx * dx + dy * dy);
    if (len < .01f)
        return (Point){0, -1};
    return (Point){dx / len, dy / len};
}
float cross(Point a, Point b) {
    return a.x * b.y - a.y * b.x;
}

static unsigned next_event(const Event *events, unsigned count, unsigned at) {
    unsigned lo = 0, hi = count;
    while (lo < hi) {
        unsigned mid = (lo + hi) / 2;
        if (events[mid].at <= at)
            lo = mid + 1;
        else
            hi = mid;
    }
    return lo == count ? 0 : lo;
}

static float metres_to(unsigned at) {
    return (wrap((int)at - (int)drive.at) - drive.part) * drive.city->step;
}

static void update(void) {
    const City *c = drive.city;
    unsigned i = drive.at;
    drive.next = next_event(drive.legs, c->legs.count, i);
    drive.sign = next_event(drive.signs, c->signs.count, i);
    drive.light = next_event(drive.signals, c->lights.count, i);
    Event signal = drive.signals[drive.light];
    float v0 = drive.road[i].cm_s * .01f, v1 = drive.road[wrap(i + 1)].cm_s * .01f;
    float hold = (i + 1 == signal.at) ? signal.value : 0;
    drive.wait = fmaxf(hold - drive.phase, 0);
    drive.red = signal.value && (!(i + 1 == signal.at) || drive.wait > 0);
    float t = fmaxf(0, drive.phase - hold);
    /* Acceleration is constant between two adjacent arc-length samples. */
    float a = (v1 * v1 - v0 * v0) / (2 * c->step);
    drive.mps = fmaxf(0, v0 + a * t);
    drive.part = clampf((v0 + drive.mps) * .5f * t / c->step, 0, 1);
    drive.position = interpolate(i, drive.part);
    drive.forward = direction_at(0, 10);
    drive.seconds = drive.road[i].arrival + drive.phase;
    drive.distance = (i + drive.part) * c->step;
    drive.to_leg = metres_to(drive.legs[drive.next].at);
    drive.next_eta = drive.road[drive.legs[drive.next].at].arrival - drive.seconds;
    if (!drive.next)
        drive.next_eta += c->duration;
    drive.to_light = metres_to(signal.at);
    drive.to_sign = metres_to(drive.signs[drive.sign].at);
    trip.distance_m = (uint32_t)drive.distance;
    trip.speed_kmh = (uint32_t)(drive.mps * 3.6f + .5f);
    trip.leg = (drive.next + c->legs.count - 1) % c->legs.count;
    trip.lights = drive.to_light > 140 ? 0 : drive.red ? 2 : 1;
}

void seek_point(unsigned i) {
    if (i >= drive.city->road.count)
        cruise_fail(0x1104);
    drive.at = i;
    drive.phase = 0;
    update();
}

void advance(float seconds, unsigned buttons) {
    if (buttons & KEY_OVERVIEW)
        drive.overview = !drive.overview;
    if (buttons & KEY_THEME)
        trip.theme = !trip.theme;
    if (buttons & KEY_SPEED)
        trip.rate = trip.rate == 1 ? 4 : trip.rate == 4 ? 12 : 1;
    if (buttons & KEY_SKIP) {
        if (!drive.next)
            ++trip.lap;
        seek_point(drive.legs[drive.next].at);
    }
    drive.phase += seconds * trip.rate;
    while (true) {
        unsigned i = drive.at;
        unsigned next = wrap(i + 1);
        float end = next ? drive.road[next].arrival : drive.city->duration;
        float span = end - drive.road[i].arrival;
        if (span <= 0)
            cruise_fail(0x1105);
        if (drive.phase < span)
            break;
        drive.phase -= span;
        drive.at = next;
        if (!next)
            ++trip.lap;
    }
    update();
}

void drive_init(void) {
    size_t bytes = (uintptr_t)city_end - (uintptr_t)city_start;
#ifdef CRUISE_CITY_IN_RAM
    if (bytes < sizeof(City))
        cruise_fail(0x1100);
#else
    if (bytes > sizeof(city_data) || bytes < sizeof(City))
        cruise_fail(0x1100);
    memcpy(city_data, city_start, bytes);
#endif
    const City *c = drive.city = (const City *)city_data;
    if (c->magic != 0x31435a53 || bytes != c->bytes || c->tiles.count != COLS * ROWS + 1 ||
        c->road.count < 1000 || !(c->step >= 5 && c->step <= 7))
        cruise_fail(0x1101);
    drive.road = section(c->road, sizeof(Sample));
    drive.legs = section(c->legs, sizeof(Event));
    drive.signs = section(c->signs, sizeof(Event));
    drive.signals = section(c->lights, sizeof(Event));
    drive.tiles = section(c->tiles, sizeof(Tile));
    drive.labels = section(c->labels, sizeof(Label));
    drive.shapes = section(c->shapes, 1);
    drive.names = section(c->names, sizeof(uint32_t));
    drive.strings = section(c->strings, 1);
    drive.length = c->step * c->road.count;
    trip = (Trip){.lap = 1, .rate = 1};
    seek_point(0);
}

/* A short action is emitted on release. A long press fires once and
   consumes that release, including across the timer's 32-bit wrap. */
unsigned read_keys(unsigned raw, uint32_t now) {
    static unsigned sampled, down, held;
    static uint32_t changed[2], pressed[2];
    unsigned result = 0;
    for (unsigned i = 0; i < 2; i++) {
        unsigned bit = 1u << i;
        if ((raw ^ sampled) & bit)
            changed[i] = now;
        if (((raw ^ down) & bit) && now - changed[i] >= 30000) {
            if (raw & bit) {
                pressed[i] = now;
                down |= bit;
            } else {
                if (!(held & bit))
                    result |= bit;
                held &= ~bit;
                down &= ~bit;
            }
        }
        if ((down & bit) && !(held & bit) && now - pressed[i] >= 800000) {
            result |= bit << 2;
            held |= bit;
        }
    }
    sampled = raw;
    return result;
}
