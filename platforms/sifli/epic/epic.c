/* EPIC engine: one interrupt-driven HAL transaction in flight at a time.
 *
 * Every recipe uses public HAL entry points only. Coordinates arrive
 * target-local; the HAL re-bases layers to their minimum corner, so the
 * limit that matters is each transaction's extent (EPIC_COORD_MAX), which
 * the renderer plans against. The component owns EPIC_IRQHandler; the
 * SDK's drv_epic stays out of the build (BSP_USING_EPIC unset). */
#include <math.h>
#include <string.h>

#include "internal.h"
#include "matrix.h"
#include "rotate.h"

static EPIC_HandleTypeDef g_epic;
#ifdef HAL_EZIP_MODULE_ENABLED
static EZIP_HandleTypeDef g_ezip;
#endif
#if EPIC_HAS_DITHER
/* Random dithering of the bits RGB565 drops. The HAL selects error diffusion
 * for a layer's dither_level, which changes no pixel; with the level off it
 * keeps these bits. */
#define DITHER_RGB565                                                                 \
  (EPIC_DITHER_CONF_RD_EN | EPIC_DITHER_CONF_LFSR_LOAD | EPIC_DITHER_CONF_LFSR_LOAD_SEL_Msk | \
   3u << EPIC_DITHER_CONF_RD_REDW_Pos | 2u << EPIC_DITHER_CONF_RD_GREENW_Pos |                \
   3u << EPIC_DITHER_CONF_RD_BLUEW_Pos)
#endif
static bool g_ready;
static volatile bool g_in_flight;
#ifdef POCKETJS_EPIC_QUEUE
static struct rt_semaphore g_done; /* counts completions, some already seen */
#endif

