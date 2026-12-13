/* The display, VG-Lite and PDMA share the non-cacheable DDR window. */
#include <math.h>
#include <string.h>
#include "FreeRTOS.h"
#include "task.h"
#include "board.h"
#include "hpm_pdma_drv.h"
#include "vg_lite.h"
#include "paint.h"

#define VG(call)                                                                                   \
    do {                                                                                           \
        vg_lite_error_t result = (call);                                                           \
        if (result != VG_LITE_SUCCESS)                                                             \
            cruise_fail(0xb0000000u | (__LINE__ << 8) | result);                                   \
    } while (0)

static uint8_t pixels[31u << 20] __attribute__((section(".noncacheable.non_init"), aligned(64)));
static size_t used;
static vg_lite_buffer_t dst;
static Rect scissor;
static bool copying;

static uint32_t premul_abgr(Color c) {
    unsigned a = c >> 24;
    unsigned b = ((c & 255) * a + 127) / 255;
    unsigned g = (((c >> 8) & 255) * a + 127) / 255;
    unsigned r = (((c >> 16) & 255) * a + 127) / 255;
    return (a << 24) | (b << 16) | (g << 8) | r;
}

static vg_lite_buffer_t buffer(Surface s) {
    return (vg_lite_buffer_t){.width = s.w,
                              .height = s.h,
                              .stride = s.pitch,
                              .memory = s.data,
                              .address = (uintptr_t)s.data,
                              .tiled = s.format == TILED565 ? VG_LITE_TILED : VG_LITE_LINEAR,
                              .format = (s.format == RGB565 || s.format == TILED565)
                                            ? VG_LITE_BGR565
                                        : s.format == ALPHA8 ? VG_LITE_A8
                                                             : VG_LITE_BGRA8888,
                              .image_mode = VG_LITE_NORMAL_IMAGE_MODE,
                              .transparency_mode = VG_LITE_IMAGE_OPAQUE};
}

Surface surface(int w, int h, Format format) {
    int pitch = ((w + 15) & ~15) * (format == ARGB32 ? 4 : format == ALPHA8 ? 1 : 2);
    size_t size = ((size_t)pitch * h + 63) & ~(size_t)63;
    if (size > sizeof(pixels) - used)
        cruise_fail(0xb001u);
    Surface s = {pixels + used, w, h, pitch, format};
    used += size;
    return s;
}

void vg_lite_bus_error_handler(void) {
    cruise_fail(0xb002u);
}

void paint_init(void) {
    clock_add_to_group(clock_axiv, 0);
    clock_add_to_group(clock_axig, 0);
    clock_add_to_group(clock_gpu0, 0);
    clock_add_to_group(clock_pdma, 0);
    pdma_stop(HPM_PDMA);
    VG(vg_lite_set_command_buffer_size(256u * 1024));
    VG(vg_lite_init(WIDTH, HEIGHT));
}

void clip(Rect r) {
    if (r.x != scissor.x || r.y != scissor.y || r.w != scissor.w || r.h != scissor.h) {
        VG(vg_lite_set_scissor(r.x, r.y, r.x + r.w, r.y + r.h));
        scissor = r;
    }
}
void target(Surface s) {
    dst = buffer(s);
    clip(bounds(s));
}
void clear(Color color) {
    VG(vg_lite_clear(&dst, NULL, premul_abgr(color)));
}
void finish(void) {
    VG(vg_lite_finish());
}

void fill(Path *p) {
    if (!p->count)
        return;
    float l = p->v[0].x, r = l, t = p->v[0].y, b = t;
    for (unsigned i = 1; i < p->count; ++i) {
        float x = p->v[i].x, y = p->v[i].y;
        l = fminf(l, x);
        r = fmaxf(r, x);
        t = fminf(t, y);
        b = fmaxf(b, y);
    }
    if (r > scissor.x && l < scissor.x + scissor.w && b > scissor.y && t < scissor.y + scissor.h) {
        p->v[p->count].opcode = VLC_OP_END;
        vg_lite_path_t path;
        vg_lite_matrix_t identity;
        vg_lite_identity(&identity);
        VG(vg_lite_init_path(&path, VG_LITE_FP32, VG_LITE_HIGH, p->count * sizeof(Vertex) + 4, p->v,
                             l, t, r, b));
        path.add_end = 1;
        VG(vg_lite_draw(&dst, &path, VG_LITE_FILL_NON_ZERO, &identity, VG_LITE_BLEND_SRC_OVER,
                        premul_abgr(p->color)));
        VG(vg_lite_clear_path(&path));
        draws.paths++;
        draws.vertices += p->count;
    }
    p->count = 0;
}

