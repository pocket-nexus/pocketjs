/* EPIC engine: one interrupt-driven drawing in flight, written through
 * ll/ll_epic.h.
 *
 * A command draws one rectangle of the target. The rectangle is the engine's
 * canvas with (0, 0) at its corner, so clipping moves the first source texel
 * and nothing else. The target under it is layer 0, an image or a coverage
 * plane the video layer, and a projected image the matrix layer. The component
 * owns EPIC_IRQHandler; the SDK's drv_epic stays out of the build
 * (BSP_USING_EPIC unset). */
#include <math.h>

#include "../ll/ll_epic.h"
#include "internal.h"
#include "matrix.h"
#include "rotate.h"

static bool g_ready;
static volatile bool g_in_flight;
#ifdef POCKETJS_EPIC_QUEUE
static struct rt_semaphore g_done; /* counts completions, some already seen */
#endif

/* The clock runs while a command draws. Registers keep their values without
 * it and lose writes. */
static void clock_enable(void) {
#ifdef HPSYS_RCC_ESR1_EPIC
  hwp_hpsys_rcc->ESR1 = HPSYS_RCC_ESR1_EPIC;
#else
  HAL_RCC_EnableModule(RCC_MOD_EPIC);
#endif
}

static void clock_disable(void) {
#ifdef HPSYS_RCC_ECR1_EPIC
  hwp_hpsys_rcc->ECR1 = HPSYS_RCC_ECR1_EPIC;
#else
  HAL_RCC_DisableModule(RCC_MOD_EPIC);
#endif
}

void EPIC_IRQHandler(void);
void EPIC_IRQHandler(void) {
  rt_interrupt_enter();
  ll_epic_clear_flag_eof(hwp_epic);
  ll_epic_disable_it_eof(hwp_epic); /* reads the engine: the clear has landed */
  clock_disable();
  g_in_flight = false;
#ifdef POCKETJS_EPIC_QUEUE
  rt_sem_release(&g_done);
#endif
  rt_interrupt_leave();
}

void epic_hw_wait(void) {
  if (g_in_flight) {
    uint32_t started = HAL_DBG_DWT_GetCycles();
#ifdef POCKETJS_EPIC_QUEUE
    while (g_in_flight)
      rt_sem_take(&g_done, RT_WAITING_FOREVER);
#else
    while (g_in_flight) {
    }
#endif
    epic_profile_wait(started);
  }
}

bool epic_hw_open(void) {
  if (g_ready)
    return true;
#ifdef POCKETJS_EPIC_QUEUE
  rt_sem_init(&g_done, "epicdone", 0, RT_IPC_FLAG_FIFO);
#endif
  HAL_RCC_ResetModule(RCC_MOD_EPIC);
  HAL_NVIC_SetPriority(EPIC_IRQn, 3, 0);
  HAL_NVIC_EnableIRQ(EPIC_IRQn);
  g_ready = true;
  return true;
}

void epic_hw_close(void) {
  if (!g_ready)
    return;
  epic_hw_wait();
  HAL_NVIC_DisableIRQ(EPIC_IRQn);
#ifdef POCKETJS_EPIC_QUEUE
  rt_sem_detach(&g_done);
#endif
  g_ready = false;
}

