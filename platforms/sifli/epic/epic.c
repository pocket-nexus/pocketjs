/* EPIC engine: turns commands into jobs of the ring (ring.c).
 *
 * A job draws one rectangle of the target. The rectangle is the engine's canvas
 * with (0, 0) at its corner, so clipping moves the first source texel and nothing
 * else. Below the image or coverage lies the target, read by layer 0, or the color
 * the command names (POCKET_EPIC_UNDER), which is the canvas's own. What copies one to
 * one takes the lowest free layer; scaled, mirrored and turned images take the video
 * layer, projected ones the matrix layer. */
#include <math.h>
#include <string.h>

#include "matrix.h"
#include "ring.h"
#include "rotate.h"

#define LAYER_STRIDE_MAX (EPIC_VL_CFG_WIDTH_Msk >> EPIC_VL_CFG_WIDTH_Pos)
/* Bounds of a dst that reaches past the target. */
#define EXTENT_MAX 32767u
#define POSITION_MAX (1 << 24)
#define ONE LL_EPIC_SCALE_NONE /* a texel in 16.16 */

static bool addressable(const pocket_epic_rect *rect) {
  return rect->w <= EPIC_COORD_MAX && rect->h <= EPIC_COORD_MAX;
}

/* A dst that may begin outside the target. */
static bool placeable(const pocket_epic_rect *dst) {
  const int32_t x = (int32_t)dst->x, y = (int32_t)dst->y;
  return dst->w - 1u < EXTENT_MAX && dst->h - 1u < EXTENT_MAX && x >= -POSITION_MAX &&
         x <= POSITION_MAX && y >= -POSITION_MAX && y <= POSITION_MAX;
}

static uint16_t *target_at(uint32_t x, uint32_t y) {
  const epic_target *target = epic_bound_target();
  return target->pixels + (size_t)y * target->width + x;
}

static uint32_t rgb(uint32_t abgr) {
  return (abgr & 0xFFu) << 16 | (abgr & 0xFF00u) | (abgr >> 16 & 0xFFu);
}

/* A layer over the whole canvas. The engine reads flash through its own bus. */
static ll_epic_layer_config_t layer_of(const void *pixels, uint32_t format, uint32_t stride,
                                       uint32_t width, uint32_t height) {
  return (ll_epic_layer_config_t){.address = HCPU_MPI_SBUS_ADDR((uint32_t)pixels),
                                  .stride = stride,
                                  .format = format,
                                  .alpha = 255,
                                  .width = width,
                                  .height = height};
}

/* A job that draws RGB565 pixels at `pixels`. */
static epic_job *canvas(uint16_t *pixels, uint32_t stride, uint32_t width, uint32_t height,
                        uint32_t color) {
  epic_job *job = epic_ring_reserve();
  job->width = width;
  job->height = height;
  job->color = color;
  job->format = LL_EPIC_OUTPUT_FORMAT_RGB565;
  job->address = (uint32_t)pixels;
  job->gap = (stride - width) * sizeof(uint16_t);
  return job;
}

static epic_job *canvas_at(const pocket_epic_rect *rect, uint32_t color) {
  return canvas(target_at(rect->x, rect->y), epic_bound_target()->width, rect->w, rect->h, color);
}

/* The target's own pixels, for layers that leave some of them visible. */
static void draw_target(epic_job *job, const pocket_epic_rect *rect, uint32_t alpha) {
  job->below = layer_of(target_at(rect->x, rect->y), LL_EPIC_FORMAT_RGB565,
                        epic_bound_target()->width * sizeof(uint16_t), rect->w, rect->h);
  job->below.alpha = alpha;
  job->parts |= EPIC_JOB_BELOW;
}

/* A canvas that shows what the target holds: the color the command names, or the
 * target. Expanding RGB565 by its upper bits is what the engine does to a
 * layer, so both give the same pixels. */
EPIC_FRAME_CODE(static epic_job *canvas_over(const pocket_epic_cmd *cmd,
                                             const pocket_epic_rect *rect)) {
  if (cmd->flags & POCKET_EPIC_UNDER) {
    const uint32_t color = cmd->flags >> POCKET_EPIC_UNDER_SHIFT;
    const uint32_t red = color >> 11, green = color >> 5 & 63u, blue = color & 31u;
    return canvas_at(rect, (red << 3 | red >> 2) << 16 | (green << 2 | green >> 4) << 8 |
                               (blue << 3 | blue >> 2));
  }
  epic_job *job = canvas_at(rect, 0);
  draw_target(job, rect, 255u);
  return job;
}

static void draw_video(epic_job *job, const ll_epic_layer_config_t *layer,
                       const ll_epic_sampling_config_t *sampling) {
  job->above = *layer;
  job->sampling = *sampling;
  job->parts |= EPIC_JOB_VIDEO;
}

/* Copy a layer one to one. Layers 0 and 1 need fewer registers than the video
 * layer and read faster. */
