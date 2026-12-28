#include <math.h>
#include "assets.h"
#include "drive.h"

static const float lane = 3.55f;
static Path strips;
typedef struct {
    float x, y, scale;
} Section;
static const float depths[] = {-5, -3, -1, 1,  3,  5,  7,  10,  13,  16, 20,
                               25, 31, 38, 46, 56, 69, 85, 110, 151, 220};
static Section road[ARRAY_LEN(depths)];

static Section project(float z) {
    /* Project a 4.1 m camera behind the subject. Bound the vanishing
       point on hairpins without moving the car off its own lane. */
    Point p = position_at(z);
    Point offset = {p.x - drive.position.x, p.y - drive.position.y};
    float k = 552 / (11 + z);
    float dx = cross(drive.forward, offset) * k * 1.36f;
    dx = dx / sqrtf(1 + dx * dx / (153 * 153));
    return (Section){SPLIT * .5f + dx, 201 + 4.1f * k, k};
}

static Point across(Section s, float x) {
    return (Point){s.x + x * s.scale, s.y};
}

static void band(Section near, Section far, float left, float right, Color color) {
    Point p[] = {across(near, left), across(near, right), across(far, right), across(far, left)};
    polygon(&strips, p, 4, color);
}

static void range_strip(float left, float right, Color color, unsigned begin) {
    Point p[ARRAY_LEN(depths) * 2];
    unsigned n = ARRAY_LEN(road) - begin;
    for (unsigned i = 0; i < n; i++) {
        p[i] = across(road[i + begin], left);
        p[2 * n - 1 - i] = across(road[i + begin], right);
    }
    polygon(&strips, p, 2 * n, color);
}

static void strip(float left, float right, Color color) {
    range_strip(left, right, color, 0);
}

/* Dashes and road furniture are anchored in world metres. All project
   through the same camera as the road centre and surrounding vehicles. */
static void dashes(float offset, float phase) {
    Color line = trip.theme ? RGB(0x8e99a8) : WHITE;
    for (float z = -5 - phase; z < 135; z += 11) {
        if (z + 4.9f <= -5)
            continue;
        Section a = project(fmaxf(-5, z)), b = project(z + 4.9f);
        band(a, b, offset - .073f, offset + .073f, line);
    }
}

static void guidance(void) {
    Color bright = trip.theme ? RGB(0x369cff) : RGB(0x1175ff);
    for (unsigned i = 0; i + 1 < ARRAY_LEN(road); i++) {
        float d = depths[i];
        float fade = clampf((d + 3) * .12f, 0, 1) * clampf((100 - d) * .017f, 0, 1);
        Color c = (bright & 0xffffffu) | ((unsigned)(fade * 143) << 24);
        if (fade > 0)
            band(road[i], road[i + 1], -1.03f, 1.03f, c);
    }
    range_strip(-1.075f, -.96f, bright, 2);
    range_strip(.96f, 1.075f, bright, 2);
    fill(&strips);
}

static void crossing(void) {
    float z = drive.to_light;
    if (z > 105)
        return;
    float left = -lane * 1.41f, right = lane * 1.41f;
    if (z > 2)
        band(project(z - 4), project(z - 3.63f), left, right, trip.theme ? RGB(0x7b8a98) : WHITE);
    for (float x = left; x < right; x += .81f)
        band(project(z - 1.55f), project(z + 1.55f), x, x + .36f,
             trip.theme ? RGB(0x708091) : WHITE);
    fill(&strips);
}

static void traffic_light(void) {
    if (!trip.lights)
        return;
    Section s = project(drive.to_light);
    float size = clampf(60 / (1 + drive.to_light * .044f), 13, 37);
    float y = fmaxf(202, s.y - 5.6f * s.scale);
    float x = s.x + clampf(s.scale * 2.05f, 20, 70);
    float r = size * .19f;
    Color housing = RGB(0x2c3541);
    rect(x - r, y - size * .5f + r, r * 2, size - r * 2, housing);
    disk(x, y - size * .5f + r, r, housing);
    disk(x, y + size * .5f - r, r, housing);
    for (int i = -1; i <= 1; i++) {
        bool on = (drive.red && i == -1) || (!drive.red && i == 1);
        Color c = on ? (drive.red ? RGB(0xff3328) : RGB(0x03df83)) : RGB(0x121a25);
        disk(x, y + size * i * .302f, r * .69f, c);
        if (on)
            icon(S_GLOW, x, y + size * i * .302f, r * 4, r * 4, (c & 0xffffffu) | 0x60000000);
    }
}

typedef struct {
    float z, lateral;
    enum Sprite model;
} Vehicle;

