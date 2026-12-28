#pragma once
#include "paint.h"
#include "art_ids.h"

#define WHITE RGB(0xffffff)
#define BLUE RGB(0x0a71ff)
enum Align { LEFT, CENTER, RIGHT };
void assets_init(void);
Surface sprite(enum Sprite id);
void image_at(enum Sprite id, float x, float y, float scale, Color tint);
void icon(enum Sprite id, float cx, float cy, float w, float h, Color tint);
float text_width(enum Font font, const char *text);
void text(enum Font font, const char *str, float x, float baseline, enum Align align, Color color);
void text_rotated(enum Font font, const char *str, Matrix transform, Color color);
void measure_distance(char *digits, unsigned metres, unsigned scale);
void draw_map(Surface screen);
void draw_dashboard(Surface screen);
void road_view(void);