static void draw_layer(epic_job *job, const ll_epic_layer_config_t *layer) {
  if (!(job->parts & EPIC_JOB_BELOW)) {
    job->below = *layer;
    job->parts |= EPIC_JOB_BELOW;
  } else if (EPIC_HAS_LAYER1) {
    job->above = *layer;
    job->parts |= EPIC_JOB_ABOVE;
  } else {
    const ll_epic_sampling_config_t sampling = {.step_x = ONE,
                                                .step_y = ONE,
                                                .max_col = layer->width - 1u,
                                                .max_line = layer->height - 1u};
    draw_video(job, layer, &sampling);
  }
}

static int push(void) {
  epic_ring_push();
  return EPIC_EXEC_OK;
}

EPIC_FRAME_CODE(int epic_hw_fill(const pocket_epic_cmd *cmd)) {
  const pocket_epic_rect *dst = &cmd->dst;
  const uint32_t alpha = cmd->op == POCKET_EPIC_OP_FILL ? 255u : cmd->color >> 24;

  if (!epic_rect_in_target(dst) || !addressable(dst))
    return EPIC_EXEC_REJECT;
  if (alpha == 0)
    return EPIC_EXEC_OK;
  epic_job *job = canvas_at(dst, rgb(cmd->color));
  if (alpha != 255u)
    draw_target(job, dst, 255u - alpha); /* covers the color by what the fill leaves of it */
  return push();
}

/* The part of `clip` between two corners; `x1` and `y1` lie outside. */
static bool clip_to(const pocket_epic_rect *clip, int32_t x0, int32_t y0, int32_t x1, int32_t y1,
                    pocket_epic_rect *out) {
  const int32_t left = (int32_t)clip->x, top = (int32_t)clip->y;
  const int32_t right = left + (int32_t)clip->w, bottom = top + (int32_t)clip->h;
  x0 = x0 > left ? x0 : left;
  y0 = y0 > top ? y0 : top;
  x1 = x1 < right ? x1 : right;
  y1 = y1 < bottom ? y1 : bottom;
  if (x0 >= x1 || y0 >= y1)
    return false;
  *out = (pocket_epic_rect){(uint32_t)x0, (uint32_t)y0, (uint32_t)(x1 - x0), (uint32_t)(y1 - y0)};
  return true;
}

static bool clip_to_dst(const pocket_epic_rect *clip, const pocket_epic_rect *dst,
                        pocket_epic_rect *out) {
  const int32_t x = (int32_t)dst->x, y = (int32_t)dst->y;
  return clip_to(clip, x, y, x + (int32_t)dst->w, y + (int32_t)dst->h, out);
}

static uint32_t mix(uint32_t a, uint32_t b) {
  return (a & b) + ((a ^ b) >> 1 & 0x7F7F7F7Fu);
}

/* Position, in 16.16 texels, of the pixel `offset` in a picture whose `texels` stretch
 * over `pixels` steps from one pixel to the next.
 *
 * The engine adds up a step of 16 fraction bits, which falls behind by up to a texel
 * per 65,536 pixels. A picture longer than the engine's canvas is therefore drawn in
 * spans, each from its exact position. They begin at fixed pixels of the picture, so
 * that every clip shows a crop of the same one. */
static uint32_t position_at(uint32_t texels, uint32_t pixels, uint32_t offset) {
  const uint32_t into = offset % EPIC_COORD_MAX, before = offset - into;
  const uint32_t start = before != 0 ? (uint32_t)((uint64_t)texels * before / pixels) : 0;
  return start + into * (texels / pixels);
}

/* How many of `count` pixels from `offset` on lie in one span. */
static uint32_t span_of(uint32_t offset, uint32_t count) {
  const uint32_t room = EPIC_COORD_MAX - offset % EPIC_COORD_MAX;
  return count < room ? count : room;
}

/* Where `count` pixels from `offset` on, of one span, lie in a ramp of three texels
 * over `extent` pixels. A ramp of one pixel shows its middle, and a single pixel
 * needs no step. */
static uint32_t ramp_at(uint32_t extent, uint32_t offset, uint32_t count, uint32_t *step,
                        uint32_t *start, uint32_t *last) {
  const uint32_t position = extent > 1u ? position_at(2u * ONE, extent - 1u, offset) : ONE;
  const uint32_t texel = position >> LL_EPIC_SCALE_Pos;
  *step = count > 1u ? 2u * ONE / (extent - 1u) : ONE;
  *start = position & (ONE - 1u);
  *last = 2u - texel;
  return texel;
}

static void draw_ramp(const pocket_epic_cmd *cmd, const pocket_epic_rect *area,
                      const uint32_t argb[4], bool opaque) {
  const pocket_epic_rect *dst = &cmd->dst;
  ll_epic_sampling_config_t sampling = {0};
  const uint32_t column = ramp_at(dst->w, area->x - dst->x, area->w, &sampling.step_x,
                                  &sampling.start_x, &sampling.max_col);
  const uint32_t row = ramp_at(dst->h, area->y - dst->y, area->h, &sampling.step_y,
                               &sampling.start_y, &sampling.max_line);

  epic_job *job = opaque ? canvas_at(area, 0) : canvas_over(cmd, area);
  /* Three texels a side: the filter's weights have 8 bits between two. */
  uint32_t(*texels)[3] = job->texels;
  for (unsigned y = 0; y < 3; y += 2) {
    texels[y][0] = argb[y];
    texels[y][2] = argb[y + 1u];
    texels[y][1] = mix(texels[y][0], texels[y][2]);
  }
  for (unsigned x = 0; x < 3; ++x)
    texels[1][x] = mix(texels[0][x], texels[2][x]);
  mpu_dcache_clean(texels, sizeof(job->texels));
  const ll_epic_layer_config_t layer = layer_of(&texels[row][column], LL_EPIC_FORMAT_ARGB8888,
                                                sizeof(texels[0]), area->w, area->h);
  draw_video(job, &layer, &sampling);
  epic_ring_push();
}

