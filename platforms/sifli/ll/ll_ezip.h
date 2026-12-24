#ifndef __LL_EZIP_H
#define __LL_EZIP_H

#include <stdint.h>
#include "register.h"

#ifdef __cplusplus
extern "C"
{
#endif

/**
 * @file ll_ezip.h
 * @brief Header-only low-level EZIP decompressor APIs for SF32LB52x, SF32LB56x,
 *        SF32LB57x and SF32LB58x.
 *
 *        The decoder expands one window of a compressed image into memory, in the
 *        pixel layout of the stream, or into a layer of EPIC, as ARGB8888. A
 *        window has no gap between its rows.
 *
 *        Write registers while no image is being decoded and the module clock is
 *        enabled.
 */

/*==============================================================================
 * Types
 *============================================================================*/

/** @defgroup LL_EZIP_OUTPUT Output */
/** @{ */
#define LL_EZIP_OUTPUT_EPIC   (0x0UL)                 /**< The layer EPIC reads from the decoder. */
#define LL_EZIP_OUTPUT_MEMORY EZIP_EZIP_PARA_OUT_SEL  /**< Memory. */
/** @} */

/** @defgroup LL_EZIP_FLAG Status Flags */
/** @{ */
#define LL_EZIP_FLAG_END   EZIP_INT_STA_END_INT_STA   /**< The window is complete. */
#define LL_EZIP_FLAG_ROW   EZIP_INT_STA_ROW_ERR_STA   /**< The stream ends early or a row is wrong. */
#define LL_EZIP_FLAG_BTYPE EZIP_INT_STA_BTYPE_ERR_STA /**< Unknown block type. */
#define LL_EZIP_FLAG_ETYPE EZIP_INT_STA_ETYPE_ERR_STA /**< Unknown color type. */
#ifdef EZIP_INT_STA_FTYPE_ERR_STA
#define LL_EZIP_FLAG_FTYPE  EZIP_INT_STA_FTYPE_ERR_STA /**< Filter the decoder has no row memory for. */
#define LL_EZIP_FLAG_WINDOW EZIP_INT_STA_WIND_ERR_STA  /**< Compression window it does not support. */
#define LL_EZIP_FLAG_ERRORS (LL_EZIP_FLAG_ROW | LL_EZIP_FLAG_BTYPE | LL_EZIP_FLAG_ETYPE \
                             | LL_EZIP_FLAG_FTYPE | LL_EZIP_FLAG_WINDOW)
#else
#define LL_EZIP_FLAG_ERRORS (LL_EZIP_FLAG_ROW | LL_EZIP_FLAG_BTYPE | LL_EZIP_FLAG_ETYPE)
#endif
/** @} */

/**
 * @brief Window of an image to decode.
 */
typedef struct
{
    uint32_t source;      /**< Bus address of the stream, a multiple of 4. */
    uint32_t output;      /**< One of @ref LL_EZIP_OUTPUT. */
    uint32_t destination; /**< Memory output: address of the first pixel, a multiple of 4. Whole
                               words are written: up to 3 bytes behind the window change. */
    uint32_t x;           /**< First column. */
    uint32_t y;           /**< First row. */
    uint32_t width;       /**< Columns, at least 1. */
    uint32_t height;      /**< Rows, at least 1. */
} ll_ezip_config_t;

/*==============================================================================
 * Decoding (EZIP_PARA / SRC_ADDR / DST_ADDR / START_POINT / END_POINT)
 *============================================================================*/

/**
 * @brief Configure the decoder.
 * @param[in] ezip   EZIP instance pointer.
 * @param[in] config Window and its destination.
 */
static inline void ll_ezip_config(EZIP_TypeDef *ezip, const ll_ezip_config_t *config)
{
    WRITE_REG(ezip->EZIP_PARA, config->output);
    WRITE_REG(ezip->SRC_ADDR, config->source);
    WRITE_REG(ezip->DST_ADDR, config->destination);
    WRITE_REG(ezip->START_POINT, MAKE_REG_VAL2(config->x, EZIP_START_POINT_START_COL)
                                     | MAKE_REG_VAL2(config->y, EZIP_START_POINT_START_ROW));
    WRITE_REG(ezip->END_POINT, MAKE_REG_VAL2(config->x + config->width - 1U, EZIP_END_POINT_END_COL)
                                   | MAKE_REG_VAL2(config->y + config->height - 1U, EZIP_END_POINT_END_ROW));
    WRITE_REG(ezip->GREY_PARA, EZIP_GREY_PARA_GREY_PARA_Msk);
}

/**
 * @brief Start decoding (EZIP_CTRL). Start the decoder before the EPIC drawing
 *        that reads it.
 * @param[in] ezip EZIP instance pointer.
 */
static inline void ll_ezip_start(EZIP_TypeDef *ezip)
{
    WRITE_REG(ezip->EZIP_CTRL, EZIP_EZIP_CTRL_EZIP_CTRL);
}

/*==============================================================================
 * Interrupt and Status (INT_EN / INT_MASK / INT_STA)
 *============================================================================*/

/**
 * @brief Select the flags that raise the interrupt.
 * @param[in] ezip  EZIP instance pointer.
 * @param[in] flags Combination of @ref LL_EZIP_FLAG, 0 for none.
 */
static inline void ll_ezip_set_it(EZIP_TypeDef *ezip, uint32_t flags)
{
    WRITE_REG(ezip->INT_EN, flags);
}

/**
 * @brief Get the status flags. They are set whether they raise the interrupt or not.
 * @param[in] ezip EZIP instance pointer.
 * @return Combination of @ref LL_EZIP_FLAG and other bits.
 */
static inline uint32_t ll_ezip_get_flags(EZIP_TypeDef *ezip)
{
    return READ_REG(ezip->INT_STA);
}

/**
 * @brief Clear every status flag (INT_MASK / INT_STA, write 1 to clear).
 * @param[in] ezip EZIP instance pointer.
 */
static inline void ll_ezip_clear_flags(EZIP_TypeDef *ezip)
{
    WRITE_REG(ezip->INT_MASK, 0xFFFFFFFFUL);
    WRITE_REG(ezip->INT_STA, 0xFFFFFFFFUL);
}

#ifdef __cplusplus
}
#endif

#endif /* __LL_EZIP_H */