static bool addressable(const pocket_epic_rect *rect) {
  return rect->w <= EPIC_COORD_MAX && rect->h <= EPIC_COORD_MAX;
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

static ll_epic_sampling_config_t unscaled(uint32_t width, uint32_t height) {
  return (ll_epic_sampling_config_t){.step_x = LL_EPIC_SCALE_NONE,
                                     .step_y = LL_EPIC_SCALE_NONE,
                                     .max_col = width - 1u,
                                     .max_line = height - 1u};
}

/* Wait for the engine and make the rectangle at `pixels` its canvas. Returns
 * the cycle count for draw(). */
static uint32_t canvas(uint16_t *pixels, uint32_t stride, uint32_t width, uint32_t height,
                       uint32_t color) {
  epic_hw_wait();
  const uint32_t started = HAL_DBG_DWT_GetCycles();
  clock_enable();
  ll_epic_disable_layer(hwp_epic, 0);
  ll_epic_disable_video_layer(hwp_epic);
#if EPIC_HAS_MATRIX
  ll_epic_disable_matrix_layer(hwp_epic);
#endif
#if EPIC_HAS_DITHER
  ll_epic_disable_dither(hwp_epic);
#endif
  ll_epic_set_canvas(hwp_epic, 0, 0, width, height);
  ll_epic_set_canvas_color(hwp_epic, color);
  ll_epic_set_output(hwp_epic, LL_EPIC_OUTPUT_FORMAT_RGB565, (uint32_t)pixels,
                     (stride - width) * sizeof(uint16_t));
  return started;
}

static uint32_t canvas_at(const pocket_epic_rect *rect, uint32_t color) {
  return canvas(target_at(rect->x, rect->y), epic_bound_target()->width, rect->w, rect->h, color);
}

/* The target's own pixels, for layers that leave some of them visible. */
static void draw_target(const pocket_epic_rect *rect) {
  const ll_epic_layer_config_t layer =
      layer_of(target_at(rect->x, rect->y), LL_EPIC_FORMAT_RGB565,
               epic_bound_target()->width * sizeof(uint16_t), rect->w, rect->h);
  ll_epic_config_layer(hwp_epic, 0, &layer, EPIC_PREFETCH(rect->w * sizeof(uint16_t)));
}

static void draw_video(const ll_epic_layer_config_t *layer,
                       const ll_epic_sampling_config_t *sampling) {
  ll_epic_config_video_layer(hwp_epic, layer, sampling, EPIC_VIDEO_PREFETCH(layer->stride));
}

static int draw(uint32_t started) {
  g_in_flight = true;
  ll_epic_enable_it_eof(hwp_epic);
  ll_epic_start(hwp_epic);
  epic_profile_submit(started);
  return EPIC_EXEC_OK;
}

int epic_hw_fill(const pocket_epic_cmd *cmd) {
  const pocket_epic_rect *dst = &cmd->dst;
  const uint32_t alpha = cmd->op == POCKET_EPIC_OP_FILL ? 255u : cmd->color >> 24;

  if (!g_ready || !epic_rect_in_target(dst) || !addressable(dst))
    return EPIC_EXEC_REJECT;
  if (alpha == 0)
    return EPIC_EXEC_OK;
  const uint32_t started = canvas_at(dst, rgb(cmd->color));
  if (alpha != 255u) {
    /* The target covers the color by what the fill leaves of it. */
    ll_epic_layer_config_t layer =
        layer_of(target_at(dst->x, dst->y), LL_EPIC_FORMAT_RGB565,
                 epic_bound_target()->width * sizeof(uint16_t), dst->w, dst->h);
    const ll_epic_sampling_config_t sampling = unscaled(dst->w, dst->h);
    layer.alpha = 255u - alpha;
    draw_video(&layer, &sampling);
  }
  return draw(started);
}

static uint32_t mix(uint32_t a, uint32_t b) {
  return (a & b) + ((a ^ b) >> 1 & 0x7F7F7F7Fu);
}

int epic_hw_gradient(const pocket_epic_cmd *cmd) {
  /* Three texels a side: the filter's weights have 8 bits between two. */
  ALIGN(4) static uint32_t texels[3][3];
  const pocket_epic_rect *dst = &cmd->dst;
  uint32_t argb[4], alpha = 255u;

  if (!g_ready || !epic_rect_in_target(dst) || !addressable(dst))
    return EPIC_EXEC_REJECT;
  for (unsigned i = 0; i < 4; ++i) { /* top left, top right, bottom left, bottom right */
    argb[i] = rgb(cmd->corners[i]) | (cmd->corners[i] & 0xFF000000u);
    alpha &= cmd->corners[i] >> 24;
  }
  ll_epic_layer_config_t layer =
      layer_of(texels, LL_EPIC_FORMAT_ARGB8888, sizeof(texels[0]), dst->w, dst->h);
  /* One column or row shows the middle of the gradient. */
  const ll_epic_sampling_config_t sampling = {
      .step_x = (2u << LL_EPIC_SCALE_Pos) / (dst->w > 1u ? dst->w - 1u : 1u),
      .step_y = (2u << LL_EPIC_SCALE_Pos) / (dst->h > 1u ? dst->h - 1u : 1u),
      .start_x = dst->w > 1u ? 0 : LL_EPIC_SCALE_NONE,
      .start_y = dst->h > 1u ? 0 : LL_EPIC_SCALE_NONE,
      .max_col = 2,
      .max_line = 2,
  };
  const uint32_t started = canvas_at(dst, 0);
  for (unsigned row = 0; row < 3; row += 2) {
    texels[row][0] = argb[row];
    texels[row][2] = argb[row + 1u];
    texels[row][1] = mix(texels[row][0], texels[row][2]);
  }
  for (unsigned column = 0; column < 3; ++column)
    texels[1][column] = mix(texels[0][column], texels[2][column]);
  mpu_dcache_clean(texels, sizeof(texels));
  if (alpha != 255u)
    draw_target(dst);
  draw_video(&layer, &sampling);
  return draw(started);
}

int epic_hw_blend_a8(const pocket_epic_cmd *cmd) {
  const pocket_epic_rect *dst = &cmd->dst;
  size_t plane_length = 0;
  uint8_t *plane = epic_mask_plane(cmd->mask, &plane_length);

  if (!g_ready || plane == NULL || !epic_rect_in_target(dst) || !addressable(dst) ||
      cmd->mask_stride < dst->w)
    return EPIC_EXEC_REJECT;
  const uint64_t span =
      (uint64_t)cmd->mask_offset + (uint64_t)(dst->h - 1u) * cmd->mask_stride + dst->w;
  if (span > plane_length)
    return EPIC_EXEC_REJECT;
  if (cmd->color >> 24 == 0)
    return EPIC_EXEC_OK;
  /* A no-op for the SRAM planes; keeps cached placements correct. */
  mpu_dcache_clean(plane + cmd->mask_offset, (uint32_t)(span - cmd->mask_offset));

  ll_epic_layer_config_t layer =
      layer_of(plane + cmd->mask_offset, LL_EPIC_FORMAT_A8, cmd->mask_stride, dst->w, dst->h);
  const ll_epic_sampling_config_t sampling = unscaled(dst->w, dst->h);
  layer.alpha = cmd->color >> 24;
  layer.color = rgb(cmd->color);
  const uint32_t started = canvas_at(dst, 0);
  draw_target(dst);
  draw_video(&layer, &sampling);
  return draw(started);
}

typedef struct {
  const uint8_t *pixels; /* of the first texel of the source rectangle */
  uint32_t format, texel_bytes, stride;
} source_image;

static bool source_of(const epic_texture *texture, const pocket_epic_rect *src,
                      source_image *out) {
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
  default:
    return false;
  }
  out->stride = texture->width * out->texel_bytes;
  if (out->stride > EPIC_VL_CFG_WIDTH_Msk >> EPIC_VL_CFG_WIDTH_Pos ||
      src->w - 1u > EPIC_VL_EXTENTS_MAX_COL_Msk >> EPIC_VL_EXTENTS_MAX_COL_Pos ||
      src->h - 1u > EPIC_VL_EXTENTS_MAX_LINE_Msk >> EPIC_VL_EXTENTS_MAX_LINE_Pos)
    return false;
  out->pixels = texture->pixels + (size_t)src->y * out->stride + src->x * out->texel_bytes;
  return true;
}

