/* Software reference backend. The EVK build links only board/gc555.c. */
#include <cairo.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>
#include "paint.h"

static cairo_t *ctx;
static cairo_surface_t *wrap(Surface s) {
    cairo_format_t f = (s.format == RGB565 || s.format == TILED565) ? CAIRO_FORMAT_RGB16_565
                       : s.format == ALPHA8                         ? CAIRO_FORMAT_A8
                                                                    : CAIRO_FORMAT_ARGB32;
    cairo_surface_t *img = cairo_image_surface_create_for_data(s.data, f, s.w, s.h, s.pitch);
    if (cairo_surface_status(img))
        cruise_fail(0x4100);
    return img;
}

uint32_t microseconds(void) {
    struct timespec t;
    clock_gettime(CLOCK_MONOTONIC, &t);
    return (uint32_t)(t.tv_sec * 1000000 + t.tv_nsec / 1000);
}
void cruise_fail(unsigned code) {
    fprintf(stderr, "Error 0x%x\n", code);
    abort();
}
void paint_init(void) {}
Surface surface(int w, int h, Format f) {
    int pitch = ((w + 15) & ~15) * (f == ARGB32 ? 4 : f == ALPHA8 ? 1 : 2);
    void *data = aligned_alloc(64, ((size_t)pitch * h + 63) & ~(size_t)63);
    if (!data)
        cruise_fail(0x4101);
    memset(data, 0, (size_t)pitch * h);
    return (Surface){data, w, h, pitch, f};
}
void target(Surface s) {
    if (ctx)
        cairo_destroy(ctx);
    cairo_surface_t *image = wrap(s);
    ctx = cairo_create(image);
    cairo_surface_destroy(image);
}
void clip(Rect r) {
    cairo_reset_clip(ctx);
    cairo_rectangle(ctx, r.x, r.y, r.w, r.h);
    cairo_clip(ctx);
}
static void color(Color c) {
    cairo_set_source_rgba(ctx, ((c >> 16) & 255) / 255., ((c >> 8) & 255) / 255., (c & 255) / 255.,
                          (c >> 24) / 255.);
}
void clear(Color c) {
    color(c);
    cairo_paint(ctx);
}
void finish(void) {
    if (cairo_status(ctx))
        cruise_fail(0x4102);
    cairo_surface_flush(cairo_get_target(ctx));
}
void fill(Path *p) {
    if (!p->count)
        return;
    color(p->color);
    for (unsigned i = 0; i < p->count; i++) {
        Vertex v = p->v[i];
        if (v.opcode == MOVE)
            cairo_move_to(ctx, v.x, v.y);
        else
            cairo_line_to(ctx, v.x, v.y);
    }
    cairo_fill(ctx);
    draws.paths++;
    draws.vertices += p->count;
    p->count = 0;
}
void blit(Surface s, Rect r, Matrix m, Color tint, bool smooth) {
    cairo_save(ctx);
    cairo_matrix_t mat = {m.a, m.c, m.b, m.d, m.tx, m.ty};
    cairo_transform(ctx, &mat);
    cairo_surface_t *img = wrap(s);
    cairo_surface_t *sub = cairo_surface_create_for_rectangle(img, r.x, r.y, r.w, r.h);
    cairo_surface_destroy(img);
    cairo_pattern_t *pat = cairo_pattern_create_for_surface(sub);
    cairo_surface_destroy(sub);
    cairo_pattern_set_filter(pat, smooth ? CAIRO_FILTER_BILINEAR : CAIRO_FILTER_NEAREST);
    if (s.format == ALPHA8) {
        color(tint);
        cairo_mask(ctx, pat);
    } else {
        float alpha = (tint >> 24) / 255.f;
        if ((tint & 0xffffff) != 0xffffff) {
            cairo_push_group(ctx);
            cairo_set_source(ctx, pat);
            cairo_paint(ctx);
            cairo_set_operator(ctx, CAIRO_OPERATOR_MULTIPLY);
            color(tint | 0xff000000);
            cairo_paint(ctx);
            cairo_set_operator(ctx, CAIRO_OPERATOR_DEST_IN);
            cairo_set_source(ctx, pat);
            cairo_paint(ctx);
            cairo_pop_group_to_source(ctx);
        } else {
            cairo_set_source(ctx, pat);
        }
        cairo_paint_with_alpha(ctx, alpha);
    }
    cairo_pattern_destroy(pat);
    cairo_restore(ctx);
    draws.blits++;
}
void copy_async(Surface dst, int x, int y, Surface src, Rect r) {
    for (int row = 0; row < r.h; row++)
        memcpy((char *)dst.data + (y + row) * dst.pitch + x * 2,
               (char *)src.data + (r.y + row) * src.pitch + r.x * 2, (size_t)r.w * 2);
    draws.transfers++;
}
void copy_wait(void) {}
void write_png(Surface screen, const char *path) {
    cairo_surface_t *img = wrap(screen);
    if (cairo_surface_write_to_png(img, path))
        cruise_fail(0x4103);
    cairo_surface_destroy(img);
}
void submit(void) {}
