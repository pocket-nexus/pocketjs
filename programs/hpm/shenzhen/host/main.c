#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include "drive.h"

extern void write_png(Surface screen, const char *path);

int main(int argc, char **argv) {
    if (argc < 3) {
        fprintf(stderr, "usage: preview PNG|- POINT [NIGHT [FRAMES [FPS [RATE [OVERVIEW]]]]]\n");
        return 1;
    }
    paint_init();
    Surface screen = surface(WIDTH, HEIGHT, RGB565);
    cruise_init();
    if (!strcmp(argv[1], "--sweep")) {
        int step = atoi(argv[2]);
        if (step < 1)
            return 1;
        unsigned loads = 0, max_blits = 0, max_vertices = 0;
        for (unsigned i = 0; i < drive.city->road.count; i += step) {
            seek_point(i);
            trip.theme = (i / 1967) % 2;
            drive.overview = (i % 433 == 0);
            draws = (DrawStats){0};
            cruise_frame(screen, 0, 0);
            finish();
            if (draws.blits > max_blits)
                max_blits = draws.blits;
            if (draws.vertices > max_vertices)
                max_vertices = draws.vertices;
            loads += draws.tiles;
            if (i % 2500 == 0)
                fprintf(stderr, "sample %u of %u\n", i, drive.city->road.count);
        }
        fprintf(stderr, "Complete, %u tile renders, peak %u blits, %u vertices\n", loads, max_blits,
                max_vertices);
        return 0;
    }
    unsigned start = (unsigned)atoi(argv[2]);
    trip.theme = argc > 3 ? !!atoi(argv[3]) : 0;
    int frames = argc > 4 ? atoi(argv[4]) : 1;
    int fps = argc > 5 ? atoi(argv[5]) : 30;
    trip.rate = argc > 6 ? atoi(argv[6]) : 1;
    drive.overview = argc > 7 && atoi(argv[7]);
    if (start >= drive.city->road.count || fps <= 0 || frames <= 0 ||
        (trip.rate != 1 && trip.rate != 4 && trip.rate != 12)) {
        fprintf(stderr, "Invalid sample, frame count, frame rate or playback rate\n");
        return 1;
    }
    seek_point(start);
    for (int i = 0; i < frames; i++) {
        draws = (DrawStats){0};
        cruise_frame(screen, i ? 1.f / fps : 0, 0);
        finish();
        if (!strcmp(argv[1], "-")) {
            if (fwrite(screen.data, screen.pitch, HEIGHT, stdout) != HEIGHT)
                return 1;
        } else if (i == frames - 1)
            write_png(screen, argv[1]);
    }
    fprintf(stderr, "%u m, %u km/h, %u paths, %u vertices, %u blits, %u tile loads\n",
            trip.distance_m, trip.speed_kmh, draws.paths, draws.vertices, draws.blits, draws.tiles);
}
