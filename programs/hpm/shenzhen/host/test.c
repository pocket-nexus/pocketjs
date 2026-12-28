#include <assert.h>
#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include "drive.h"

void cruise_fail(unsigned code) {
    fprintf(stderr, "Failure %08x\n", code);
    abort();
}

/* Feed the route one day of 58 Hz timestamps. Include two-refresh frames
   and compare the 32-bit timer deltas with a 64-bit reference clock. */
static void replay_day(unsigned rate) {
    seek_point(0);
    trip.lap = 1;
    trip.rate = rate;
    uint64_t elapsed = 0;
    uint32_t last = 0, frame = 0, wraps = 0;
    double drift = 0;
    while (elapsed < UINT64_C(86400000000)) {
        elapsed += frame % 601 == 0 ? 34482 : 17241;
        uint32_t now = (uint32_t)elapsed;
        if (now < last)
            ++wraps;
        advance((now - last) * .000001f, 0);
        last = now;
        ++frame;
        double clock = ((double)trip.lap - 1) * drive.city->duration + drive.seconds;
        drift = fmax(fabs(clock - rate * elapsed * 1.e-6), drift);
        assert(isfinite(clock) && isfinite(drive.mps) && drive.mps >= 0 && drive.mps < 35);
        assert(trip.distance_m < drive.length + 1 && trip.leg < drive.city->legs.count);
    }
    assert(wraps == 20 && drift < .5);
    printf("24 h at %ux  %u updates, lap %u, %u wraps, max time deviation %.6f s\n", rate,
           frame, trip.lap, wraps, drift);
}

int main(void) {
    /* Exercise bounce, long presses and the microsecond counter wrap. */
    assert(!read_keys(1, 10));
    assert(!read_keys(0, 200));
    assert(!read_keys(1, 5000));
    assert(!read_keys(1, 40000));
    assert(!read_keys(0, 60000));
    assert(read_keys(0, 95000) == KEY_SPEED);
    assert(!read_keys(2, 120000));
    assert(!read_keys(2, 151000));
    assert(read_keys(2, 960000) == KEY_OVERVIEW);
    assert(!read_keys(0, 970000));
    assert(!read_keys(0, 1010000));
    assert(!read_keys(1, UINT32_MAX - 200000));
    assert(!read_keys(1, UINT32_MAX - 150000));
    assert(read_keys(1, 700000) == KEY_THEME);
    assert(!read_keys(0, 750000));
    assert(!read_keys(0, 790000));
    drive_init();
    unsigned districts = 0, legs = 0, red = 0, stops = 0;
    float max_step = 0;
    bool stopped = false;
    for (unsigned i = 0; i < drive.city->road.count; i++) {
        const Sample *p = &drive.road[i], *q = &drive.road[(i + 1) % drive.city->road.count];
        assert(p->district < 10);
        districts |= 1u << p->district;
        float dx = p->p.x - q->p.x, dy = p->p.y - q->p.y;
        float step = sqrtf(dx * dx + dy * dy);
        assert(step > 1 && step < drive.city->step + .025f);
        max_step = fmaxf(step, max_step);
        assert(p->limit >= 10 && p->limit <= 120);
        assert((p->flags & LANES) > 0 && (p->flags & LANES) <= 5);
        assert(name_of(p->name)[0]);
        if (!p->cm_s)
            ++red;
    }
    assert(districts == 1023);
    assert(drive.city->legs.count == 22 && drive.city->lights.count > 0 && red > 0);
    Point last = drive.position;
    for (unsigned frame = 0; trip.lap < 2; frame++) {
        assert(frame < 24 * 60 * 60 * 60u);
        advance(1.f / 60, 0);
        assert(drive.mps >= 0 && drive.mps < 35 && isfinite(drive.mps));
        assert(drive.next_eta >= 0 && drive.to_leg >= 0 && drive.to_light >= 0 &&
               drive.to_sign >= 0);
        float jump = hypotf(drive.position.x - last.x, drive.position.y - last.y);
        assert(jump < .65f);
        legs |= 1u << trip.leg;
        if (drive.wait > 0) {
            if (!stopped)
                ++stops;
            assert(trip.lights == 2 && drive.mps == 0);
        }
        stopped = drive.wait > 0;
        last = drive.position;
    }
    assert(stops == red && legs == (1u << drive.city->legs.count) - 1);
    assert(trip.distance_m <= 1 && drive.at == 0);
    for (unsigned i = 0; i < drive.city->legs.count; i++) {
        advance(0, KEY_SKIP);
        assert(trip.leg == (i + 1) % drive.city->legs.count);
    }
    assert(trip.lap == 3 && drive.at == 0);
    advance(0, KEY_SPEED | KEY_THEME | KEY_OVERVIEW);
    assert(trip.rate == 4 && trip.theme == 1 && drive.overview);
    advance(0, KEY_OVERVIEW);
    assert(!drive.overview);
    advance(0, KEY_SPEED | KEY_THEME);
    assert(trip.rate == 12 && trip.theme == 0);
    advance(drive.city->duration / 12 + .1f, 0);
    assert(trip.lap == 4 && trip.distance_m < 50);
    printf("OK  %.3f km  %.2f h  %u legs  %u lights  %u stops  max spacing %.3f m\n",
           drive.length / 1000, drive.city->duration / 3600, drive.city->legs.count,
           drive.city->lights.count, stops, max_step);
    replay_day(1);
    replay_day(4);
    replay_day(12);
}