/* Opaque texels, which need no read of the target. */
static bool opaque(const source_image *image, uint32_t alpha) {
  return alpha == 255u &&
         (image->format == LL_EPIC_FORMAT_RGB565 || image->format == LL_EPIC_FORMAT_RGB888);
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

  if (!g_ready || cmd->source != POCKET_EPIC_SOURCE_TEXTURE || texture == NULL ||
      texture->kind != POCKET_EPIC_TEXTURE_NATIVE || (cmd->color & 0x00FFFFFFu) != 0x00FFFFFFu ||
      !epic_rect_in_target(&cmd->clip) || !addressable(&cmd->clip))
    return EPIC_EXEC_REJECT;
  if (alpha == 0 || !quad_area(cmd, &area))
    return EPIC_EXEC_OK;
  texture = epic_matrix_texture(texture, &shift);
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
  const uint32_t started = canvas_at(&area, 0);
  draw_target(&area);
  ll_epic_config_matrix_layer(hwp_epic, &layer, src.w - 1u, src.h - 1u, fixed);
  return draw(started);
}
#endif

/* Where one axis of an image meets the clip. Positions are in 16.16. */
typedef struct {
  uint32_t first, count; /* target pixels */
  uint32_t texel;        /* source texel of the first pixel */
  uint32_t step, start, last;
} axis_map;

