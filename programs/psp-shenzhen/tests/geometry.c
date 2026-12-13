/* Run the actual PSP geometry producer against a strict, non-GE sink. */
#include <assert.h>
#include <zlib.h>
#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include "scene.h"

static unsigned total_tiles, samples, peak_vertices, peak_batches, peak_labels;
static unsigned clips, vertices;
void cruise_fail(unsigned code) {
    fprintf(stderr, "scene error 0x%x at sample %u, vertex %u\n", code, drive.at, vertices);
    abort();
}

void ge_clip(int x, int y, int right, int bottom) {
    assert(x >= 0 && right <= LCD_W && x < right && y >= 0 && y < bottom && bottom <= LCD_H);
    clips++;
}

void ge_submit(const Texture *texture, const GeVertex *v, unsigned n, bool rectangles) {
    assert(n > 0 && n % (rectangles ? 2 : 3) == 0);
    if (texture) {
        assert(texture->pixels && (uintptr_t)texture->pixels % 16 == 0);
        assert(texture->w <= 512 && texture->h <= 512);
        assert(!(texture->w & (texture->w-1)) && !(texture->h & (texture->h-1)));
        if (texture->format == TEX_T8)
            assert(texture->palette && (uintptr_t)texture->palette % 16 == 0);
    }
    for (unsigned i = 0; i < n; i++) {
        assert(isfinite(v[i].x) && isfinite(v[i].y));
        assert(fabsf(v[i].x) < 2048 && fabsf(v[i].y) < 2048);
        if (texture) {
            assert(v[i].u >= 0 && v[i].u <= texture->w && v[i].v >= 0 && v[i].v <= texture->h);
        }
    }
    vertices += n;
}

void ge_publish(const void *bytes, unsigned length) {
    assert((uintptr_t)bytes % 64 == 0);
    assert(length == 1024 || length == 65536);
}

static void check_frame(void) {
    clips = vertices = 0;
    render_cruise();
    assert(clips == frame_stats.clips && vertices == frame_stats.vertices);
    assert(vertices && clips && frame_stats.batches);
    if (vertices > peak_vertices)
        peak_vertices = vertices;
    if (frame_stats.batches > peak_batches)
        peak_batches = frame_stats.batches;
    if (frame_stats.labels > peak_labels)
        peak_labels = frame_stats.labels;
    total_tiles += frame_stats.tiles;
    samples++;
}

int main(int argc, char **argv) {
    (void)argv;
    init_cruise();
    uint32_t words[16];
    assert(!*cruise_name(0xffffffffu));
    cruise_step(100000, 1, words);
    assert(drive.seconds > .099f && drive.seconds < .101f && words[15] == 22);
    float before = drive.seconds;
    cruise_step(100000, 64 | 4, words);
    assert(drive.seconds == before);
    cruise_step(100000, 4 | 16 | 32 | 512, words);
    assert(trip.leg == 1 && trip.theme && drive.overview);
    check_frame();
    cruise_step(100000, 12 | 1024, words);
    assert(!trip.leg && !trip.theme && !drive.overview && drive.seconds == 0);
    for (unsigned j = 0; j < 22; j++)
        cruise_step(100000, 512 | 12, words);
    assert(trip.lap == 2 && trip.leg == 0);
    unsigned stride = argc == 1 ? 53 : 1;
    for (unsigned i = 0; i < drive.city->road.count; i += stride) {
        seek_point(i);
        cruise_step(0, 1 | (i&1)*16, words);
        check_frame();
        for (unsigned zoom = 1; zoom <= 2; ++zoom) {
            cruise_step(12000, 12 | (zoom << 7), words);
            check_frame();
        }
        cruise_step(0, 1 | 32 | (i&1)*16, words);
        check_frame();
    }
    seek_point(drive.city->road.count-1);
    cruise_step(0, 32 | 12, words);
    check_frame();
    cruise_step(2000000, 12, words);
    assert(trip.lap == 3 && drive.at < 100);
    printf("%u frames, %u tile loads, peaks %u vertices, %u batches, %u labels\n",
           samples, total_tiles, peak_vertices, peak_batches, peak_labels);
}

bool inflate_tile(uint8_t *dst, unsigned size, const uint8_t *source, unsigned count) {
    uLongf bytes = size;
    return uncompress(dst, &bytes, source, count) == Z_OK && bytes == size;
}
