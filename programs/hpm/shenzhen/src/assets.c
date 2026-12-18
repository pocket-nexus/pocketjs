#include <math.h>
#include <stdio.h>
#include <string.h>
#include "assets.h"

extern const uint8_t art_start[], art_end[];
typedef struct {
    uint32_t magic, bytes, count, glyphs;
} Atlas;
typedef struct {
    uint32_t w, h, format, offset;
} Bitmap;
typedef struct {
    uint32_t key;
    uint16_t x, y, w, h;
    int16_t dx, dy;
    uint16_t advance, pad;
} Glyph;
static Surface surfaces[SPRITES];
static Glyph glyphs[8192];
static unsigned count;

void assets_init(void) {
    const Atlas *a = (const Atlas *)art_start;
    size_t size = (uintptr_t)art_end - (uintptr_t)art_start;
    if (a->magic != 0x31545241 || a->bytes != size || a->count != SPRITES ||
        a->glyphs > ARRAY_LEN(glyphs))
        cruise_fail(0x1300);
    const Bitmap *b = (const Bitmap *)(a + 1);
    count = a->glyphs;
    if (size < sizeof(Atlas) + SPRITES * sizeof(Bitmap) + count * sizeof(Glyph))
        cruise_fail(0x1301);
    memcpy(glyphs, b + SPRITES, count * sizeof(Glyph));
    for (int i = 0; i < SPRITES; i++) {
        if (b[i].w % 16 || b[i].format > ALPHA8)
            cruise_fail(0x1302);
        Surface s = surface(b[i].w, b[i].h, (Format)b[i].format);
        unsigned bytes = s.h * s.pitch;
        if (b[i].offset > size || bytes > size - b[i].offset)
            cruise_fail(0x1303);
        memcpy(s.data, art_start + b[i].offset, bytes);
        surfaces[i] = s;
    }
}

Surface sprite(enum Sprite id) {
    return surfaces[id];
}

void image_at(enum Sprite id, float x, float y, float scale, Color tint) {
    Surface s = sprite(id);
    blit(s, bounds(s), (Matrix){scale, 0, x, 0, scale, y}, tint, scale != 1);
}

void icon(enum Sprite id, float cx, float cy, float w, float h, Color tint) {
    Surface s = sprite(id);
    Matrix m = {w / s.w, 0, cx - w * .5f, 0, h / s.h, cy - h * .5f};
    blit(s, bounds(s), m, tint, true);
}

static const Glyph *next(enum Font font, const char **s) {
    const unsigned char *p = (const unsigned char *)*s;
    unsigned cp = *p++;
    if (cp >= 0xc0) {
        unsigned extra = cp < 0xe0 ? 1 : cp < 0xf0 ? 2 : 3;
        cp &= 0x3fu >> extra;
        while (extra-- && (*p & 0xc0) == 0x80)
            cp = (cp << 6) | (*p++ & 63);
    }
    *s = (const char *)p;
    unsigned key = cp | ((unsigned)font << 21);
    unsigned lo = 0, hi = count;
    while (lo < hi) {
        unsigned m = (lo + hi) >> 1;
        if (glyphs[m].key < key)
            lo = m + 1;
        else
            hi = m;
    }
    return lo < count && glyphs[lo].key == key ? &glyphs[lo] : NULL;
}

float text_width(enum Font f, const char *s) {
    unsigned width = 0;
    while (*s) {
        const Glyph *g = next(f, &s);
        if (g)
            width += g->advance;
    }
    return width * .0625f;
}

void text_rotated(enum Font f, const char *s, Matrix m, Color color) {
    float pen = 0;
    bool smooth = m.b != 0 || m.c != 0 || m.a != 1 || m.d != 1;
    while (*s) {
        const Glyph *g = next(f, &s);
        if (!g)
            continue;
        if (g->w > 1 && g->h > 1) {
            float x = pen + g->dx, y = g->dy;
            Matrix t = m;
            t.tx += x * m.a + y * m.b;
            t.ty += x * m.c + y * m.d;
            if (!smooth) {
                t.tx = roundf(t.tx);
                t.ty = roundf(t.ty);
            }
            Rect r = {g->x, g->y, g->w, g->h};
            blit(sprite(S_TEXT), r, t, color, smooth);
        }
        pen += g->advance * .0625f;
    }
}

void text(enum Font f, const char *s, float x, float y, enum Align align, Color color) {
    if (align != LEFT)
        x -= text_width(f, s) * (align == CENTER ? .5f : 1.f);
    text_rotated(f, s, translate(x, y), color);
}

/* The caller reserves at least 16 bytes. Avoid a floating-point printf
   dependency on the MCU. Values in kilometres have one decimal digit. */
void measure_distance(char *digits, unsigned metres, unsigned scale) {
    if (scale == 1000) {
        unsigned v = (metres + 50) / 100;
        snprintf(digits, 16, "%u.%u", v / 10, v % 10);
    } else {
        unsigned quant = metres >= 100 ? 10 : 1;
        snprintf(digits, 16, "%u", ((metres + quant / 2) / quant) * quant);
    }
}