EPIC_FRAME_CODE(int epic_hw_gradient(const pocket_epic_cmd *cmd)) {
  const pocket_epic_rect *dst = &cmd->dst;
  const pocket_epic_rect *clip = cmd->clip.w == 0 || cmd->clip.h == 0 ? dst : &cmd->clip;
  uint32_t argb[4], every = 255u, any = 0;
  pocket_epic_rect area;

  if (!placeable(dst) || !epic_rect_in_target(clip) || !addressable(clip))
    return EPIC_EXEC_REJECT;
  for (unsigned i = 0; i < 4; ++i) { /* top left, top right, bottom left, bottom right */
    argb[i] = rgb(cmd->corners[i]) | (cmd->corners[i] & 0xFF000000u);
    every &= cmd->corners[i] >> 24;
    any |= cmd->corners[i] >> 24;
  }
  if (any == 0 || !clip_to_dst(clip, dst, &area))
    return EPIC_EXEC_OK;
  const uint32_t right = area.x + area.w, bottom = area.y + area.h;
  for (pocket_epic_rect part = area; part.y < bottom; part.y += part.h) {
    part.h = span_of(part.y - dst->y, bottom - part.y);
    for (part.x = area.x; part.x < right; part.x += part.w) {
      part.w = span_of(part.x - dst->x, right - part.x);
      draw_ramp(cmd, &part, argb, every == 255u);
    }
  }
  return EPIC_EXEC_OK;
}

/* Blend a window of a scratch plane: coverage of the command's color, or an image. */
EPIC_FRAME_CODE(int epic_hw_blend(const pocket_epic_cmd *cmd)) {
  const pocket_epic_rect *dst = &cmd->dst;
  const bool image = cmd->op == POCKET_EPIC_OP_BLEND_IMAGE;
  size_t plane_length = 0;
  uint8_t *plane = epic_mask_plane(cmd->mask, &plane_length);

  if (plane == NULL || !epic_rect_in_target(dst) || !addressable(dst))
    return EPIC_EXEC_REJECT;
  const uint32_t row = image ? dst->w * 4u : dst->w;
  const uint64_t span =
      (uint64_t)cmd->mask_offset + (uint64_t)(dst->h - 1u) * cmd->mask_stride + row;
  if (cmd->mask_stride < row || cmd->mask_stride > LAYER_STRIDE_MAX || span > plane_length ||
      (image && ((cmd->mask_offset | cmd->mask_stride) & 3u) != 0))
    return EPIC_EXEC_REJECT;
  if (cmd->color >> 24 == 0)
    return EPIC_EXEC_OK;
  /* A no-op for the SRAM planes; keeps cached placements correct. */
  mpu_dcache_clean(plane + cmd->mask_offset, (uint32_t)(span - cmd->mask_offset));

  ll_epic_layer_config_t layer =
      layer_of(plane + cmd->mask_offset, image ? LL_EPIC_FORMAT_ARGB8888 : LL_EPIC_FORMAT_A8,
               cmd->mask_stride, dst->w, dst->h);
  layer.alpha = cmd->color >> 24;
  layer.color = rgb(cmd->color);
  draw_layer(canvas_over(cmd, dst), &layer);
  return push();
}

typedef struct {
  const uint8_t *pixels; /* of the first texel of the source rectangle, or a stream */
  uint32_t format, texel_bytes, stride;
  bool stream; /* read through the EZIP decoder, which sets the stride */
} source_image;

