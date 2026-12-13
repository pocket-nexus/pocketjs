#pragma once
#include "assets.h"
#include "drive.h"

enum { PANEL = 194, BAR = 242, LCD_W = 480, LCD_H = 272, MAP_W = LCD_W - PANEL };
enum { TEX_RGBA, TEX_565, TEX_T8 };
enum { LINEAR = 1, OPAQUE = 2 };
typedef struct {
    const uint8_t *pixels;
    const uint32_t *palette;
    uint32_t w, h, format, flags;
} Texture;
typedef struct {
    float u, v;
    uint32_t color;
    float x, y, z;
} GeVertex;
_Static_assert(sizeof(GeVertex) == 24, "GE vertex format");
typedef struct {
    uint32_t vertices, batches, clips, tiles, labels;
} FrameStats;
extern FrameStats frame_stats;
extern const uint8_t art_start[], fonts_start[];
extern const uint32_t palettes[2][256];
extern const Texture icons, atlas[2], letters;

bool inflate_tile(uint8_t *dst, unsigned size, const uint8_t *source, unsigned count);
void ge_clip(int x, int y, int end_x, int end_y);
void ge_submit(const Texture *source, const GeVertex *v, unsigned count, bool rectangles);
void ge_publish(const void *bytes, unsigned length);

void flush(void);
void scissors(int x, int y, int right, int bottom);
void triangle(Point a, Point b, Point c, Color color);
void box(float x, float y, float w, float h, Color color);
void ribbon(const Point *p, unsigned n, float width, Color color);
void quad(const Texture *texture, Rect uv, Point a, Point b, Point c, Point d, Color tint);
void bitmap(const Texture *texture, Rect uv, float x, float y, float w, float h, Color tint);
void stamp(unsigned id, float cx, float cy, float w, float h, Color tint);
void navigation(void);
void render_cruise(void);
void init_cruise(void);
void cruise_step(uint32_t us, unsigned command, uint32_t *out);
const char *cruise_name(unsigned id);