static void epic_complete(EPIC_HandleTypeDef *epic) {
  (void)epic;
  g_in_flight = false;
#ifdef POCKETJS_EPIC_QUEUE
  rt_sem_release(&g_done);
#endif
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

#if EPIC_HAS_DITHER
/* The HAL gates EPIC's clock between transactions; a write then is lost. */
static void dither(uint32_t configuration) {
  HAL_RCC_EnableModule(RCC_MOD_EPIC);
  hwp_epic->DITHER_CONF = configuration;
}
#endif

static void transaction_begin(void) {
  epic_hw_wait();
#if EPIC_HAS_DITHER
  dither(0);
#endif
  g_epic.XferCpltCallback = epic_complete;
  g_in_flight = true;
}

static int transaction_result(HAL_StatusTypeDef status, uint32_t started) {
  if (status != HAL_OK) {
    g_epic.XferCpltCallback = NULL;
    g_in_flight = false;
    return EPIC_EXEC_ERROR;
  }
  epic_profile_submit(started);
  return EPIC_EXEC_OK;
}

void EPIC_IRQHandler(void);
void EPIC_IRQHandler(void) {
  rt_interrupt_enter();
  HAL_EPIC_IRQHandler(&g_epic);
  rt_interrupt_leave();
}

bool epic_hw_open(void) {
  if (g_ready)
    return true;
  memset(&g_epic, 0, sizeof(g_epic));
#ifdef HAL_EZIP_MODULE_ENABLED
  memset(&g_ezip, 0, sizeof(g_ezip));
  g_ezip.Instance = EZIP;
  if (HAL_EZIP_Init(&g_ezip) != HAL_OK)
    return false;
  g_epic.hezip = &g_ezip;
#endif
#ifdef POCKETJS_EPIC_QUEUE
  rt_sem_init(&g_done, "epicdone", 0, RT_IPC_FLAG_FIFO);
#endif
  g_epic.Instance = hwp_epic;
  if (HAL_EPIC_Init(&g_epic) != HAL_OK)
    return false;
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

static void layer_rgb565(EPIC_LayerConfigTypeDef *layer, uint16_t *pixels, uint32_t stride,
                         uint32_t width, uint32_t height) {
  HAL_EPIC_LayerConfigInit(layer);
  layer->data = (uint8_t *)pixels;
  layer->color_mode = EPIC_INPUT_RGB565;
  layer->width = (uint16_t)width;
  layer->height = (uint16_t)height;
  layer->total_width = (uint16_t)stride;
}

static EPIC_ColorDef corner_color(uint32_t abgr) {
  EPIC_ColorDef color;
  color.ch.color_r = (uint8_t)(abgr & 0xFFu);
  color.ch.color_g = (uint8_t)((abgr >> 8) & 0xFFu);
  color.ch.color_b = (uint8_t)((abgr >> 16) & 0xFFu);
  color.ch.alpha = (uint8_t)(abgr >> 24);
  return color;
}

int epic_hw_fill(const pocket_epic_cmd *cmd) {
  EPIC_FillingCfgTypeDef fill;
  uint32_t started;
  uint8_t alpha = (uint8_t)(cmd->color >> 24);

  if (!g_ready || !epic_rect_in_target(&cmd->dst) || !addressable(&cmd->dst))
    return EPIC_EXEC_REJECT;
  if (cmd->op == POCKET_EPIC_OP_FILL_ALPHA && alpha == 0)
    return EPIC_EXEC_OK;
  HAL_EPIC_FillDataInit(&fill);
  fill.start = (uint8_t *)target_at(cmd->dst.x, cmd->dst.y);
  fill.color_mode = EPIC_OUTPUT_RGB565;
  fill.width = (uint16_t)cmd->dst.w;
  fill.height = (uint16_t)cmd->dst.h;
  fill.total_width = (uint16_t)epic_bound_target()->width;
  fill.color_r = (uint8_t)(cmd->color & 0xFFu);
  fill.color_g = (uint8_t)((cmd->color >> 8) & 0xFFu);
  fill.color_b = (uint8_t)((cmd->color >> 16) & 0xFFu);
  fill.alpha = cmd->op == POCKET_EPIC_OP_FILL ? EPIC_LAYER_OPAQUE : alpha;

  started = HAL_DBG_DWT_GetCycles();
  transaction_begin();
  return transaction_result(HAL_EPIC_FillStart_IT(&g_epic, &fill), started);
}

int epic_hw_gradient(const pocket_epic_cmd *cmd) {
  EPIC_GradCfgTypeDef gradient;
  uint32_t started;

  if (!g_ready || !epic_rect_in_target(&cmd->dst) || !addressable(&cmd->dst))
    return EPIC_EXEC_REJECT;
  HAL_EPIC_FillGradDataInit(&gradient);
  gradient.start = (uint8_t *)target_at(cmd->dst.x, cmd->dst.y);
  gradient.color_mode = EPIC_OUTPUT_RGB565;
  gradient.width = (uint16_t)cmd->dst.w;
  gradient.height = (uint16_t)cmd->dst.h;
  gradient.total_width = (uint16_t)epic_bound_target()->width;
  gradient.color[0][0] = corner_color(cmd->corners[0]); /* top left */
  gradient.color[0][1] = corner_color(cmd->corners[1]); /* top right */
  gradient.color[1][0] = corner_color(cmd->corners[2]); /* bottom left */
  gradient.color[1][1] = corner_color(cmd->corners[3]); /* bottom right */

  started = HAL_DBG_DWT_GetCycles();
  transaction_begin();
  return transaction_result(HAL_EPIC_FillGrad_IT(&g_epic, &gradient), started);
}

int epic_hw_blend_a8(const pocket_epic_cmd *cmd) {
#if !EPIC_HAS_A8
  (void)cmd;
  return EPIC_EXEC_REJECT;
#else
  EPIC_LayerConfigTypeDef layers[2];
  EPIC_LayerConfigTypeDef output;
  size_t plane_length = 0;
  uint8_t *plane = epic_mask_plane(cmd->mask, &plane_length);
  uint64_t span;
  uint32_t started;
  uint8_t alpha = (uint8_t)(cmd->color >> 24);

  if (!g_ready || plane == NULL || !epic_rect_in_target(&cmd->dst) ||
      !addressable(&cmd->dst) || cmd->mask_stride < cmd->dst.w)
    return EPIC_EXEC_REJECT;
  span = (uint64_t)cmd->mask_offset + (uint64_t)(cmd->dst.h - 1u) * cmd->mask_stride +
         cmd->dst.w;
  if (span > plane_length)
    return EPIC_EXEC_REJECT;
  if (alpha == 0)
    return EPIC_EXEC_OK;
  /* A no-op for the SRAM planes; keeps cached placements correct. */
  mpu_dcache_clean(plane + cmd->mask_offset, (uint32_t)(span - cmd->mask_offset));

  layer_rgb565(&layers[0], target_at(cmd->dst.x, cmd->dst.y), epic_bound_target()->width,
               cmd->dst.w, cmd->dst.h);

  HAL_EPIC_LayerConfigInit(&layers[1]);
  layers[1].data = plane + cmd->mask_offset;
  layers[1].color_mode = EPIC_INPUT_A8;
  layers[1].width = (uint16_t)cmd->dst.w;
  layers[1].height = (uint16_t)cmd->dst.h;
  layers[1].total_width = (uint16_t)cmd->mask_stride;
  layers[1].color_en = true;
  layers[1].color_r = (uint8_t)(cmd->color & 0xFFu);
  layers[1].color_g = (uint8_t)((cmd->color >> 8) & 0xFFu);
  layers[1].color_b = (uint8_t)((cmd->color >> 16) & 0xFFu);
  layers[1].ax_mode = ALPHA_BLEND_RGBCOLOR;
  layers[1].alpha = alpha;

  memcpy(&output, &layers[0], sizeof(output));
  output.color_mode = EPIC_OUTPUT_RGB565;

  started = HAL_DBG_DWT_GetCycles();
  transaction_begin();
  return transaction_result(HAL_EPIC_BlendStartEx_IT(&g_epic, layers, 2, &output), started);
#endif
}

/* Describe `src` texels of a native texture as a blend layer at its origin. */
static bool layer_texture(EPIC_LayerConfigTypeDef *layer, const epic_texture *texture,
                          const pocket_epic_rect *src, uint8_t alpha) {
  uint32_t bytes_per_pixel, color_mode;
  if (texture == NULL || texture->kind != POCKET_EPIC_TEXTURE_NATIVE || src->w == 0 ||
      src->h == 0 || src->x >= texture->width || src->y >= texture->height ||
      src->w > texture->width - src->x || src->h > texture->height - src->y)
    return false;
  switch (texture->format) {
  case POCKET_EPIC_RGB565:
    bytes_per_pixel = 2;
    color_mode = EPIC_INPUT_RGB565;
    break;
  case POCKET_EPIC_BGRA8888:
    bytes_per_pixel = 4;
    color_mode = EPIC_INPUT_ARGB8888;
    break;
  case POCKET_EPIC_RGB888:
    bytes_per_pixel = 3;
    color_mode = EPIC_INPUT_RGB888;
    break;
#if EPIC_HAS_L8
  case POCKET_EPIC_L8:
    bytes_per_pixel = 1;
    color_mode = EPIC_INPUT_L8;
    break;
#endif
  default:
    return false;
  }
  HAL_EPIC_LayerConfigInit(layer);
  layer->data = (uint8_t *)texture->pixels +
                ((size_t)src->y * texture->width + src->x) * bytes_per_pixel;
  layer->color_mode = color_mode;
  layer->width = (uint16_t)src->w;
  layer->height = (uint16_t)src->h;
  layer->total_width = (uint16_t)texture->width;
  layer->alpha = alpha;
#if EPIC_HAS_L8
  if (texture->format == POCKET_EPIC_L8) {
    layer->lookup_table = (uint8_t *)texture->palette;
    layer->lookup_table_size = 256;
  }
#endif
  return true;
}

#if EPIC_HAS_MATRIX
/* The HAL clips a projected layer on the right and bottom only, and re-bases
 * every layer to the minimum corner: what projects left of or above the clip
 * counts against EPIC_COORD_MAX. */
static bool quad_fits(const pocket_epic_rect *clip, const float bounds[4]) {
  const float left = fminf(bounds[0], (float)clip->x) - 2.0f;
  const float top = fminf(bounds[1], (float)clip->y) - 2.0f;
  return (float)(clip->x + clip->w) - left <= (float)EPIC_COORD_MAX &&
         (float)(clip->y + clip->h) - top <= (float)EPIC_COORD_MAX;
}

/* Apart from quad_window, whose frames stack up as it halves the clip. */
static int __attribute__((noinline))
quad_draw(const pocket_epic_cmd *cmd, const epic_texture *texture, const epic_matrix *forward,
          const epic_matrix *inverse, const pocket_epic_rect *clip,
          const pocket_epic_rect *window) {
  EPIC_LayerConfigTypeDef layers[2];
  EPIC_LayerConfigTypeDef output;
  sifli_matrix_3x3_t matrix;

  layer_rgb565(&layers[0], target_at(clip->x, clip->y), epic_bound_target()->width, clip->w,
               clip->h);
  layers[0].x_offset = (int16_t)clip->x;
  layers[0].y_offset = (int16_t)clip->y;
  const pocket_epic_rect src = {cmd->src.x + window->x, cmd->src.y + window->y, window->w, window->h};
  if (!layer_texture(&layers[1], texture, &src, (uint8_t)(cmd->color >> 24)))
    return EPIC_EXEC_REJECT;
  /* The window's own texels start at (0, 0). A projective matrix holds under
   * any scale; this one makes the inverse's last element 1, which the HAL
   * stores as S16.16 beside S12.20 coefficients. */
  const float x = (float)window->x, y = (float)window->y;
  const float scale = inverse->m[2][2] > 1e-6f ? inverse->m[2][2] : 1.0f;
  for (unsigned row = 0; row < 3; ++row) {
    matrix.m[row][0] = forward->m[row][0] * scale;
    matrix.m[row][1] = forward->m[row][1] * scale;
    matrix.m[row][2] =
        (forward->m[row][0] * x + forward->m[row][1] * y + forward->m[row][2]) * scale;
  }
  layers[1].transform_cfg.trans_matrix = &matrix;
  memcpy(&output, &layers[0], sizeof(output));
  output.color_mode = EPIC_OUTPUT_RGB565;

  const uint32_t started = HAL_DBG_DWT_GetCycles();
  transaction_begin();
  return transaction_result(HAL_EPIC_BlendStartEx_IT(&g_epic, layers, 2, &output), started);
}

static int quad_window(const pocket_epic_cmd *cmd, const epic_texture *texture,
                       const epic_matrix *forward, const epic_matrix *inverse,
                       const pocket_epic_rect *clip) {
  pocket_epic_rect window;
  float bounds[4];

  if (!epic_matrix_window(forward, inverse, cmd->src.w, cmd->src.h, clip, &window, bounds))
    return EPIC_EXEC_OK;
  if (!quad_fits(clip, bounds)) {
    pocket_epic_rect halves[2] = {*clip, *clip};
    if (clip->w < 4u && clip->h < 4u)
      return EPIC_EXEC_REJECT;
    if (clip->w >= clip->h) {
      halves[0].w = clip->w / 2u;
      halves[1].x += halves[0].w;
      halves[1].w -= halves[0].w;
    } else {
      halves[0].h = clip->h / 2u;
      halves[1].y += halves[0].h;
      halves[1].h -= halves[0].h;
    }
    const int result = quad_window(cmd, texture, forward, inverse, &halves[0]);
    return result == EPIC_EXEC_OK ? quad_window(cmd, texture, forward, inverse, &halves[1])
                                  : result;
  }
  return quad_draw(cmd, texture, forward, inverse, clip, &window);
}

int epic_hw_quad(const pocket_epic_cmd *cmd) {
  const epic_texture *texture = epic_texture_by_id(cmd->texture);
  epic_matrix forward, inverse;
  pocket_epic_cmd scaled;
  uint32_t shift;
  if (!g_ready || cmd->source != POCKET_EPIC_SOURCE_TEXTURE || texture == NULL ||
      (cmd->color & 0x00FFFFFFu) != 0x00FFFFFFu || !epic_rect_in_target(&cmd->clip) ||
      !addressable(&cmd->clip))
    return EPIC_EXEC_REJECT;
  if (texture->kind != POCKET_EPIC_TEXTURE_NATIVE)
    return EPIC_EXEC_REJECT;
  texture = epic_matrix_texture(texture, &shift);
  if (shift != 0) {
    scaled = *cmd;
    scaled.src.w = ((cmd->src.x + cmd->src.w) >> shift) - (cmd->src.x >> shift);
    scaled.src.h = ((cmd->src.y + cmd->src.h) >> shift) - (cmd->src.y >> shift);
    scaled.src.x = cmd->src.x >> shift;
    scaled.src.y = cmd->src.y >> shift;
    cmd = &scaled;
    if (scaled.src.w == 0 || scaled.src.h == 0)
      return EPIC_EXEC_OK;
  }
  /* A quad seen edge-on covers no pixel. */
  if ((cmd->color >> 24) == 0 ||
      !epic_matrix_from_quad(cmd->src.w, cmd->src.h, cmd->quad, &forward) ||
      !epic_matrix_invert(&forward, &inverse))
    return EPIC_EXEC_OK;
  return quad_window(cmd, texture, &forward, &inverse, &cmd->clip);
}
#endif

/* Source step per target pixel. The engines with a matrix draw nothing past
 * the last texel's centre, so a magnified source reaches from the first pixel
 * to the last by its texel centres. */
static uint32_t scale_to(uint32_t from, uint32_t to) {
  if (EPIC_HAS_MATRIX && to > from && from > 1u)
    return (uint32_t)((uint64_t)(from - 1u) * EPIC_INPUT_SCALE_NONE / (to - 1u));
  return (uint32_t)(((uint64_t)from * EPIC_INPUT_SCALE_NONE + to / 2u) / to);
}

int epic_hw_blit(const pocket_epic_cmd *cmd) {
  EPIC_LayerConfigTypeDef layers[2];
  EPIC_LayerConfigTypeDef output;
  const epic_target *target = epic_bound_target();
  uint32_t scale_x;
  uint32_t scale_y;
  uint32_t started;
  uint8_t alpha = (uint8_t)(cmd->color >> 24);
  bool mirror_x = (cmd->flags & POCKET_EPIC_MIRROR_X) != 0;
  bool mirror_y = (cmd->flags & POCKET_EPIC_MIRROR_Y) != 0;
  bool rotating = cmd->op == POCKET_EPIC_OP_BLIT_ROTATE;
  epic_rotation rotation;

  if (!g_ready || cmd->source != POCKET_EPIC_SOURCE_TEXTURE ||
      (cmd->color & 0x00FFFFFFu) != 0x00FFFFFFu || !epic_rect_in_target(&cmd->clip) ||
      !addressable(&cmd->clip) || (mirror_y && !EPIC_HAS_V_MIRROR))
    return EPIC_EXEC_REJECT;
  if (rotating ? (!EPIC_HAS_ROTATE || mirror_x || mirror_y ||
                  !epic_rotation_from_quad(&cmd->src, cmd->quad, EPIC_COORD_MAX, &rotation))
               : (!epic_rect_in_target(&cmd->dst) || !addressable(&cmd->dst)))
    return EPIC_EXEC_REJECT;
  /* Background = the clipped destination window; the source layer sits at
   * the unclipped destination so scaling keeps its phase and the canvas
   * clips it. */
  if (!layer_texture(&layers[1], epic_texture_by_id(cmd->texture), &cmd->src, alpha))
    return EPIC_EXEC_REJECT;
  if (alpha == 0)
    return EPIC_EXEC_OK;
  scale_x = rotating ? rotation.scale : scale_to(cmd->src.w, cmd->dst.w);
  scale_y = rotating ? rotation.scale : scale_to(cmd->src.h, cmd->dst.h);
  if (scale_x == 0 || scale_y == 0)
    return EPIC_EXEC_REJECT;

  layer_rgb565(&layers[0], target_at(cmd->clip.x, cmd->clip.y), target->width, cmd->clip.w,
               cmd->clip.h);
  layers[0].x_offset = (int16_t)cmd->clip.x;
  layers[0].y_offset = (int16_t)cmd->clip.y;
  layers[1].x_offset = (int16_t)cmd->dst.x;
  layers[1].y_offset = (int16_t)cmd->dst.y;
  layers[1].transform_cfg.pivot_x = 0;
  layers[1].transform_cfg.pivot_y = 0;
  layers[1].transform_cfg.scale_x = scale_x;
  layers[1].transform_cfg.scale_y = scale_y;
  layers[1].transform_cfg.h_mirror = mirror_x ? 1 : 0;
  if (rotating) {
    layers[1].x_offset = (int16_t)(rotation.x_q16 >> 16);
    layers[1].y_offset = (int16_t)(rotation.y_q16 >> 16);
    layers[1].x_offset_frac = (uint16_t)rotation.x_q16;
    layers[1].y_offset_frac = (uint16_t)rotation.y_q16;
    layers[1].transform_cfg.angle = rotation.angle;
  }
#if EPIC_HAS_V_MIRROR
  layers[1].transform_cfg.v_mirror = mirror_y ? 1 : 0;
#endif

  memcpy(&output, &layers[0], sizeof(output));
  output.color_mode = EPIC_OUTPUT_RGB565;
  /* An opaque source that covers the clip needs no read of the target. */
  const uint32_t covered = !rotating && alpha == EPIC_LAYER_OPAQUE &&
                           (layers[1].color_mode == EPIC_INPUT_RGB565 ||
                            layers[1].color_mode == EPIC_INPUT_RGB888) &&
                           cmd->clip.x >= cmd->dst.x &&
                           cmd->clip.y >= cmd->dst.y &&
                           cmd->clip.x + cmd->clip.w <= cmd->dst.x + cmd->dst.w &&
                           cmd->clip.y + cmd->clip.h <= cmd->dst.y + cmd->dst.h;

  started = HAL_DBG_DWT_GetCycles();
  transaction_begin();
#if EPIC_HAS_DITHER
  if (layers[1].color_mode == EPIC_INPUT_RGB888)
    dither(DITHER_RGB565);
#endif
  return transaction_result(
      HAL_EPIC_BlendStartEx_IT(&g_epic, &layers[covered], covered ? 1 : 2, &output), started);
}

/* Copy an RGB565 rectangle between the target and a packed tile through one
 * opaque input layer. */
static int copy_rgb565(uint16_t *from, uint32_t from_stride, uint16_t *to, uint32_t to_stride,
                       uint32_t width, uint32_t height) {
  EPIC_LayerConfigTypeDef layer;
  EPIC_LayerConfigTypeDef output;
  uint32_t started;

  layer_rgb565(&layer, from, from_stride, width, height);
  layer_rgb565(&output, to, to_stride, width, height);
  output.color_mode = EPIC_OUTPUT_RGB565;

  started = HAL_DBG_DWT_GetCycles();
  transaction_begin();
  return transaction_result(HAL_EPIC_BlendStartEx_IT(&g_epic, &layer, 1, &output), started);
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