EPIC_FRAME_CODE(static bool source_of(const epic_texture *texture, const pocket_epic_rect *src,
                                      source_image *out)) {
  if (texture == NULL || texture->kind != POCKET_EPIC_TEXTURE_NATIVE || src->w == 0 ||
      src->h == 0 || src->x >= texture->width || src->y >= texture->height ||
      src->w > texture->width - src->x || src->h > texture->height - src->y)
    return false;
  switch (texture->format) {
  case POCKET_EPIC_RGB565:
    *out = (source_image){.format = LL_EPIC_FORMAT_RGB565, .texel_bytes = 2};
    break;
  case POCKET_EPIC_BGRA8888:
    *out = (source_image){.format = LL_EPIC_FORMAT_ARGB8888, .texel_bytes = 4};
    break;
  case POCKET_EPIC_RGB888:
    *out = (source_image){.format = LL_EPIC_FORMAT_RGB888, .texel_bytes = 3};
    break;
  case POCKET_EPIC_L8:
    *out = (source_image){.format = LL_EPIC_FORMAT_L8, .texel_bytes = 1};
    break;
  case EPIC_ARGB8565:
    *out = (source_image){.format = LL_EPIC_FORMAT_ARGB8565, .texel_bytes = 3};
    break;
  case POCKET_EPIC_EZIP:
    *out = (source_image){
        .pixels = texture->pixels, .format = LL_EPIC_FORMAT_ARGB8888, .stream = true};
    return true;
  default:
    return false;
  }
  out->stride = texture->width * out->texel_bytes;
  if (out->stride > LAYER_STRIDE_MAX ||
      src->w - 1u > EPIC_VL_EXTENTS_MAX_COL_Msk >> EPIC_VL_EXTENTS_MAX_COL_Pos ||
      src->h - 1u > EPIC_VL_EXTENTS_MAX_LINE_Msk >> EPIC_VL_EXTENTS_MAX_LINE_Pos)
    return false;
  out->pixels = texture->pixels + (size_t)src->y * out->stride + src->x * out->texel_bytes;
  return true;
}

/* The part of the clip the quad's bounding box covers. */
static bool quad_area(const pocket_epic_cmd *cmd, pocket_epic_rect *out) {
  int32_t x0 = cmd->quad[0].x, y0 = cmd->quad[0].y, x1 = x0, y1 = y0;
  for (unsigned i = 1; i < 4; ++i) {
    x0 = cmd->quad[i].x < x0 ? cmd->quad[i].x : x0;
    y0 = cmd->quad[i].y < y0 ? cmd->quad[i].y : y0;
    x1 = cmd->quad[i].x > x1 ? cmd->quad[i].x : x1;
    y1 = cmd->quad[i].y > y1 ? cmd->quad[i].y : y1;
  }
  return clip_to(&cmd->clip, x0, y0, x1, y1, out);
}

#if EPIC_HAS_MATRIX
int epic_hw_quad(const pocket_epic_cmd *cmd) {
  const epic_texture *texture = epic_texture_by_id(cmd->texture);
  const uint32_t alpha = cmd->color >> 24;
  epic_matrix forward, inverse;
  pocket_epic_rect area;
  source_image image;
  int32_t fixed[9];
  uint32_t shift;

  if (cmd->source != POCKET_EPIC_SOURCE_TEXTURE || texture == NULL ||
      texture->kind != POCKET_EPIC_TEXTURE_NATIVE || (cmd->color & 0x00FFFFFFu) != 0x00FFFFFFu ||
      !epic_rect_in_target(&cmd->clip) || !addressable(&cmd->clip))
    return EPIC_EXEC_REJECT;
  if (alpha == 0 || !quad_area(cmd, &area))
    return EPIC_EXEC_OK;
  texture = epic_sram_texture(texture, area.w * area.h, &shift);
  const pocket_epic_rect src = {
      .x = cmd->src.x >> shift,
      .y = cmd->src.y >> shift,
      .w = ((cmd->src.x + cmd->src.w) >> shift) - (cmd->src.x >> shift),
      .h = ((cmd->src.y + cmd->src.h) >> shift) - (cmd->src.y >> shift),
  };
  if (src.w == 0 || src.h == 0)
    return EPIC_EXEC_OK;
  if (!source_of(texture, &src, &image))
    return EPIC_EXEC_REJECT;
  /* A quad seen edge-on covers no pixel. */
  if (!epic_matrix_from_quad(src.w, src.h, cmd->quad, &forward) ||
      !epic_matrix_invert(&forward, &inverse) || !epic_matrix_to_fixed(&inverse, &area, fixed))
    return EPIC_EXEC_OK;

  ll_epic_layer_config_t layer =
      layer_of(image.pixels, image.format, image.stride, area.w, area.h);
  layer.alpha = alpha;
  epic_job *job = canvas_over(cmd, &area);
  job->above = layer;
  job->matrix.max_col = src.w - 1u;
  job->matrix.max_line = src.h - 1u;
  memcpy(job->matrix.values, fixed, sizeof(fixed));
  job->parts |= EPIC_JOB_MATRIX;
  return push();
}
#endif

/* Where one axis of an image meets the clip. Positions are in 16.16. */
typedef struct {
  uint32_t first, count; /* target pixels */
  uint32_t texel;        /* source texel of the first pixel; of the last one in a mirrored row */
  uint32_t step, start, last;
} axis_map;

/* `count` pixels from `first` on, of which the engine reads the first at the texel
 * position `from`. */
static axis_map axis_from(uint32_t texels, uint32_t first, uint32_t count, uint32_t from,
                          uint32_t step) {
  axis_map axis = {.first = first,
                   .count = count,
                   .texel = from >> 16,
                   .step = count > 1u ? step : ONE,
                   .start = from & 0xFFFFu};
  const uint32_t rest = texels - 1u - axis.texel;
  axis.last = (axis.start + (count - 1u) * step + 0xFFFFu) >> 16;
  if (axis.last > rest)
    axis.last = rest;
  if (texels == 1u && count > 1u) {
    /* The engine draws one pixel of a source one texel long. A second texel lets it
     * go on, and a step of 0 keeps that texel out of the pixels. */
    axis.step = 0;
    axis.last = 1;
  }
  return axis;
}

