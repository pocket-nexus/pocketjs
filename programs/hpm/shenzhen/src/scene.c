#include <math.h>
#include <stdio.h>
#include "assets.h"
#include "drive.h"

static const Color ink[] = {RGB(0x151a20), RGB(0xf4f6fc)};
static const Color sub[] = {RGB(0x63707e), RGB(0xa4b0c0)};
static const Color blue[] = {BLUE, RGB(0x519eff)};

static void skyline(bool night) {
    /* A low-contrast silhouette sits behind the projected road. */
    Color back = night ? RGB(0x27313f) : RGB(0xeef2f5);
    Color front = night ? RGB(0x303a47) : RGB(0xe7edf2);
    unsigned seed = 777;
    for (int layer = 0; layer < 2; layer++) {
        for (int x = 0; x < SPLIT;) {
            seed = seed * 1664525u + 1013904223u;
            int w = 6 + (seed >> 28), h = 6 + (seed >> 22) % 23;
            if (layer)
                h /= 2;
            rect(x, 219 - h, w, h, layer ? front : back);
            x += w + 3;
        }
    }
    static Path p;
    Point tower[] = {{76, 219}, {80, 181}, {85, 158}, {90, 181}, {94, 219}};
    polygon(&p, tower, ARRAY_LEN(tower), front);
    Point top[] = {{345, 219}, {346, 182}, {357, 170}, {358, 219}};
    polygon(&p, top, ARRAY_LEN(top), front);
    fill(&p);
    rect(0, 219, SPLIT, 5, front);
}

static void instruments(unsigned theme) {
    Surface s = sprite(theme ? S_NIGHT : S_DAY);
    target(s);
    skyline(theme);
    const char *gears[] = {"P", "R", "N", "D"};
    for (int i = 0; i < 4; i++)
        text(F_UI, gears[i], 29 + 25 * i, 33, CENTER, i == 3 ? ink[theme] : RGB(0x969fab));
    Color dim = theme ? RGB(0x515c6b) : RGB(0xd7dce1);
    rect(125, 51, 166, 2, dim);
    rect(208, 50, 1, 4, sub[theme]);
    text(F_UI, "km/h", 208, 160, CENTER, sub[theme]);
    icon(S_WHEEL, 348, 105, 40, 40, blue[theme]);
    text(F_MAP, "自动驾驶", 348, 149, CENTER, blue[theme]);
    icon(S_DISC, 68, 108, 63, 63, RGB(0xeb3a42));
    icon(S_DISC, 68, 108, 54, 54, WHITE);
    Color grey = theme ? RGB(0x8995a2) : RGB(0x82909d);
    rect(356, 18, 31, 16, grey);
    rect(358, 20, 27, 12, theme ? RGB(0x191f29) : WHITE);
    rect(388, 23, 2, 6, grey);
    finish();
}

static void dock(void) {
    Surface base = sprite(S_DOCK);
    target(base);
    icon(S_EV, 42, 32, 38, 38, WHITE);
    rect(78, 17, 1, 30, RGB(0x454950));
    rect(SPLIT, 17, 1, 30, RGB(0x454950));
    icon(S_LOOP, 454, 32, 31, 31, RGB(0x4a9fff));
    text(F_UI, "全城巡航", 479, 38, LEFT, WHITE);
    rect(568, 31, 104, 3, RGB(0x555c65));
    rect(824, 17, 1, 30, RGB(0x454950));
    finish();
}

void cruise_init(void) {
    drive_init();
    assets_init();
    instruments(0);
    instruments(1);
    dock();
}

void draw_dashboard(Surface screen) {
    target(screen);
    road_view();
    clip((Rect){0, 0, SPLIT, DOCK});
    const Sample *here = drive.road + drive.at;
    unsigned theme = trip.theme;
    char value[24];
    unsigned battery = 82 - (unsigned)(drive.distance * .000222f);
    snprintf(value, sizeof(value), "%u%%", battery);
    text(F_UI, value, 346, 32, RIGHT, ink[theme]);
    rect(359, 21, battery * .25f, 10, RGB(0x12b275));
    snprintf(value, sizeof(value), "%u", here->limit);
    text(F_LIMIT, value, 68, 116, CENTER, RGB(0x17191b));
    snprintf(value, sizeof(value), "%u", trip.speed_kmh);
    text(F_SPEED, value, 208, 134, CENTER, ink[theme]);
    float accel = drive.road[(drive.at + 2) % drive.city->road.count].cm_s * .01f - drive.mps;
    if (drive.wait > 0)
        accel = 0;
    if (accel < -.12f)
        rect(208 + clampf(accel * 12, -82, 0), 51, clampf(-accel * 12, 0, 82), 2, RGB(0x159659));
    else
        rect(208, 51, clampf(drive.mps * 1.3f + accel * 7, 0, 82), 2, ink[theme]);
    if (drive.wait > 0) {
        snprintf(value, sizeof(value), "%u s", (unsigned)ceilf(drive.wait));
        text(F_UI, value, 208, 186, CENTER, RGB(0xf04543));
    }
}

static void dock_values(void) {
    clip((Rect){0, DOCK, WIDTH, HEIGHT - DOCK});
    const Sample *here = drive.road + drive.at;
    char line[64];
    snprintf(line, sizeof(line), "深圳 · %s", name_of(here->district));
    text(F_UI, line, 100, 575, LEFT, RGB(0xbbc5cf));
    const char *name = name_of(here->name);
    text(text_width(F_UI, name) < 170 ? F_UI : F_MAP, name, 390, 575, RIGHT, WHITE);
    float progress = drive.distance / drive.length;
    rect(568, 567, 104 * progress, 3, RGB(0x308eff));
    disk(568 + 104 * progress, 568, 4, RGB(0x60aaff));
    char km[16];
    measure_distance(km, trip.distance_m, 1000);
    snprintf(line, sizeof(line), "%s / %u km", km, (unsigned)(drive.length / 1000 + .5f));
    text(F_UI, line, 689, 574, LEFT, RGB(0xd2dae4));
    snprintf(line, sizeof(line), "模拟  %u×", trip.rate);
    text(F_UI, line, 878, 574, CENTER, RGB(0xc3cdd8));
    unsigned now = (9 * 60 + 41 + (unsigned)(drive.seconds / 60)) % (24 * 60);
    snprintf(line, sizeof(line), "%02u:%02u", now / 60, now % 60);
    text(F_LIMIT, line, 996, 576, RIGHT, WHITE);
}

void cruise_frame(Surface screen, float seconds, unsigned buttons) {
    advance(seconds, buttons);
    /* Carry the static dock on PDMA while the GPU renders both moving
       regions. The two engines write disjoint rows. */
    Surface base = sprite(S_DOCK);
    copy_async(screen, 0, DOCK, base, bounds(base));
    target(screen);
    image_at(trip.theme ? S_NIGHT : S_DAY, 0, 0, 1, WHITE);
    MARK(0);
    draw_map(screen);
    MARK(7);
    submit();
    MARK(8);
    draw_dashboard(screen);
    MARK(9);
    copy_wait();
    MARK(10);
    dock_values();
    MARK(11);
}
