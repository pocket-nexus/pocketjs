#pragma once
#include <stdbool.h>
#include <stdint.h>
#include <stddef.h>

enum { WIDTH = 1024, HEIGHT = 600, SPLIT = 416, DOCK = 536 };
typedef uint32_t Color; /* straight 0xAARRGGBB, converted at the backend boundary */
typedef struct {
    float x, y;
} Point;
typedef struct {
    int x, y, w, h;
} Rect;
typedef struct {
    float a, b, tx, c, d, ty;
} Matrix;
typedef enum { RGB565, ARGB32, ALPHA8, TILED565 } Format;
typedef struct {
    void *data;
    int w, h, pitch;
    Format format;
} Surface;
typedef struct {
    uint32_t opcode;
    float x, y;
} Vertex;
enum { MOVE = 2, LINE = 4, MAX_VERTICES = 2048 };
typedef struct {
    unsigned count;
    Color color;
    Vertex v[MAX_VERTICES + 1];
} Path;
typedef struct {
    uint32_t paths, vertices, blits, transfers, tiles;
} DrawStats;
extern DrawStats draws;
#define RGB(hex) ((Color)(0xff000000u | (hex)))
#define ARRAY_LEN(a) (sizeof(a) / sizeof((a)[0]))
static inline Matrix translate(float x, float y) {
    return (Matrix){1, 0, x, 0, 1, y};
}
static inline Rect bounds(Surface s) {
    return (Rect){0, 0, s.w, s.h};
}
static inline float clampf(float x, float a, float b) {
    return x < a ? a : x > b ? b : x;
}
static inline float mixf(float a, float b, float k) {
    return a + (b - a) * k;
}

/* Backends share the same geometry and assets. All surfaces are 64-byte aligned. */
void paint_init(void);
Surface surface(int w, int h, Format format);
void target(Surface dst);
void clip(Rect bounds);
void clear(Color color);
void fill(Path *path);
void blit(Surface source, Rect rect, Matrix transform, Color tint, bool smooth);
void copy_async(Surface dst, int x, int y, Surface src, Rect r);
void copy_wait(void);
void finish(void);
void cruise_fail(unsigned code) __attribute__((noreturn));
uint32_t microseconds(void);
void polygon(Path *path, const Point *points, unsigned count, Color color);
void stroke(Path *path, const Point *points, unsigned count, float width, Color color);
void rect(float x, float y, float w, float h, Color color);
void disk(float x, float y, float r, Color color);

enum { KEY_SPEED = 1, KEY_SKIP = 2, KEY_THEME = 4, KEY_OVERVIEW = 8 };
typedef struct {
    uint32_t distance_m, speed_kmh, leg, lap, rate, theme, lights;
} Trip;
extern Trip trip;
void cruise_init(void);
void cruise_frame(Surface screen, float seconds, unsigned buttons);
void submit(void);
#ifdef CRUISE_PROFILE
extern uint32_t timing[12];
#define MARK(id) (timing[id] = microseconds())
#else
#define MARK(id) ((void)0)
#endif