/* Most columns of a mirrored row that take a drawing each (map_axis). */
#define COLUMNS_MAX 16u

/* The engine draws a mirrored row one pixel too far right when the position behind
 * its last pixel needs no further source column (LL_EPIC_MIRROR_H). */
static bool runs_over(uint32_t from, uint32_t count, uint32_t step) {
  const uint32_t last = from + (count - 1u) * step;
  return count > 1u && last + step <= ((last + 0xFFFFu) & ~0xFFFFu);
}

/* Map `texels` onto `pixels` pixels, for up to `count` of them from the pixel `offset`
 * on, which is `first` on the target. The result may cover fewer. A magnified source
 * reaches from the first pixel to the last by its texel centres. */
EPIC_FRAME_CODE(static axis_map map_axis(uint32_t texels, uint32_t pixels, uint32_t first,
                                         uint32_t offset, uint32_t count, bool mirror)) {
  const bool magnified = pixels > texels && texels > 1u;
  const uint32_t reach = (magnified ? texels - 1u : texels) << 16;
  const uint32_t steps = magnified ? pixels - 1u : pixels, step = reach / steps;

  count = span_of(offset, count);
  if (texels == 1u)
    return axis_from(1u, first, count, 0, step);
  if (!mirror)
    return axis_from(texels, first, count, position_at(reach, steps, offset), step);
  const uint32_t end = (texels - 1u) << 16;
  uint32_t from = end - position_at(reach, steps, offset + count - 1u);
  if (runs_over(from, count, step)) {
    /* The columns up to the next source column take a drawing each, and the rest of
     * the row is in its place. When they are many, the row begins one step earlier:
     * it runs over by the same pixel and lands where it belongs, but in one of a
     * hundred drawings some pixels of the left column show a wrong mix of two texels.
     * The first or last pixel takes a drawing of its own when it stands in the way. */
    const uint32_t before = from - step;
    const uint32_t into = (from + (count - 1u) * step - 1u) & 0xFFFFu;
    if (into < COLUMNS_MAX * step || count == 2u || !runs_over(before, count, step)) {
      count = 1u;
      from = end - position_at(reach, steps, offset);
    } else if (from < step) {
      --count;
    } else {
      from = before;
    }
  }
  return axis_from(texels, first, count, from, step);
}

/* Map `texels` from the 16.16 pixel position `origin` on, `step` texels a pixel. */
static bool place_axis(uint32_t texels, uint32_t step, int64_t origin, uint32_t clip,
                       uint32_t clip_count, axis_map *out) {
  const int64_t end = origin + (int64_t)(((uint64_t)(texels - 1u) << 32) / step);
  int32_t first = (int32_t)((origin + 0xFFFF) >> 16), last = (int32_t)(end >> 16);
  if (first < (int32_t)clip || texels == 1u)
    first = (int32_t)clip;
  if (last > (int32_t)(clip + clip_count) - 1 || texels == 1u)
    last = (int32_t)(clip + clip_count) - 1;
  if (first > last)
    return false;
  const int64_t from = texels == 1u ? 0 : (((int64_t)first << 16) - origin) * step >> 16;
  *out = axis_from(texels, (uint32_t)first, (uint32_t)(last - first) + 1u, (uint32_t)from, step);
  return true;
}

/* Whether an axis copies texel after texel, which layers 0 and 1 do. */
static bool unscaled(const axis_map *axis, bool mirror) {
  return axis->start == 0 && (axis->count == 1u || (axis->step == ONE && !mirror));
}