/* Map `texels` from the pixel position `origin` on, `step` texels a pixel. The
 * engine draws a pixel between the centres of the first and last texel. */
static bool map_axis(uint32_t texels, uint32_t step, int32_t origin, uint32_t clip,
                     uint32_t clip_count, bool mirror, axis_map *out) {
  if (texels == 1u) {
    /* The engine draws nothing past the last texel. This step stays within
     * 1/128 of the first one on the way to a second. */
    *out = (axis_map){.first = clip, .count = clip_count, .step = 1, .last = 1};
    return true;
  }
  const int32_t end = origin + (int32_t)(((uint64_t)(texels - 1u) << 32) / step);
  int32_t first = (origin + 0xFFFF) >> 16, last = end >> 16;
  if (first < (int32_t)clip)
    first = (int32_t)clip;
  if (last > (int32_t)(clip + clip_count) - 1)
    last = (int32_t)(clip + clip_count) - 1;
  if (first > last)
    return false;
  const int64_t from = mirror ? (int64_t)end - ((int64_t)last << 16) : ((int64_t)first << 16) - origin;
  const uint32_t start = (uint32_t)((from * step) >> 16);
  const uint32_t count = (uint32_t)(last - first) + 1u;
  const uint32_t reach = ((start & 0xFFFFu) + (count - 1u) * step + 0xFFFFu) >> 16;
  const uint32_t rest = texels - 1u - (start >> 16);
  *out = (axis_map){.first = (uint32_t)first,
                    .count = count,
                    .texel = start >> 16,
                    .step = count > 1u ? step : LL_EPIC_SCALE_NONE,
                    .start = start & 0xFFFFu,
                    .last = reach < rest ? reach : rest};
  return true;
}

/* A mirrored row sits one pixel too far right when the source reaches a column
 * past the layer (LL_EPIC_MIRROR_H). */
static bool reaches_past(const axis_map *x) {
  return x->start + x->count * x->step <= x->last << 16;
}

/* Texels per target pixel. A magnified source reaches from the first pixel to
 * the last by its texel centres. */
