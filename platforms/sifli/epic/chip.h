/* Per-chip constants for the EPIC executor, derived from the chip's registers
 * and the build configuration. They become the executor's capabilities; the
 * renderer never plans a command the chip cannot run. */
#pragma once
#include "rtconfig.h"

#include "bf0_hal.h"
#include "mem_section.h"

#if !defined(SF32LB58X) && !defined(SF32LB57X) && !defined(SF32LB56X) && !defined(SF32LB52X)
#error "pocketjs epic: unsupported SiFli chip"
#endif

/* Largest extent of a drawing per axis. */
#if defined(SF32LB52X) || defined(SF32LB57X)
#define EPIC_COORD_MAX 505u
#else
#define EPIC_COORD_MAX 1010u
#endif

/* Native rotation path validated on 52x; independent of VG Lite. */
#if defined(SF32LB52X)
#define EPIC_HAS_ROTATE 1
#else
#define EPIC_HAS_ROTATE 0
#endif

/* A second layer that copies pixels. 52x has the registers and draws nothing. */
#if defined(SF32LB52X)
#define EPIC_HAS_LAYER1 0
#else
#define EPIC_HAS_LAYER1 1
#endif

/* Projective source layers (57x): one 3x3 matrix per drawing. */
#ifdef EPIC_L2_MAT_A0_VAL
#define EPIC_HAS_MATRIX 1
#else
#define EPIC_HAS_MATRIX 0
#endif

/* Dithering of opaque 24-bit textures. */
#ifdef EPIC_DITHER_CONF_RD_EN
#define EPIC_HAS_DITHER 1
#else
#define EPIC_HAS_DITHER 0
#endif

/* Vertical mirroring on the video layer exists on 52x/57x only. */
#ifdef EPIC_VL_MISC_CFG_V_MIRROR
#define EPIC_HAS_V_MIRROR 1
#else
#define EPIC_HAS_V_MIRROR 0
#endif

/* The EZIP decoder, and the longest compression window it supports, in bytes. */
#ifdef POCKETJS_EPIC_EZIP
#define EPIC_HAS_EZIP 1
#else
#define EPIC_HAS_EZIP 0
#endif
#ifdef SF32LB57X
#define EZIP_WINDOW_MAX 2048u
#else
#define EZIP_WINDOW_MAX 8192u
#endif

/* Units of 64 KB in SRAM for copies of turned and projected images. */
#if (EPIC_HAS_ROTATE || EPIC_HAS_MATRIX) && defined(POCKETJS_EPIC_SRAM_TEXTURES)
#define EPIC_SRAM_TEXTURES POCKETJS_EPIC_SRAM_TEXTURES
#else
#define EPIC_SRAM_TEXTURES 0
#endif

/* Rows of `bytes` worth reading ahead. The video layer has its own switch, and
 * only 58x uses it. */
#ifdef SF32LB58X
#define EPIC_PREFETCH(bytes) ((bytes) > 63u)
#define EPIC_VIDEO_PREFETCH(bytes) EPIC_PREFETCH(bytes)
#else
#define EPIC_PREFETCH(bytes) ((void)(bytes), 1u)
#define EPIC_VIDEO_PREFETCH(bytes) ((void)(bytes), 0u)
#endif

/* Code that runs for every drawing. The renderer evicts it from the cache between two
 * drawings. */
#ifdef POCKETJS_EPIC_SRAM_CODE
#define EPIC_FRAME_CODE(function) L1_RET_CODE_SECT(pocketjs_epic, function)
#else
#define EPIC_FRAME_CODE(function) function
#endif

/* The interrupt handler's code. 52x always runs it from SRAM: read from flash it starts
 * the next drawing 400 cycles later. */
#if defined(SF32LB52X) || defined(POCKETJS_EPIC_SRAM_CODE)
#define EPIC_HANDLER_CODE(function) L1_RET_CODE_SECT(pocketjs_epic_handler, function)
#else
#define EPIC_HANDLER_CODE(function) function
#endif

/* VG Lite (V2D GPU) exists on 58x only and needs the SDK's USING_VGLITE. */
#if defined(SF32LB58X) && defined(USING_VGLITE) && defined(POCKETJS_EPIC_VGLITE)
#define EPIC_HAS_VGLITE 1
#else
#define EPIC_HAS_VGLITE 0
#endif