static void draw_image(const pocket_epic_cmd *cmd, const epic_texture *texture,
                       const source_image *image, const axis_map *x, const axis_map *y,
                       bool mirror_x, bool mirror_y) {
  /* A vertical mirror walks up from the row the layer starts at. */
  const uint32_t row = mirror_y ? cmd->src.h - 1u - y->texel : y->texel;
  const uint32_t alpha = cmd->color >> 24;
  const pocket_epic_rect area = {x->first, y->first, x->count, y->count};
  ll_epic_layer_config_t layer = layer_of(image->pixels, image->format, 0, area.w, area.h);
  ll_epic_sampling_config_t sampling = {.step_x = x->step,
                                        .step_y = y->step,
                                        .start_x = x->start,
                                        .start_y = y->start,
                                        .max_col = x->last,
                                        .max_line = y->last,
                                        .mirror = mirror_x ? LL_EPIC_MIRROR_H : 0};
#if EPIC_HAS_V_MIRROR
  if (mirror_y)
    sampling.mirror |= LL_EPIC_MIRROR_V;
#endif
  layer.alpha = alpha;
  epic_job *job = texture->opaque && alpha == 255u ? canvas_at(&area, 0) : canvas_over(cmd, &area);
  if (image->stream) {
    /* A single column or row that repeats comes with the one behind it (axis_from). At
     * the end of the image it comes with the one before it, whose weight is 1/256. */
    const bool column = x->step == 0 && cmd->src.x + 1u == texture->width;
    const bool line = y->step == 0 && cmd->src.y + 1u == texture->height;
    sampling.start_x = column ? ONE - 1u : sampling.start_x;
    sampling.start_y = line ? ONE - 1u : sampling.start_y;
    job->stream.address = layer.address;
    job->stream.x = (uint16_t)(cmd->src.x + x->texel - column);
    job->stream.y = (uint16_t)(cmd->src.y + row - line);
    job->stream.width = (uint16_t)(x->last + 1u);
    job->stream.height = (uint16_t)(y->last + 1u);
    layer.stride = (x->last + 1u) * 4u;
    job->parts |= EPIC_JOB_STREAM;
  } else {
    layer.address += row * image->stride + x->texel * image->texel_bytes;
    layer.stride = cmd->src.h > 1u ? image->stride : 0; /* one row repeats */
  }
  job->palette = (const uint32_t *)texture->palette;
  /* The copy of a stream is RGB888 too, but shows the stream's pixels. */
  if (EPIC_HAS_DITHER && epic_texture_by_id(cmd->texture)->format == POCKET_EPIC_RGB888)
    job->parts |= EPIC_JOB_DITHER;
  if (unscaled(x, mirror_x) && unscaled(y, mirror_y))
    draw_layer(job, &layer);
  else
    draw_video(job, &layer, &sampling);
  epic_ring_push();
}

#if EPIC_HAS_ROTATE
/* The engine turns the source around a texel and then scales it. `pivot` puts
 * that texel where the turned and scaled image has it, seen from the canvas's
 * corner; `start` takes up the fraction. */
static int32_t pivot_of(float turned, int32_t origin, uint32_t corner, uint32_t step,
                        uint32_t *start) {
  const float exact =
      turned + ((float)origin / 65536.0f - (float)corner) * ((float)step / 65536.0f);
  const float pivot = ceilf(exact);
  *start = (uint32_t)((pivot - exact) * 65536.0f);
  return (int32_t)pivot;
}

/* Last column or row, from the canvas's corner or a source that starts before
 * it, that holds the source or its rotation. */
static uint32_t reach_of(const ll_epic_sampling_config_t *sampling, uint32_t pixels,
                         int32_t source, uint32_t texels) {
  const int32_t turned = (int32_t)(((pixels - 1u) * sampling->step_x + 0x1FFFFu) >> 16);
  const int32_t last = source + (int32_t)texels - 1;
  return (uint32_t)((turned > last ? turned : last) - (source < 0 ? source : 0));
}

static int blit_rotated(const pocket_epic_cmd *cmd, const epic_texture *texture,
                        const epic_rotation *rotation) {
  const float angle = (float)rotation->angle * (3.14159265358979323846f / 1800.0f);
  const float sine = sinf(angle), cosine = cosf(angle);
  const int32_t u = (int32_t)(cmd->src.w / 2u), v = (int32_t)(cmd->src.h / 2u);
  const uint32_t degree = (uint32_t)rotation->angle / 10u, step = rotation->scale << 6;
  const uint32_t alpha = cmd->color >> 24;
  source_image image;
  pocket_epic_rect area;

  if (!quad_area(cmd, &area))
    return EPIC_EXEC_OK;
  texture = epic_sram_texture(texture, area.w * area.h, NULL);
  if (!source_of(texture, &cmd->src, &image))
    return EPIC_EXEC_REJECT;
  ll_epic_layer_config_t layer =
      layer_of(image.pixels, image.format, image.stride, area.w, area.h);
  ll_epic_sampling_config_t sampling = {
      .step_x = step, .step_y = step, .max_col = cmd->src.w - 1u, .max_line = cmd->src.h - 1u};
  ll_epic_rotation_config_t turn = {
      .degree = degree % 90u == 0 ? degree + 1u : degree, /* inside the quadrant */
      .sine = (uint32_t)(fabsf(sine) * (float)(1u << LL_EPIC_TRIGO_Pos) + 0.5f),
      .cosine = (uint32_t)(fabsf(cosine) * (float)(1u << LL_EPIC_TRIGO_Pos) + 0.5f),
      .pivot_x = pivot_of(cosine * (float)u - sine * (float)v, rotation->x_q16, area.x, step,
                          &sampling.start_x),
      .pivot_y = pivot_of(sine * (float)u + cosine * (float)v, rotation->y_q16, area.y, step,
                          &sampling.start_y),
  };
  turn.source_x = turn.pivot_x - u;
  turn.source_y = turn.pivot_y - v;
  turn.max_col = reach_of(&sampling, area.w, turn.source_x, cmd->src.w);
  turn.max_line = reach_of(&sampling, area.h, turn.source_y, cmd->src.h);
  layer.alpha = alpha;
  epic_job *job = canvas_over(cmd, &area);
  job->palette = (const uint32_t *)texture->palette;
  draw_video(job, &layer, &sampling);
  job->rotation = turn;
  job->parts |= EPIC_JOB_ROTATION;
  return push();
}
#endif

