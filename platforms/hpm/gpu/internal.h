/* Internal interfaces shared across the HPM6880 hybrid GPU executor modules:
 * device.c (coordinator & texture pool), vglite.c (Vivante GC555), pdma.c (HPM_PDMA). */
#pragma once
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#include "pocket/hpm.h"

/* Portable PocketJS texture PSM codes (mirror pocket_spec::psm). */
#define HPM_PSM_5650 0u
#define HPM_PSM_4444 2u
#define HPM_PSM_8888 3u
#define HPM_PSM_T8 5u

#define HPM_PALETTE_BYTES 1024u

#ifndef POCKETJS_HPM_GPU_MASK_KB
#define POCKETJS_HPM_GPU_MASK_KB 128u
#endif

#ifndef POCKETJS_HPM_GPU_TILE_KB
#define POCKETJS_HPM_GPU_TILE_KB 128u
#endif

#ifndef POCKETJS_HPM_GPU_MAX_TEXTURES
#define POCKETJS_HPM_GPU_MAX_TEXTURES 64u
#endif

#ifndef POCKETJS_HPM_GPU_TEX_POOL_KB
#define POCKETJS_HPM_GPU_TEX_POOL_KB 6144u
#endif

#ifndef POCKETJS_HPM_GPU_MIN_PIXELS
#define POCKETJS_HPM_GPU_MIN_PIXELS 1u
#endif

#ifndef POCKETJS_HPM_PDMA_MIN_PIXELS
#define POCKETJS_HPM_PDMA_MIN_PIXELS 16u
#endif

#define HPM_GPU_COORD_MAX 2048u
#define HPM_GPU_MASK_ALIGN 16u

#define HPM_EXEC_OK 0
#define HPM_EXEC_REJECT 1
#define HPM_EXEC_ERROR (-1)

typedef struct {
  uint16_t *pixels;
  uint32_t width;
  uint32_t height;
} hpm_gpu_target;

typedef struct {
  bool used;
  /* Portable PocketJS PSM code of the registered texture. */
  uint32_t psm;
  /* Width and height in texels. */
  uint32_t width;
  uint32_t height;
  /* Non-cacheable SDRAM copy aligned to 64 bytes with row stride aligned to
   * 16 * bpp bytes (satisfies GC555 gcFEATURE_VG_16PIXELS_ALIGNED).
   * For HPM_PSM_5650, texels are converted to standard RGB565 (R=15:11, G=10:5,
   * B=4:0) so both VG-Lite (VG_LITE_BGR565) and PDMA (display_pixel_format_rgb565)
   * can read the same staging buffer. */
  uint8_t *pixels;
  uint32_t stride_bytes;
  uint32_t pixel_alloc_bytes;
  uint32_t pool_offset;
  uint32_t pool_size;
  /* Non-null for HPM_PSM_T8: 256 ARGB8888 CLUT words ready for vg_lite_set_CLUT. */
  uint32_t *clut;
  bool has_alpha;
} hpm_gpu_texture;

/* Shared accessors implemented in device.c */
const hpm_gpu_target *hpm_gpu_bound_target(void);
bool hpm_gpu_framebuffer_info(uint32_t fb_index, uint16_t **pixels, uint32_t *width,
                              uint32_t *height);
const hpm_gpu_texture *hpm_gpu_texture_by_id(uint32_t id);
uint8_t *hpm_gpu_mask_plane(uint32_t id, size_t *length);
uint16_t *hpm_gpu_tile_plane(uint32_t id, size_t *length);
bool hpm_gpu_rect_in_target(const pocket_hpm_gpu_rect *rect);
void hpm_gpu_profile_submit_us(uint64_t elapsed_us, bool is_pdma);
void hpm_gpu_profile_flush_us(uint64_t elapsed_us);
void hpm_gpu_profile_wait_us(uint64_t elapsed_us);

/* VG-Lite (Vivante GC555) backend implemented in vglite.c */
bool hpm_vglite_open(uint32_t *chip_id_out, uint32_t *chip_rev_out);
void hpm_vglite_close(void);
bool hpm_vglite_ready(void);
bool hpm_vglite_has_pending(void);
void hpm_vglite_bind(const hpm_gpu_target *target);
void hpm_vglite_forget_clut(const uint32_t *clut);
int hpm_vglite_fill(const pocket_hpm_gpu_cmd *cmd);
int hpm_vglite_fill_quad(const pocket_hpm_gpu_cmd *cmd);
int hpm_vglite_blend_a8(const pocket_hpm_gpu_cmd *cmd);
int hpm_vglite_gradient(const pocket_hpm_gpu_cmd *cmd);
int hpm_vglite_blit(const pocket_hpm_gpu_cmd *cmd, bool quad);
int hpm_vglite_flush(void);
int hpm_vglite_wait(void);

/* HPM_PDMA backend implemented in pdma.c */
bool hpm_pdma_open(void);
void hpm_pdma_close(void);
bool hpm_pdma_ready(void);
int hpm_pdma_fill(const pocket_hpm_gpu_cmd *cmd);
int hpm_pdma_blit_rgb565(const pocket_hpm_gpu_cmd *cmd);
int hpm_pdma_tile_out(const pocket_hpm_gpu_cmd *cmd);
int hpm_pdma_tile_in(const pocket_hpm_gpu_cmd *cmd);
int hpm_pdma_wait(void);