static uint32_t scale_to(uint32_t texels, uint32_t pixels) {
  if (pixels > texels && texels > 1u)
    return ((texels - 1u) << 16) / (pixels - 1u);
  return (texels << 16) / pixels;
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

static int blit_rotated(const pocket_epic_cmd *cmd, const source_image *image,
                        const epic_rotation *rotation) {
  const float angle = (float)rotation->angle * (3.14159265358979323846f / 1800.0f);
  const float sine = sinf(angle), cosine = cosf(angle);
  const int32_t u = (int32_t)(cmd->src.w / 2u), v = (int32_t)(cmd->src.h / 2u);
  const uint32_t degree = (uint32_t)rotation->angle / 10u, step = rotation->scale << 6;
  const uint32_t alpha = cmd->color >> 24;
  pocket_epic_rect area;

  if (!quad_area(cmd, &area))
    return EPIC_EXEC_OK;
  ll_epic_layer_config_t layer =
      layer_of(image->pixels, image->format, image->stride, area.w, area.h);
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
  const uint32_t started = canvas_at(&area, 0);
  draw_target(&area);
  if (image->format == LL_EPIC_FORMAT_L8)
    ll_epic_set_palette(hwp_epic, (const uint32_t *)epic_texture_by_id(cmd->texture)->palette);
  draw_video(&layer, &sampling);
  ll_epic_set_video_rotation(hwp_epic, &turn);
  return draw(started);
}
#endif

int epic_hw_blit(const pocket_epic_cmd *cmd) {
  const epic_texture *texture = epic_texture_by_id(cmd->texture);
  const uint32_t alpha = cmd->color >> 24;
  const bool rotating = cmd->op == POCKET_EPIC_OP_BLIT_ROTATE;
  /* A single column or row is its own mirror image. */
  const bool mirror_x = (cmd->flags & POCKET_EPIC_MIRROR_X) != 0 && cmd->src.w > 1u;
  const bool mirror_y = (cmd->flags & POCKET_EPIC_MIRROR_Y) != 0 && cmd->src.h > 1u;
  epic_rotation rotation = {0};
  source_image image;
  axis_map x, y;

  if (!g_ready || cmd->source != POCKET_EPIC_SOURCE_TEXTURE ||
      (cmd->color & 0x00FFFFFFu) != 0x00FFFFFFu || !epic_rect_in_target(&cmd->clip) ||
      !addressable(&cmd->clip) || (mirror_y && !EPIC_HAS_V_MIRROR))
    return EPIC_EXEC_REJECT;
  if (rotating ? (!EPIC_HAS_ROTATE || mirror_x || mirror_y ||
                  !epic_rotation_from_quad(&cmd->src, cmd->quad, EPIC_COORD_MAX, &rotation))
               : (!epic_rect_in_target(&cmd->dst) || !addressable(&cmd->dst)))
    return EPIC_EXEC_REJECT;
  if (!source_of(texture, &cmd->src, &image))
    return EPIC_EXEC_REJECT;
  if (alpha == 0)
    return EPIC_EXEC_OK;
#if EPIC_HAS_ROTATE
  if (rotation.angle != 0)
    return blit_rotated(cmd, &image, &rotation);
#endif
  const uint32_t step_x = rotating ? rotation.scale << 6 : scale_to(cmd->src.w, cmd->dst.w);
  const uint32_t step_y = rotating ? rotation.scale << 6 : scale_to(cmd->src.h, cmd->dst.h);
  pocket_epic_rect clip;
  if (!(rotating ? quad_area(cmd, &clip)
                 : clip_to(&cmd->clip, (int32_t)cmd->dst.x, (int32_t)cmd->dst.y,
                           (int32_t)(cmd->dst.x + cmd->dst.w), (int32_t)(cmd->dst.y + cmd->dst.h),
                           &clip)))
    return EPIC_EXEC_OK;
  const int32_t origin_x = rotating ? rotation.x_q16 : (int32_t)cmd->dst.x << 16;
  const int32_t origin_y = rotating ? rotation.y_q16 : (int32_t)cmd->dst.y << 16;
  if (!map_axis(cmd->src.w, step_x, origin_x, clip.x, clip.w, mirror_x, &x) ||
      !map_axis(cmd->src.h, step_y, origin_y, clip.y, clip.h, false, &y))
    return EPIC_EXEC_OK;
  /* A magnified image clipped on its left. A column by itself has no step, and
   * the rest reaches past the layer until a texel ends at its left edge. */
  while (mirror_x && reaches_past(&x)) {
    pocket_epic_cmd column = *cmd;
    column.clip.x = x.first;
    column.clip.w = 1;
    const int result = epic_hw_blit(&column);
    if (result != EPIC_EXEC_OK)
      return result;
    (void)map_axis(cmd->src.w, step_x, origin_x, x.first + 1u, x.count - 1u, true, &x);
  }
  /* A vertical mirror walks up from the row the layer starts at. */
  const uint32_t row = mirror_y ? cmd->src.h - 1u - y.texel : y.texel;

  const pocket_epic_rect area = {x.first, y.first, x.count, y.count};
  ll_epic_layer_config_t layer =
      layer_of(image.pixels + row * image.stride + x.texel * image.texel_bytes, image.format,
               cmd->src.h > 1u ? image.stride : 0, area.w, area.h); /* one row repeats */
  ll_epic_sampling_config_t sampling = {.step_x = x.step,
                                        .step_y = y.step,
                                        .start_x = x.start,
                                        .start_y = y.start,
                                        .max_col = x.last,
                                        .max_line = y.last,
                                        .mirror = mirror_x ? LL_EPIC_MIRROR_H : 0};
#if EPIC_HAS_V_MIRROR
  if (mirror_y)
    sampling.mirror |= LL_EPIC_MIRROR_V;
#endif
  layer.alpha = alpha;
  const uint32_t started = canvas_at(&area, 0);
  if (!opaque(&image, alpha))
    draw_target(&area);
#if EPIC_HAS_DITHER
  if (image.format == LL_EPIC_FORMAT_RGB888)
    ll_epic_enable_dither(hwp_epic, 3, 2, 3); /* the bits RGB565 drops */
#endif
  if (image.format == LL_EPIC_FORMAT_L8)
    ll_epic_set_palette(hwp_epic, (const uint32_t *)texture->palette);
  draw_video(&layer, &sampling);
  return draw(started);
}

/* Copy an RGB565 rectangle between the target and a packed tile. */
static int copy_rgb565(uint16_t *from, uint32_t from_stride, uint16_t *to, uint32_t to_stride,
                       uint32_t width, uint32_t height) {
  const ll_epic_layer_config_t layer =
      layer_of(from, LL_EPIC_FORMAT_RGB565, from_stride * sizeof(uint16_t), width, height);
  const uint32_t started = canvas(to, to_stride, width, height, 0);
  ll_epic_config_layer(hwp_epic, 0, &layer, EPIC_PREFETCH(width * sizeof(uint16_t)));
  return draw(started);
}

int epic_hw_tile_out(const pocket_epic_cmd *cmd) {
  size_t tile_length = 0;
  uint16_t *tile = epic_tile_plane(cmd->tile, &tile_length);
  const pocket_epic_rect *src = &cmd->clip;

  if (!g_ready || tile == NULL || !epic_rect_in_target(src) || !addressable(src) ||
      (size_t)src->w * src->h > tile_length)
    return EPIC_EXEC_REJECT;
  return copy_rgb565(target_at(src->x, src->y), epic_bound_target()->width, tile, src->w,
                     src->w, src->h);
}

int epic_hw_tile_in(const pocket_epic_cmd *cmd) {
  size_t tile_length = 0;
  uint16_t *tile = epic_tile_plane(cmd->tile, &tile_length);
  const pocket_epic_rect *dst = &cmd->dst;

  if (!g_ready || tile == NULL || !epic_rect_in_target(dst) || !addressable(dst) ||
      (size_t)dst->w * dst->h > tile_length)
    return EPIC_EXEC_REJECT;
  /* The CPU wrote the tile: clean it (a no-op for SRAM) before EPIC reads. */
  mpu_dcache_clean(tile, (uint32_t)((size_t)dst->w * dst->h * sizeof(uint16_t)));
  return copy_rgb565(tile, dst->w, target_at(dst->x, dst->y), epic_bound_target()->width,
                     dst->w, dst->h);
}