/* Whether a single column or row ends an image `extent` long and repeats. */
static bool repeats_last(uint32_t at, uint32_t source, uint32_t extent, uint32_t pixels) {
  return source == 1u && at + 1u == extent && pixels > 1u;
}

EPIC_FRAME_CODE(int epic_hw_blit(const pocket_epic_cmd *cmd)) {
  const epic_texture *texture = epic_texture_by_id(cmd->texture);
  const bool rotating = cmd->op == POCKET_EPIC_OP_BLIT_ROTATE;
  /* A single column or row is its own mirror image. */
  const bool mirror_x = (cmd->flags & POCKET_EPIC_MIRROR_X) != 0 && cmd->src.w > 1u;
  const bool mirror_y = (cmd->flags & POCKET_EPIC_MIRROR_Y) != 0 && cmd->src.h > 1u;
  const pocket_epic_rect *src = &cmd->src, *dst = &cmd->dst;
  epic_rotation rotation = {0};
  source_image image;
  pocket_epic_rect clip;
  axis_map x, y;

  if (cmd->source != POCKET_EPIC_SOURCE_TEXTURE ||
      (cmd->color & 0x00FFFFFFu) != 0x00FFFFFFu || !epic_rect_in_target(&cmd->clip) ||
      !addressable(&cmd->clip) || (mirror_y && !EPIC_HAS_V_MIRROR))
    return EPIC_EXEC_REJECT;
  if (rotating ? (!EPIC_HAS_ROTATE || mirror_x || mirror_y ||
                  !epic_rotation_from_quad(src, cmd->quad, EPIC_COORD_MAX, &rotation))
               : !placeable(dst))
    return EPIC_EXEC_REJECT;
  if (!source_of(texture, src, &image) || (image.stream && mirror_y))
    return EPIC_EXEC_REJECT;
  if (cmd->color >> 24 == 0)
    return EPIC_EXEC_OK;
#if EPIC_HAS_ROTATE
  if (rotation.angle != 0)
    return blit_rotated(cmd, texture, &rotation);
#endif
  if (!(rotating ? quad_area(cmd, &clip) : clip_to_dst(&cmd->clip, dst, &clip)))
    return EPIC_EXEC_OK;
  /* The last column or row of a stream repeats from a copy. Without room for one it
   * repeats with the help of its neighbour (draw_image); an image without a neighbour
   * always has a copy (stream_layout). */
  if (image.stream && (repeats_last(src->x, src->w, texture->width, clip.w) ||
                       repeats_last(src->y, src->h, texture->height, clip.h))) {
    const epic_texture *copy = epic_sram_texture(texture, clip.w * clip.h, NULL);
    if (copy != NULL)
      texture = copy;
    if (!source_of(texture, src, &image))
      return EPIC_EXEC_REJECT;
  }
  if (rotating) {
    if (place_axis(src->w, rotation.scale << 6, rotation.x_q16, clip.x, clip.w, &x) &&
        place_axis(src->h, rotation.scale << 6, rotation.y_q16, clip.y, clip.h, &y))
      draw_image(cmd, texture, &image, &x, &y, false, false);
    return EPIC_EXEC_OK;
  }
  const uint32_t right = clip.x + clip.w, bottom = clip.y + clip.h;
  for (uint32_t top = clip.y; top < bottom; top += y.count) {
    y = map_axis(src->h, dst->h, top, top - dst->y, bottom - top, false);
    for (uint32_t left = clip.x; left < right; left += x.count) {
      x = map_axis(src->w, dst->w, left, left - dst->x, right - left, mirror_x);
      draw_image(cmd, texture, &image, &x, &y, mirror_x, mirror_y);
    }
  }
  return EPIC_EXEC_OK;
}

#if EPIC_SRAM_TEXTURES
/* ---- Copies in SRAM (device.c). Output has no gap between its rows. */

/* An output that is not the target. */
static epic_job *canvas_in(uint8_t *pixels, uint32_t format, uint32_t width, uint32_t height) {
  epic_job *job = canvas((uint16_t *)(void *)pixels, width, width, height, 0);
  job->format = format;
  return job;
}

/* `texels` in one piece of memory copy as rows of any length: as RGB565, whatever
 * their format, or through a palette to BGRA8888. */
void epic_hw_copy(const uint8_t *from, uint8_t *to, uint32_t texels, const uint32_t *palette) {
  const uint32_t width = EPIC_COORD_MAX & ~3u;
  while (texels != 0) {
    const uint32_t rows = texels / width < EPIC_COORD_MAX ? texels / width : EPIC_COORD_MAX;
    const uint32_t w = rows != 0 ? width : texels, h = rows != 0 ? rows : 1u;
    const uint32_t bytes = palette != NULL ? 1u : 2u;
    epic_job *job = canvas_in(
        to, palette != NULL ? LL_EPIC_OUTPUT_FORMAT_ARGB8888 : LL_EPIC_OUTPUT_FORMAT_RGB565, w, h);
    const ll_epic_layer_config_t layer = layer_of(
        from, palette != NULL ? LL_EPIC_FORMAT_L8 : LL_EPIC_FORMAT_RGB565, w * bytes, w, h);
    job->palette = palette;
    if (palette != NULL)
      job->parts |= EPIC_JOB_BYPASS;
    draw_layer(job, &layer);
    epic_ring_push();
    from += w * h * bytes;
    to += w * h * (palette != NULL ? 4u : 2u);
    texels -= w * h;
  }
}