static void vehicle(Vehicle v, bool ego) {
    Section s = project(v.z);
    float x = s.x + s.scale * v.lateral;
    float size = s.scale * (ego ? 3.72f : 3.43f);
    if (x + size * .5f < 0 || x - size * .5f > SPLIT)
        return;
    float y = s.y - .45f * s.scale;
    float turn = cross(drive.forward, direction_at(v.z + 7, 9));
    int pose = (int)(clampf(fabsf(turn) * 17, 0, 7) + .5f);
    if (!ego)
        pose = (pose + 1) / 3;
    Color tint = trip.theme ? (ego ? RGB(0xd1daeb) : RGB(0x9eadc0)) : WHITE;
    icon(S_CONTACT, x, s.y + s.scale * .18f, size * .9f, size * .55f,
         ego ? 0xb600132au : 0x8209192bu);
    icon(v.model + pose, x, y, turn < 0 ? -size : size, size, tint);
    if (ego && (drive.wait > 0 ||
                drive.road[(drive.at + 2) % drive.city->road.count].cm_s + 8 < drive.mps * 100)) {
        for (int side = -1; side <= 1; side += 2)
            icon(S_GLOW, x + side * size * .215f + size * clampf(turn * .35f, -.09f, .09f),
                 y + size * .168f, size * .29f, size * .14f, 0xcbff2406u);
    }
}

void road_view(void) {
    const Sample *sample = drive.road + drive.at;
    unsigned lanes = sample->flags & LANES;
    float left = lanes >= 3 ? -1.5f : -.5f;
    float right = lanes >= 2 ? 1.5f : .5f;
    for (unsigned i = 0; i < ARRAY_LEN(road); i++)
        road[i] = project(depths[i]);
    clip((Rect){0, 181, SPLIT, DOCK - 181});
    strip((left - .17f) * lane, (right + .17f) * lane, trip.theme ? 0x75101821 : 0x519aa8b9);
    strip((left - .16f) * lane, (right + .16f) * lane, trip.theme ? 0xcc25303d : 0x90d3dbe4);
    Color edge = trip.theme ? RGB(0x939ba3) : RGB(0xf6f8fa);
    strip(left * lane - .09f, left * lane + .09f, edge);
    strip(right * lane - .09f, right * lane + .09f, edge);
    float phase = fmodf(drive.distance + 2, 11);
    if (lanes >= 3)
        dashes(-.5f * lane, phase);
    if (lanes >= 2)
        dashes(.5f * lane, phase);
    fill(&strips);
    if (sample->flags & (BRIDGE | TUNNEL)) {
        Color rail = trip.theme ? RGB(0x445365) : RGB(0xb3c0cb);
        for (int side = -1; side <= 1; side += 2) {
            float x = ((side < 0 ? left : right) + .205f * side) * lane;
            strip(x - .21f, x + .21f, rail);
        }
        fill(&strips);
    }
    crossing();
    guidance();

    /* Relative motion follows the odometer, including while stopped. */
    float a = drive.distance;
    Vehicle others[5];
    unsigned n = 0;
    bool green = !drive.red || drive.to_light > 105;
    float lead = 35 + 8 * sinf(a * .005f);
    if (drive.red)
        lead += fmaxf(0, 180 - drive.to_light) * .96f;
    else
        lead += fmaxf(0, 38 - drive.mps * 3.6f) * 1.6f;
    if (lead < 113)
        others[n++] = (Vehicle){lead, 0, S_CROSSOVER_0};
    if (lanes >= 3) {
        others[n++] = (Vehicle){-13 + fmodf(24 + a * .145f, 102), -lane, S_CROSSOVER_0};
        others[n++] = (Vehicle){-13 + fmodf(75 + a * .145f, 102), -lane, S_VAN_0};
    }
    if (lanes >= 2) {
        others[n++] = (Vehicle){94 - fmodf(72 + a * .094f, 106), lane, S_VAN_0};
        others[n++] = (Vehicle){94 - fmodf(19 + a * .094f, 106), lane, S_CROSSOVER_0};
    }
    for (unsigned i = 0; i < n; i++)
        for (unsigned j = i + 1; j < n; j++) {
            if (others[i].z < others[j].z) {
                Vehicle tmp = others[i];
                others[i] = others[j];
                others[j] = tmp;
            }
        }
    for (unsigned i = 0; i < n; i++) {
        if (others[i].z < -5)
            continue;
        if (!green && others[i].z >= drive.to_light - 4 && others[i].z < drive.to_light + 6)
            continue;
        vehicle(others[i], false);
    }
    icon(S_FOG, 208, 239, 416, 60, trip.theme ? RGB(0x27313f) : RGB(0xe7edf2));
    traffic_light();
    vehicle((Vehicle){0, 0, S_CAR_0}, true);
}
