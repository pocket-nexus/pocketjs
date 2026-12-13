#include <math.h>
#include "scene.h"

extern unsigned zoom_level;

/* Words shared with app/cruise.ts. Drive and its string table stay in
   native memory. The guest supplies one reusable ArrayBuffer. */
void cruise_step(uint32_t us, unsigned command, uint32_t *out) {
    unsigned rate = command & 15;
    trip.rate = rate == 4 || rate == 12 ? rate : 1;
    trip.theme = (command >> 4) & 1;
    drive.overview = (command >> 5) & 1;
    bool paused = (command >> 6) & 1;
    zoom_level = ((command >> 7) & 3) % 3;
    unsigned skip = (command >> 9) & 3;
    if (skip == 2) {
        if (trip.leg == 0 && trip.lap > 1)
            trip.lap--;
        unsigned previous = trip.leg ? trip.leg - 1 : drive.city->legs.count - 1;
        seek_point(drive.legs[previous].at);
    }
    advance(paused || skip ? 0 : us*.000001f, skip == 1 ? KEY_SKIP : 0);

    const Sample *here = drive.road + drive.at;
    out[0] = trip.speed_kmh;
    out[1] = here->limit;
    out[2] = 82 - (unsigned)(drive.distance * .000222f);
    out[3] = (unsigned)ceilf(drive.wait);
    out[4] = drive.signs[drive.sign].value;
    out[5] = (unsigned)(drive.to_sign + .5f);
    out[6] = drive.legs[drive.next].value;
    out[7] = (unsigned)(drive.to_leg + .5f);
    out[8] = (unsigned)fmaxf(1, ceilf(drive.next_eta / 60));
    out[9] = here->district;
    out[10] = here->name;
    out[11] = trip.distance_m;
    out[12] = (unsigned)drive.length;
    out[13] = (unsigned)drive.seconds / 60;
    out[14] = trip.lap;
    out[15] = drive.city->legs.count;
}

const char *cruise_name(unsigned id) {
    return id < drive.city->names.count ? name_of(id) : "";
}

#ifdef CRUISE_VERIFY
void cruise_probe(uint32_t *out) {
    out[0] = frame_stats.vertices;
    out[1] = frame_stats.batches;
    out[2] = frame_stats.tiles;
    out[3] = frame_stats.labels;
    out[4] = trip.distance_m;
    out[5] = trip.leg;
    out[6] = trip.lap;
    out[7] = trip.rate;
    out[8] = trip.theme | (drive.overview ? 2 : 0) | (zoom_level << 2);
    out[9] = trip.speed_kmh;
    out[10] = (unsigned)ceilf(drive.wait);
}
#endif
