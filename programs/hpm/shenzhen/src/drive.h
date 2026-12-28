#pragma once
#include "paint.h"

/* Little-endian layout written by tools/city.py. Distances are metres in
   a local north-up grid (positive y south). Time is simulated seconds. */
typedef struct {
    Point p;
    uint16_t name;
    uint8_t limit, flags, district, reserved;
    uint16_t cm_s;
    float arrival;
} Sample;
enum { LANES = 7, BRIDGE = 8, TUNNEL = 16, RAMP = 32 };
typedef struct {
    uint32_t at;
    uint16_t value;
    int16_t angle;
} Event;
typedef struct {
    uint32_t geometry, labels;
} Tile;
typedef struct {
    uint16_t x, y, name;
    int8_t angle;
    uint8_t kind;
} Label;
typedef struct {
    uint32_t offset, count;
} Span;
typedef struct {
    uint32_t magic, bytes;
    float step, duration;
    Span road, legs, signs, lights, tiles, shapes, labels, names, strings;
} City;
enum { TILE_SIZE = 1024, COLS = 128, ROWS = 64 };

typedef struct {
    const City *city;
    const Sample *road;
    const Event *legs, *signs, *signals;
    const Tile *tiles;
    const Label *labels;
    const uint8_t *shapes;
    const char *strings;
    const uint32_t *names;
    uint32_t at, next, light, sign;
    float phase, part, distance, length, seconds, mps;
    float to_leg, next_eta, to_light, to_sign, wait;
    Point position, forward;
    bool red, overview;
} Drive;

extern Drive drive;
void drive_init(void);
void advance(float seconds, unsigned buttons);
void seek_point(unsigned i);
const char *name_of(unsigned index);
Point position_at(float ahead);
Point direction_at(float ahead, float radius);
float cross(Point a, Point b);
unsigned read_keys(unsigned raw, uint32_t now);