void blit(Surface s, Rect r, Matrix m, Color tint, bool smooth) {
    vg_lite_buffer_t src = buffer(s);
    bool transparent = (s.format == ARGB32 || s.format == ALPHA8) || (tint >> 24) != 255;
    if (s.format == ALPHA8 || tint != 0xffffffffu)
        src.image_mode = VG_LITE_MULTIPLY_IMAGE_MODE;
    if (transparent)
        src.transparency_mode = VG_LITE_IMAGE_TRANSPARENT;
    vg_lite_rectangle_t area = {r.x, r.y, r.w, r.h};
    vg_lite_matrix_t matrix;
    vg_lite_identity(&matrix);
    matrix.m[0][0] = m.a;
    matrix.m[0][1] = m.b;
    matrix.m[0][2] = m.tx;
    matrix.m[1][0] = m.c;
    matrix.m[1][1] = m.d;
    matrix.m[1][2] = m.ty;
    VG(vg_lite_blit_rect(
        &dst, &src, &area, &matrix, transparent ? VG_LITE_BLEND_SRC_OVER : VG_LITE_BLEND_NONE,
        premul_abgr(tint), smooth ? VG_LITE_FILTER_BI_LINEAR : VG_LITE_FILTER_POINT));
    draws.blits++;
}

void copy_wait(void) {
    if (!copying)
        return;
    uint32_t start = microseconds();
    uint32_t status = 0;
    for (;;) {
        hpm_stat_t rc = pdma_check_status(HPM_PDMA, &status);
        if (rc == status_pdma_done)
            break;
        if (rc == status_pdma_error || microseconds() - start > 100000)
            cruise_fail(0xd0000000u | status);
    }
    pdma_stop(HPM_PDMA);
    copying = false;
}

/* A 2D transfer can run while the CPU builds the next set of VG commands.
   The caller must finish prior draws to the source before starting a copy. */
void copy_async(Surface dest, int x, int y, Surface src, Rect r) {
    configASSERT(src.format == RGB565 && dest.format == RGB565);
    configASSERT(x >= 0 && y >= 0 && r.x >= 0 && r.y >= 0 && r.w > 8 && r.h > 8 &&
                 r.x + r.w <= src.w && r.y + r.h <= src.h && x + r.w <= dest.w &&
                 y + r.h <= dest.h);
    copy_wait();
    pdma_config_t cfg;
    pdma_plane_config_t plane;
    pdma_output_config_t out;
    display_yuv2rgb_coef_t coeff;
    const display_pixel_format_t format = display_pixel_format_rgb565;
    pdma_get_default_config(HPM_PDMA, &cfg, format);
    pdma_get_default_plane_config(HPM_PDMA, &plane, format);
    pdma_get_default_yuv2rgb_coef_config(HPM_PDMA, &coeff, format);
    pdma_get_default_output_config(HPM_PDMA, &out, format);
    cfg.enable_plane = pdma_plane_src;
    cfg.block_size = pdma_blocksize_16x16;
    pdma_init(HPM_PDMA, &cfg);
    plane.buffer = (uintptr_t)src.data + r.y * src.pitch + r.x * 2;
    plane.width = r.w;
    plane.height = r.h;
    plane.pitch = src.pitch;
    plane.background = 0;
    pdma_config_planes(HPM_PDMA, &plane, NULL, &coeff);
    out.buffer = (uintptr_t)dest.data + y * dest.pitch + x * 2;
    out.plane[pdma_plane_src].x = 0;
    out.plane[pdma_plane_src].y = 0;
    out.width = out.plane[pdma_plane_src].width = r.w;
    out.height = out.plane[pdma_plane_src].height = r.h;

    out.pitch = dest.pitch;
    out.alphablend.src_alpha = 255;
    out.alphablend.src_alpha_op = display_alpha_op_override;
    out.alphablend.mode = display_alphablend_mode_src;
    pdma_config_output(HPM_PDMA, &out);
    HPM_PDMA->STAT = HPM_PDMA->STAT;
    copying = true;

    __asm volatile("fence w,o" ::: "memory");
    pdma_start(HPM_PDMA);
    draws.transfers++;
}

void submit(void) {
    VG(vg_lite_flush());
}
