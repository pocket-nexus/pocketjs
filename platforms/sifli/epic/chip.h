/* Per-chip constants for the EPIC executor, derived from the SiFli SDK
 * feature gates (bf0_hal_epic.h) and the build configuration. They become
 * the executor's capabilities; the renderer never plans a command the chip
 * cannot run. */
#pragma once
#include "rtconfig.h"

#include "bf0_hal.h"
#include "bf0_hal_epic.h"

#if !defined(SF32LB58X) && !defined(SF32LB57X) && !defined(SF32LB56X) && \
    !defined(SF32LB55X) && !defined(SF32LB52X)
#error "pocketjs epic: unsupported SiFli chip"
#endif

/* Largest extent per axis a transaction may address after the HAL re-bases
 * every layer to its minimum corner: 1010 on 55x/56x/58x, 505 on 52x/57x. */
#define EPIC_COORD_MAX ((uint32_t)EPIC_COORDINATES_MAX)

/* Native rotation path validated on 52x; independent of VG Lite. */
#if defined(SF32LB52X)
#define EPIC_HAS_ROTATE 1
#else
#define EPIC_HAS_ROTATE 0
#endif

/* Projective source layers (57x): one 3x3 matrix per transaction. */
#ifdef EPIC_SUPPORT_TRANS_MATRIX
#define EPIC_HAS_MATRIX 1
#else
#define EPIC_HAS_MATRIX 0
#endif

/* A8 coverage layers with a fixed color (everything after 55x). */
#ifdef EPIC_SUPPORT_A8
#define EPIC_HAS_A8 1
#else
#define EPIC_HAS_A8 0
#endif

/* 8-bit indexed native textures with a hardware lookup table. */
#ifdef EPIC_SUPPORT_L8
#define EPIC_HAS_L8 1
#else
#define EPIC_HAS_L8 0
#endif

/* Dithering of opaque 24-bit textures. */
#ifdef SF32LB57X
#define EPIC_HAS_DITHER 1
#else
#define EPIC_HAS_DITHER 0
#endif

/* Vertical mirroring on the video layer exists on 52x/57x only. */
#if defined(SF32LB52X) || defined(SF32LB57X)
#define EPIC_HAS_V_MIRROR 1
#else
#define EPIC_HAS_V_MIRROR 0
#endif

/* VG Lite (V2D GPU) exists on 58x only and needs the SDK's USING_VGLITE. */
#if defined(SF32LB58X) && defined(USING_VGLITE) && defined(POCKETJS_EPIC_VGLITE)
#define EPIC_HAS_VGLITE 1
#else
#define EPIC_HAS_VGLITE 0
#endif
