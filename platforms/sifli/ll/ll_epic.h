#ifndef __LL_EPIC_H
#define __LL_EPIC_H

#include <stdint.h>
#include "register.h"

#ifdef __cplusplus
extern "C"
{
#endif

/**
 * @file ll_epic.h
 * @brief Header-only low-level EPIC 2D engine APIs for SF32LB52x, SF32LB56x,
 *        SF32LB57x and SF32LB58x.
 *
 *        The engine blends its layers over a canvas color and writes the canvas
 *        to memory. Layers 0 and 1 copy pixels, the video layer also scales,
 *        mirrors and rotates, and layer 2 of SF32LB57x applies a 3x3 matrix.
 *        Coordinates are canvas pixels. Fixed-point positions are texel indices:
 *        an index names the centre of its texel.
 *
 *        Registers take effect while a drawing runs: write them when
 *        @ref ll_epic_is_busy returns 0 and the module clock is enabled.
 */

/*==============================================================================
 * Types
 *============================================================================*/

/** @defgroup LL_EPIC_FORMAT Layer Pixel Format */
/** @{ */
#define LL_EPIC_FORMAT_RGB565   EPIC_L0_CFG_FMT_RGB565
#define LL_EPIC_FORMAT_RGB888   EPIC_L0_CFG_FMT_RGB888
#define LL_EPIC_FORMAT_ARGB8888 EPIC_L0_CFG_FMT_ARGB8888
#define LL_EPIC_FORMAT_ARGB8565 EPIC_L0_CFG_FMT_ARGB8565
#define LL_EPIC_FORMAT_A8       EPIC_L0_CFG_FMT_A8 /**< Coverage of the layer color. */
#define LL_EPIC_FORMAT_A4       EPIC_L0_CFG_FMT_A4 /**< Coverage of the layer color. */
#define LL_EPIC_FORMAT_L8       EPIC_L0_CFG_FMT_L8 /**< Index into a palette. */
/** @} */

/** @defgroup LL_EPIC_OUTPUT_FORMAT Output Pixel Format */
/** @{ */
#define LL_EPIC_OUTPUT_FORMAT_RGB565   EPIC_AHB_CTRL_O_FMT_RGB565
#define LL_EPIC_OUTPUT_FORMAT_RGB888   EPIC_AHB_CTRL_O_FMT_RGB888
#define LL_EPIC_OUTPUT_FORMAT_ARGB8888 EPIC_AHB_CTRL_O_FMT_ARGB8888
#define LL_EPIC_OUTPUT_FORMAT_ARGB8565 EPIC_AHB_CTRL_O_FMT_ARGB8565
/** @} */

/**
 * @defgroup LL_EPIC_MIRROR Video Layer Mirroring
 *
 *           A mirror swaps the columns or rows of the layer's part on the canvas.
 *           LL_EPIC_MIRROR_V reads upwards: the layer address names the last row.
 *           LL_EPIC_MIRROR_H moves the row one pixel right when the position
 *           that would follow the last pixel needs no further source column.
 *           The row then begins with the pixel at that position.
 */
/** @{ */
#define LL_EPIC_MIRROR_NONE (0x0UL)
#ifdef EPIC_VL_MISC_CFG_H_MIRROR
#define LL_EPIC_MIRROR_H EPIC_VL_MISC_CFG_H_MIRROR
#define LL_EPIC_MIRROR_V EPIC_VL_MISC_CFG_V_MIRROR
#else
#define LL_EPIC_MIRROR_H EPIC_VL_MISC_CFG_MIRROR
#endif
/** @} */

/** @defgroup LL_EPIC_SCALE Video Layer Fixed Point */
/** @{ */
#define LL_EPIC_SCALE_Pos  (16U) /**< Fraction bits of a step or start. */
#define LL_EPIC_SCALE_NONE (1UL << LL_EPIC_SCALE_Pos)
#define LL_EPIC_TRIGO_Pos  EPIC_VL_MISC_CFG_SIN_FRAC_BIT /**< Fraction bits of a sine or cosine. */
/** @} */

/** @defgroup LL_EPIC_MATRIX Matrix Layer Fixed Point */
/** @{ */
#define LL_EPIC_MATRIX_SCALE_Pos  (20U) /**< Fraction bits of columns 0 and 1. */
#define LL_EPIC_MATRIX_OFFSET_Pos (16U) /**< Fraction bits of column 2. */
/** @} */

/**
 * @defgroup LL_EPIC_EZIP Layer Fed by the EZIP Decoder
 *
 *           The decoder feeds one layer of a drawing: its window is the layer's
 *           source, in ARGB8888 and with the window's width as the stride. The
 *           window ends at the last column and row the layer samples.
 */
/** @{ */
#define LL_EPIC_EZIP_VIDEO  (0U)
#define LL_EPIC_EZIP_LAYER0 (1U)
#define LL_EPIC_EZIP_LAYER1 (2U)
/** @} */

/** @defgroup LL_EPIC_PALETTE Palettes */
/** @{ */
#define LL_EPIC_PALETTE_OFFSET (0x400UL) /**< Bytes from the registers to palette 0. */
#define LL_EPIC_PALETTE_COLORS (256U)
/** @} */

/**
 * @brief Pixels of a layer and their place on the canvas.
 */
typedef struct
{
    uint32_t address; /**< Bus address of the first pixel. */
    uint32_t stride;  /**< Bytes from one row to the next. */
    uint32_t format;  /**< Pixel format, one of @ref LL_EPIC_FORMAT. */
    uint32_t alpha;   /**< Opacity, 0 to 255. */
    uint32_t color;   /**< 0xRRGGBB of a coverage format. */
    uint32_t x;       /**< Left column on the canvas. */
    uint32_t y;       /**< Top row on the canvas. */
    uint32_t width;   /**< Columns on the canvas. */
    uint32_t height;  /**< Rows on the canvas. */
} ll_epic_layer_config_t;

/**
 * @brief Source texels of the video layer.
 */
typedef struct
{
    uint32_t step_x;   /**< Texels per canvas column, 16 fraction bits. */
    uint32_t step_y;   /**< Texels per canvas row, 16 fraction bits. */
    uint32_t start_x;  /**< Texel of the first column, 16 fraction bits. */
    uint32_t start_y;  /**< Texel of the first row, 16 fraction bits. */
    uint32_t max_col;  /**< Last source column. */
    uint32_t max_line; /**< Last source row. */
    uint32_t mirror;   /**< Flags of @ref LL_EPIC_MIRROR. */
} ll_epic_sampling_config_t;

/**
 * @brief Rotation of the video layer's source around a pivot, before it is scaled.
 *
 *        Positions are texels from the point that @ref ll_epic_sampling_config_t
 *        starts at.
 */
typedef struct
{
    uint32_t degree;   /**< Clockwise angle, 1 to 359: names the quadrant. */
    uint32_t sine;     /**< Magnitude of the sine, LL_EPIC_TRIGO_Pos fraction bits. */
    uint32_t cosine;   /**< Magnitude of the cosine, LL_EPIC_TRIGO_Pos fraction bits. */
    int32_t pivot_x;   /**< Pivot column. */
    int32_t pivot_y;   /**< Pivot row. */
    int32_t source_x;  /**< Column of the source's first texel before rotation. */
    int32_t source_y;  /**< Row of the source's first texel before rotation. */
    uint32_t max_col;  /**< Last column that holds the source or its rotation. */
    uint32_t max_line; /**< Last row that holds the source or its rotation. */
} ll_epic_rotation_config_t;

/*==============================================================================
 * Control (COMMAND / STATUS)
 *============================================================================*/

/**
 * @brief Start drawing (COMMAND.START).
 * @param[in] epic EPIC instance pointer.
 */
static inline void ll_epic_start(EPIC_TypeDef *epic)
{
    WRITE_REG(epic->COMMAND, EPIC_COMMAND_START);
}

/**
 * @brief Check whether a drawing runs.
 * @param[in] epic EPIC instance pointer.
 * @return 1 while the engine is busy, 0 otherwise.
 */
static inline uint32_t ll_epic_is_busy(EPIC_TypeDef *epic)
{
    return (READ_REG(epic->STATUS) != 0U) ? 1UL : 0UL;
}

/*==============================================================================
 * Interrupt (SETTING / EOF_IRQ)
 *============================================================================*/

/**
 * @brief Enable the end-of-drawing interrupt (SETTING.EOF_IRQ_MASK = 1).
 * @param[in] epic EPIC instance pointer.
 */
static inline void ll_epic_enable_it_eof(EPIC_TypeDef *epic)
{
    SET_BIT(epic->SETTING, EPIC_SETTING_EOF_IRQ_MASK);
}

/**
 * @brief Disable the end-of-drawing interrupt (SETTING.EOF_IRQ_MASK = 0).
 * @param[in] epic EPIC instance pointer.
 */
static inline void ll_epic_disable_it_eof(EPIC_TypeDef *epic)
{
    CLEAR_BIT(epic->SETTING, EPIC_SETTING_EOF_IRQ_MASK);
}

/**
 * @brief Clear the end-of-drawing flag (EOF_IRQ, write 1 to clear).
 * @param[in] epic EPIC instance pointer.
 */
static inline void ll_epic_clear_flag_eof(EPIC_TypeDef *epic)
{
    WRITE_REG(epic->EOF_IRQ, EPIC_EOF_IRQ_IRQ_CAUSE | EPIC_EOF_IRQ_IRQ_STATUS);
}

/*==============================================================================
 * Canvas and Output (CANVAS_x / AHB_x)
 *============================================================================*/

/**
 * @brief Set the part of the canvas that is drawn.
 * @param[in] epic   EPIC instance pointer.
 * @param[in] x      Left column.
 * @param[in] y      Top row.
 * @param[in] width  Columns, at least 1.
 * @param[in] height Rows, at least 1.
 */
static inline void ll_epic_set_canvas(EPIC_TypeDef *epic, uint32_t x, uint32_t y, uint32_t width,
                                      uint32_t height)
{
    WRITE_REG(epic->CANVAS_TL_POS,
              MAKE_REG_VAL2(x, EPIC_CANVAS_TL_POS_X0) | MAKE_REG_VAL2(y, EPIC_CANVAS_TL_POS_Y0));
    WRITE_REG(epic->CANVAS_BR_POS, MAKE_REG_VAL2(x + width - 1U, EPIC_CANVAS_BR_POS_X1)
                                       | MAKE_REG_VAL2(y + height - 1U, EPIC_CANVAS_BR_POS_Y1));
}

/**
 * @brief Set the color below every layer (CANVAS_BG).
 * @param[in] epic  EPIC instance pointer.
 * @param[in] color 0xRRGGBB.
 */
static inline void ll_epic_set_canvas_color(EPIC_TypeDef *epic, uint32_t color)
{
    WRITE_REG(epic->CANVAS_BG, color & 0xFFFFFFUL);
}

/**
 * @brief Write the pixels of the topmost layer as they are, alpha included. Call
 *        after @ref ll_epic_set_canvas_color, which ends it.
 * @param[in] epic EPIC instance pointer.
 */
static inline void ll_epic_bypass_blending(EPIC_TypeDef *epic)
{
    SET_BIT(epic->CANVAS_BG, EPIC_CANVAS_BG_ALL_BLENDING_BYPASS);
}

/**
 * @brief Set the memory the canvas is written to.
 * @param[in] epic    EPIC instance pointer.
 * @param[in] format  Pixel format, one of @ref LL_EPIC_OUTPUT_FORMAT.
 * @param[in] address Address of the first canvas pixel.
 * @param[in] gap     Bytes from the end of one canvas row to the start of the next.
 */
static inline void ll_epic_set_output(EPIC_TypeDef *epic, uint32_t format, uint32_t address,
                                      uint32_t gap)
{
    MODIFY_REG(epic->AHB_CTRL, EPIC_AHB_CTRL_DESTINATION_Msk | EPIC_AHB_CTRL_O_FORMAT_Msk,
               EPIC_AHB_CTRL_DEST_RAM | format);
    WRITE_REG(epic->AHB_MEM, address);
    WRITE_REG(epic->AHB_STRIDE, gap);
}

/*==============================================================================
 * Layers (Lx_x / VL_x)
 *============================================================================*/

/**
 * @brief Make the value of a layer's CFG register. Every layer has the same fields.
 * @param[in] config Layer configuration.
 * @return CFG value of an active layer.
 */
static inline uint32_t ll_epic_make_layer_cfg(const ll_epic_layer_config_t *config)
{
    uint32_t cfg = EPIC_L0_CFG_ACTIVE | config->format
                   | MAKE_REG_VAL2(config->stride, EPIC_L0_CFG_WIDTH)
                   | MAKE_REG_VAL2(config->alpha, EPIC_L0_CFG_ALPHA);

    if (config->alpha < 255U)
    {
        /* The opacity replaces the alpha these formats lack and scales any other. */
        cfg |= ((LL_EPIC_FORMAT_RGB565 == config->format) || (LL_EPIC_FORMAT_RGB888 == config->format))
                   ? EPIC_L0_CFG_ALPHA_SEL
                   : EPIC_L0_CFG_ALPHA_BLEND;
    }
    return cfg;
}

/**
 * @brief Configure and enable layer 0 or 1. Layer 1 covers layer 0.
 * @param[in] epic     EPIC instance pointer.
 * @param[in] index    0 or 1. SF32LB52x has layer 0 only.
 * @param[in] config   Layer configuration.
 * @param[in] prefetch 1 to read ahead on chips with a prefetch bit.
 */
static inline void ll_epic_config_layer(EPIC_TypeDef *epic, uint32_t index,
                                        const ll_epic_layer_config_t *config, uint32_t prefetch)
{
    EPIC_LayerxTypeDef *layer = (EPIC_LayerxTypeDef *)&epic->L0_CFG + index;
    uint32_t cfg = ll_epic_make_layer_cfg(config);

#ifdef EPIC_L0_CFG_PREFETCH_EN
    if (prefetch)
    {
        cfg |= EPIC_L0_CFG_PREFETCH_EN;
    }
#else
    (void)prefetch;
#endif
    WRITE_REG(layer->TL_POS, MAKE_REG_VAL2(config->x, EPIC_L0_TL_POS_X0)
                                 | MAKE_REG_VAL2(config->y, EPIC_L0_TL_POS_Y0));
    WRITE_REG(layer->BR_POS, MAKE_REG_VAL2(config->x + config->width - 1U, EPIC_L0_BR_POS_X1)
                                 | MAKE_REG_VAL2(config->y + config->height - 1U, EPIC_L0_BR_POS_Y1));
    WRITE_REG(layer->SRC, config->address);
    WRITE_REG(layer->FILL, config->color & 0xFFFFFFUL);
    WRITE_REG(layer->CFG, cfg);
}

/**
 * @brief Disable layer 0 or 1.
 * @param[in] epic  EPIC instance pointer.
 * @param[in] index 0 or 1.
 */
static inline void ll_epic_disable_layer(EPIC_TypeDef *epic, uint32_t index)
{
    WRITE_REG(((EPIC_LayerxTypeDef *)&epic->L0_CFG + index)->CFG, 0U);
}

/**
 * @brief Configure and enable the video layer, above layer 0 and without rotation.
 * @param[in] epic     EPIC instance pointer.
 * @param[in] config   Layer configuration.
 * @param[in] sampling Source texels. The step applies to every canvas pixel of the layer.
 * @param[in] prefetch 1 to read ahead on chips with a prefetch bit.
 */
static inline void ll_epic_config_video_layer(EPIC_TypeDef *epic,
                                              const ll_epic_layer_config_t *config,
                                              const ll_epic_sampling_config_t *sampling,
                                              uint32_t prefetch)
{
    uint32_t cfg = ll_epic_make_layer_cfg(config);
    uint32_t misc = sampling->mirror;

#ifdef EPIC_VL_CFG_BLEND_DEPTH
    cfg |= MAKE_REG_VAL2(1U, EPIC_VL_CFG_BLEND_DEPTH);
#else
    misc |= MAKE_REG_VAL2(1U, EPIC_VL_MISC_CFG_BLEND_DEPTH);
#endif
#ifdef EPIC_VL_CFG_PREFETCH_EN
    if (prefetch)
    {
        cfg |= EPIC_VL_CFG_PREFETCH_EN;
    }
#else
    (void)prefetch;
#endif
    WRITE_REG(epic->VL_TL_POS,
              MAKE_REG_VAL2(config->x, EPIC_VL_TL_POS_X0) | MAKE_REG_VAL2(config->y, EPIC_VL_TL_POS_Y0));
    WRITE_REG(epic->VL_BR_POS, MAKE_REG_VAL2(config->x + config->width - 1U, EPIC_VL_BR_POS_X1)
                                   | MAKE_REG_VAL2(config->y + config->height - 1U, EPIC_VL_BR_POS_Y1));
    WRITE_REG(epic->VL_EXTENTS, MAKE_REG_VAL2(sampling->max_col, EPIC_VL_EXTENTS_MAX_COL)
                                    | MAKE_REG_VAL2(sampling->max_line, EPIC_VL_EXTENTS_MAX_LINE));
    WRITE_REG(epic->VL_SRC, config->address);
    WRITE_REG(epic->VL_ROT, EPIC_VL_ROT_CALC_CLR);
    WRITE_REG(epic->VL_SCALE_RATIO_H, MAKE_REG_VAL2(sampling->step_x, EPIC_VL_SCALE_RATIO_H_XPITCH));
    WRITE_REG(epic->VL_SCALE_RATIO_V, MAKE_REG_VAL2(sampling->step_y, EPIC_VL_SCALE_RATIO_V_YPITCH));
    WRITE_REG(epic->VL_FILL, config->color & 0xFFFFFFUL);
    WRITE_REG(epic->VL_MISC_CFG, misc);
    WRITE_REG(epic->VL_ROT_M_CFG1, 0U);
    WRITE_REG(epic->VL_SCALE_INIT_CFG1, MAKE_REG_VAL2(sampling->start_x, EPIC_VL_SCALE_INIT_CFG1_X_VAL));
    WRITE_REG(epic->VL_SCALE_INIT_CFG2, MAKE_REG_VAL2(sampling->start_y, EPIC_VL_SCALE_INIT_CFG2_Y_VAL));
    WRITE_REG(epic->VL_CFG, cfg);
}

/**
 * @brief Rotate the video layer. Call after @ref ll_epic_config_video_layer.
 * @param[in] epic     EPIC instance pointer.
 * @param[in] rotation Rotation configuration.
 */
static inline void ll_epic_set_video_rotation(EPIC_TypeDef *epic,
                                              const ll_epic_rotation_config_t *rotation)
{
    uint32_t misc = MAKE_REG_VAL2(rotation->sine, EPIC_VL_MISC_CFG_SIN_FORCE_VALUE)
                    | MAKE_REG_VAL2(rotation->cosine, EPIC_VL_MISC_CFG_COS_FORCE_VALUE);
    uint32_t rot = EPIC_VL_ROT_CALC_CLR | MAKE_REG_VAL2(rotation->degree, EPIC_VL_ROT_ROT_DEG);

#ifdef EPIC_VL_MISC_CFG_DEG_FORCE
    misc |= EPIC_VL_MISC_CFG_DEG_FORCE;
#else
    rot |= EPIC_VL_ROT_DEG_FORCE;
#endif
    SET_BIT(epic->VL_MISC_CFG, misc);
    WRITE_REG(epic->VL_ROT, rot);
    WRITE_REG(epic->VL_ROT_M_CFG1, EPIC_VL_ROT_M_CFG1_M_MODE
                                       | MAKE_REG_VAL2(rotation->max_col, EPIC_VL_ROT_M_CFG1_M_ROT_MAX_COL)
                                       | MAKE_REG_VAL2(rotation->max_line, EPIC_VL_ROT_M_CFG1_M_ROT_MAX_LINE));
    WRITE_REG(epic->VL_ROT_M_CFG2, MAKE_REG_VAL2(rotation->pivot_x, EPIC_VL_ROT_M_CFG2_M_PIVOT_X)
                                       | MAKE_REG_VAL2(rotation->pivot_y, EPIC_VL_ROT_M_CFG2_M_PIVOT_Y));
    WRITE_REG(epic->VL_ROT_M_CFG3, MAKE_REG_VAL2(rotation->source_x, EPIC_VL_ROT_M_CFG3_M_XTL)
                                       | MAKE_REG_VAL2(rotation->source_y, EPIC_VL_ROT_M_CFG3_M_YTL));
}

/**
 * @brief Disable the video layer.
 * @param[in] epic EPIC instance pointer.
 */
static inline void ll_epic_disable_video_layer(EPIC_TypeDef *epic)
{
    WRITE_REG(epic->VL_CFG, 0U);
}

#ifdef EPIC_L2_MAT_A0_VAL
/**
 * @brief Configure and enable the matrix layer, above every other layer.
 *
 *        A canvas pixel (x, y) shows the texel (u / w, v / w), where
 *        [u v w] = matrix * [x y 1]. Pixels that map outside the source are left
 *        to the layers below.
 * @param[in] epic     EPIC instance pointer.
 * @param[in] config   Layer configuration. The layer draws no coverage format and no L8.
 * @param[in] max_col  Last source column.
 * @param[in] max_line Last source row.
 * @param[in] matrix   Row-major matrix with the fraction bits of @ref LL_EPIC_MATRIX.
 */
static inline void ll_epic_config_matrix_layer(EPIC_TypeDef *epic,
                                               const ll_epic_layer_config_t *config,
                                               uint32_t max_col, uint32_t max_line,
                                               const int32_t matrix[9])
{
    volatile uint32_t *values = &epic->L2_MAT_A0;

    WRITE_REG(epic->L2_TL_POS,
              MAKE_REG_VAL2(config->x, EPIC_L0_TL_POS_X0) | MAKE_REG_VAL2(config->y, EPIC_L0_TL_POS_Y0));
    WRITE_REG(epic->L2_BR_POS, MAKE_REG_VAL2(config->x + config->width - 1U, EPIC_L0_BR_POS_X1)
                                   | MAKE_REG_VAL2(config->y + config->height - 1U, EPIC_L0_BR_POS_Y1));
    WRITE_REG(epic->L2_SRC, config->address);
    WRITE_REG(epic->L2_MISC_CFG, EPIC_L2_MISC_CFG_CACHE_EN
                                     | MAKE_REG_VAL2(max_col, EPIC_L2_MISC_CFG_MAX_COL)
                                     | MAKE_REG_VAL2(max_line, EPIC_L2_MISC_CFG_MAX_LINE));
    for (uint32_t i = 0; i < 9U; i++)
    {
        WRITE_REG(values[i], (uint32_t)matrix[i]);
    }
    WRITE_REG(epic->L2_CFG, ll_epic_make_layer_cfg(config));
}

/**
 * @brief Disable the matrix layer.
 * @param[in] epic EPIC instance pointer.
 */
static inline void ll_epic_disable_matrix_layer(EPIC_TypeDef *epic)
{
    WRITE_REG(epic->L2_CFG, 0U);
}
#endif /* EPIC_L2_MAT_A0_VAL */

/**
 * @brief Let the EZIP decoder feed a layer. Call after the layer's configuration.
 * @param[in] epic  EPIC instance pointer.
 * @param[in] layer One of @ref LL_EPIC_EZIP.
 */
static inline void ll_epic_connect_ezip(EPIC_TypeDef *epic, uint32_t layer)
{
#ifdef EPIC_COENG_CFG_EZIP_EN
    WRITE_REG(epic->COENG_CFG, EPIC_COENG_CFG_EZIP_EN | MAKE_REG_VAL2(layer, EPIC_COENG_CFG_EZIP_CH_SEL));
#else
    if (LL_EPIC_EZIP_VIDEO == layer)
    {
        CLEAR_BIT(epic->VL_MISC_CFG, EPIC_VL_MISC_CFG_EZIP_SEL);
        SET_BIT(epic->VL_CFG, EPIC_VL_CFG_EZIP_EN);
    }
    else
    {
        EPIC_LayerxTypeDef *config = (EPIC_LayerxTypeDef *)&epic->L0_CFG + (layer - LL_EPIC_EZIP_LAYER0);

        CLEAR_BIT(config->MISC_CFG, EPIC_L0_MISC_CFG_EZIP_SEL);
        SET_BIT(config->CFG, EPIC_L0_CFG_EZIP_EN);
    }
#endif
}

/**
 * @brief Let every layer read memory again.
 * @param[in] epic EPIC instance pointer.
 */
static inline void ll_epic_disconnect_ezip(EPIC_TypeDef *epic)
{
#ifdef EPIC_COENG_CFG_EZIP_EN
    WRITE_REG(epic->COENG_CFG, 0U);
#else
    (void)epic; /* the layer's configuration holds the switch */
#endif
}

/**
 * @brief Write palette 0, which L8 layers read.
 * @param[in] epic   EPIC instance pointer.
 * @param[in] colors LL_EPIC_PALETTE_COLORS colors, 0xAARRGGBB.
 */
static inline void ll_epic_set_palette(EPIC_TypeDef *epic, const uint32_t *colors)
{
    volatile uint32_t *palette = (volatile uint32_t *)((uint32_t)epic + LL_EPIC_PALETTE_OFFSET);

    for (uint32_t i = 0; i < LL_EPIC_PALETTE_COLORS; i++)
    {
        palette[i] = colors[i];
    }
}

/*==============================================================================
 * Dithering (DITHER_CONF)
 *============================================================================*/

#ifdef EPIC_DITHER_CONF_RD_EN
/**
 * @brief Add random noise to the bits the output format drops.
 * @param[in] epic  EPIC instance pointer.
 * @param[in] red   Dropped bits of red, 0 to 4.
 * @param[in] green Dropped bits of green, 0 to 4.
 * @param[in] blue  Dropped bits of blue, 0 to 4.
 */
static inline void ll_epic_enable_dither(EPIC_TypeDef *epic, uint32_t red, uint32_t green,
                                         uint32_t blue)
{
    WRITE_REG(epic->DITHER_CONF, EPIC_DITHER_CONF_RD_EN | EPIC_DITHER_CONF_LFSR_LOAD
                                     | EPIC_DITHER_CONF_LFSR_LOAD_SEL_Msk
                                     | MAKE_REG_VAL2(red, EPIC_DITHER_CONF_RD_REDW)
                                     | MAKE_REG_VAL2(green, EPIC_DITHER_CONF_RD_GREENW)
                                     | MAKE_REG_VAL2(blue, EPIC_DITHER_CONF_RD_BLUEW));
}

/**
 * @brief Disable dithering.
 * @param[in] epic EPIC instance pointer.
 */
static inline void ll_epic_disable_dither(EPIC_TypeDef *epic)
{
    WRITE_REG(epic->DITHER_CONF, 0U);
}
#endif /* EPIC_DITHER_CONF_RD_EN */

#ifdef __cplusplus
}
#endif

#endif /* __LL_EPIC_H */