#if EPIC_HAS_EZIP
/* Decode a whole stream in its own layout, rounded up to whole words. */
void epic_hw_decode(const epic_texture *texture, uint8_t *to) {
  epic_job *job = epic_ring_reserve();
  job->width = texture->width;
  job->height = texture->height;
  job->address = (uint32_t)to;
  job->stream.address = HCPU_MPI_SBUS_ADDR((uint32_t)texture->pixels);
  job->stream.x = 0;
  job->stream.y = 0;
  job->stream.width = (uint16_t)texture->width;
  job->stream.height = (uint16_t)texture->height;
  job->parts = EPIC_JOB_DECODE;
  epic_ring_push();
}

/* Decode a stream to BGRA8888, `shift` halvings smaller. A pixel is the average of the
 * four texels in the middle of the 2^shift by 2^shift it stands for, colors weighted by
 * alpha. */
void epic_hw_decode_reduced(const epic_texture *texture, uint32_t shift, uint8_t *to) {
  const uint32_t width = texture->width >> shift, height = texture->height >> shift;
  const uint32_t middle = shift != 0 ? (1u << (shift - 1u)) - 1u : 0;
  const uint32_t more = shift != 0 ? 2u : 1u; /* texels that the last pixel reads */
  for (uint32_t y = 0, h; y < height; y += h) {
    h = span_of(y, height - y);
    for (uint32_t x = 0, w; x < width; x += w) {
      w = span_of(x, width - x);
      epic_job *job = canvas_in(to + (y * width + x) * 4u, LL_EPIC_OUTPUT_FORMAT_ARGB8888, w, h);
      job->gap = (width - w) * 4u;
      job->stream.x = (uint16_t)((x << shift) + middle);
      job->stream.y = (uint16_t)((y << shift) + middle);
      job->stream.width = (uint16_t)(((w - 1u) << shift) + more);
      job->stream.height = (uint16_t)(((h - 1u) << shift) + more);
      job->stream.address = HCPU_MPI_SBUS_ADDR((uint32_t)texture->pixels);
      const ll_epic_layer_config_t layer =
          layer_of(texture->pixels, LL_EPIC_FORMAT_ARGB8888, job->stream.width * 4u, w, h);
      const ll_epic_sampling_config_t sampling = {.step_x = ONE << shift,
                                                  .step_y = ONE << shift,
                                                  .start_x = shift != 0 ? ONE / 2u : 0,
                                                  .start_y = shift != 0 ? ONE / 2u : 0,
                                                  .max_col = job->stream.width - 1u,
                                                  .max_line = job->stream.height - 1u};
      job->parts |= EPIC_JOB_STREAM | EPIC_JOB_BYPASS;
      draw_video(job, &layer, &sampling);
      epic_ring_push();
    }
  }
}
#endif
#endif

/* Copy an RGB565 rectangle between the target and a packed tile. */
static int copy_rgb565(uint16_t *from, uint32_t from_stride, uint16_t *to, uint32_t to_stride,
                       uint32_t width, uint32_t height) {
  const ll_epic_layer_config_t layer =
      layer_of(from, LL_EPIC_FORMAT_RGB565, from_stride * sizeof(uint16_t), width, height);
  draw_layer(canvas(to, to_stride, width, height, 0), &layer);
  return push();
}

EPIC_FRAME_CODE(int epic_hw_tile_out(const pocket_epic_cmd *cmd)) {
  size_t tile_length = 0;
  uint16_t *tile = epic_tile_plane(cmd->tile, &tile_length);
  const pocket_epic_rect *src = &cmd->clip;

  if (tile == NULL || !epic_rect_in_target(src) || !addressable(src) ||
      (size_t)src->w * src->h > tile_length)
    return EPIC_EXEC_REJECT;
  return copy_rgb565(target_at(src->x, src->y), epic_bound_target()->width, tile, src->w,
                     src->w, src->h);
}

EPIC_FRAME_CODE(int epic_hw_tile_in(const pocket_epic_cmd *cmd)) {
  size_t tile_length = 0;
  uint16_t *tile = epic_tile_plane(cmd->tile, &tile_length);
  const pocket_epic_rect *dst = &cmd->dst;

  if (tile == NULL || !epic_rect_in_target(dst) || !addressable(dst) ||
      (size_t)dst->w * dst->h > tile_length)
    return EPIC_EXEC_REJECT;
  /* The CPU wrote the tile: clean it (a no-op for SRAM) before EPIC reads. */
  mpu_dcache_clean(tile, (uint32_t)((size_t)dst->w * dst->h * sizeof(uint16_t)));
  return copy_rgb565(tile, dst->w, target_at(dst->x, dst->y), epic_bound_target()->width,
                     dst->w, dst->h);
}
