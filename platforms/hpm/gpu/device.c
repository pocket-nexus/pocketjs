/* HPM6880 hybrid VG-Lite (GC555) + PDMA GPU executor behind pocket_hpm_gpu_ops.
 *
 * SDRAM staging buffers:
 * - 2x A8 mask planes (128 KB each, 64B aligned, 16B row stride aligned) in
 *   L1-cached SDRAM with targeted l1c_dc_writeback before VG-Lite blends
 * - 2x RGB565 fallback tiles (128 KB each, 64B aligned) in L1-cached SDRAM
 *   with targeted l1c_dc_invalidate / l1c_dc_writeback around PDMA transfers
 * - 6 MiB non-cacheable texture staging pool (64B aligned, 16-pixel stride padded)
 *   storing owned copies of registered textures so Deferred frames overlap CPU work
 *   and both VG-Lite and PDMA can sample RGB565 textures without cache flushes. */
#include <stdio.h>
#include <string.h>

#include "hpm_common.h"
#include "internal.h"

#define PLANE_SLOTS 2u
#define MAX_FRAMEBUFFERS 4u
#define MASK_BYTES ((size_t)POCKETJS_HPM_GPU_MASK_KB * 1024u)
#define TILE_PIXELS ((size_t)POCKETJS_HPM_GPU_TILE_KB * 1024u / sizeof(uint16_t))
#define TEX_POOL_BYTES ((size_t)POCKETJS_HPM_GPU_TEX_POOL_KB * 1024u)
#define POOL_GRANULE 64u
#define POOL_UNITS (TEX_POOL_BYTES / POOL_GRANULE)
#define PDMA_FILL_THRESHOLD 16384u

enum {
  ENGINE_NONE = 0,
  ENGINE_VGLITE = 1,
  ENGINE_PDMA = 2,
};

/* Cached SDRAM staging planes: CPU glyph/mask/tile writes run at full L1
 * D-cache speed, with targeted l1c_dc_writeback / l1c_dc_invalidate calls in
 * vglite.c and pdma.c before GPU/PDMA reads and after PDMA TileOut writes. */
__attribute__((aligned(64)))
static uint8_t g_masks[PLANE_SLOTS][MASK_BYTES];

__attribute__((aligned(64)))
static uint16_t g_tiles[PLANE_SLOTS][TILE_PIXELS];

ATTR_PLACE_AT_NONCACHEABLE __attribute__((aligned(64)))
static uint8_t g_tex_pool[TEX_POOL_BYTES];

__attribute__((aligned(64)))
static uint32_t g_cluts[POCKETJS_HPM_GPU_MAX_TEXTURES][256];

/* Simple free-interval allocator over g_tex_pool (up to MAX_TEXTURES blocks). */
typedef struct {
  uint32_t offset;
  uint32_t size;
} pool_span;

struct pocket_hpm_gpu {
  bool open;
  bool vglite_ok;
  bool pdma_ok;
  uint32_t engine;
  pocket_hpm_gpu_policy policy;
  uint16_t *framebuffers[MAX_FRAMEBUFFERS];
  uint32_t framebuffer_count;
  uint32_t width;
  uint32_t height;
  hpm_gpu_target target;
  hpm_gpu_texture textures[POCKETJS_HPM_GPU_MAX_TEXTURES];
  uint32_t pool_used;
  pocket_hpm_gpu_profile profile;
  pocket_hpm_gpu_ops ops;
};

static pocket_hpm_gpu g_gpu;

static inline uint32_t align_up_u32(uint32_t value, uint32_t align) {
  return (value + align - 1u) & ~(align - 1u);
}

const hpm_gpu_target *hpm_gpu_bound_target(void) { return &g_gpu.target; }

bool hpm_gpu_framebuffer_info(uint32_t fb_index, uint16_t **pixels, uint32_t *width,
                              uint32_t *height) {
  if (!g_gpu.open || fb_index >= g_gpu.framebuffer_count)
    return false;
  if (pixels != NULL)
    *pixels = g_gpu.framebuffers[fb_index];
  if (width != NULL)
    *width = g_gpu.width;
  if (height != NULL)
    *height = g_gpu.height;
  return true;
}

const hpm_gpu_texture *hpm_gpu_texture_by_id(uint32_t id) {
  if (id == 0u || id > POCKETJS_HPM_GPU_MAX_TEXTURES || !g_gpu.textures[id - 1u].used)
    return NULL;
  return &g_gpu.textures[id - 1u];
}

uint8_t *hpm_gpu_mask_plane(uint32_t id, size_t *length) {
  if (id >= PLANE_SLOTS)
    return NULL;
  if (length != NULL)
    *length = MASK_BYTES;
  return g_masks[id];
}

uint16_t *hpm_gpu_tile_plane(uint32_t id, size_t *length) {
  if (id >= PLANE_SLOTS)
    return NULL;
  if (length != NULL)
    *length = TILE_PIXELS;
  return g_tiles[id];
}

bool hpm_gpu_rect_in_target(const pocket_hpm_gpu_rect *rect) {
  const hpm_gpu_target *t = &g_gpu.target;
  return rect->w > 0u && rect->h > 0u && rect->x < t->width && rect->y < t->height &&
         rect->w <= t->width - rect->x && rect->h <= t->height - rect->y;
}

void hpm_gpu_profile_submit_us(uint64_t elapsed_us, bool is_pdma) {
  g_gpu.profile.submit_us += elapsed_us;
  if (is_pdma)
    ++g_gpu.profile.pdma_commands;
  else
    ++g_gpu.profile.vglite_commands;
}

void hpm_gpu_profile_flush_us(uint64_t elapsed_us) { g_gpu.profile.submit_us += elapsed_us; }

void hpm_gpu_profile_wait_us(uint64_t elapsed_us) { g_gpu.profile.wait_us += elapsed_us; }

/* ---- Non-cacheable texture staging pool allocator ------------------------ */

static bool pool_alloc(uint32_t bytes, uint32_t *offset_out, uint32_t *size_out) {
  const uint32_t need = align_up_u32(bytes, POOL_GRANULE);
  if (need == 0u || need > TEX_POOL_BYTES)
    return false;

  /* Collect used intervals sorted by offset (at most MAX_TEXTURES entries). */
  pool_span used[POCKETJS_HPM_GPU_MAX_TEXTURES];
  uint32_t count = 0u;
  for (uint32_t i = 0; i < POCKETJS_HPM_GPU_MAX_TEXTURES; ++i) {
    if (!g_gpu.textures[i].used || g_gpu.textures[i].pool_size == 0u)
      continue;
    pool_span s = {.offset = g_gpu.textures[i].pool_offset, .size = g_gpu.textures[i].pool_size};
    uint32_t pos = count;
    while (pos > 0u && used[pos - 1u].offset > s.offset) {
      used[pos] = used[pos - 1u];
      --pos;
    }
    used[pos] = s;
    ++count;
  }

  uint32_t cursor = 0u;
  for (uint32_t i = 0; i < count; ++i) {
    if (used[i].offset >= cursor && used[i].offset - cursor >= need) {
      *offset_out = cursor;
      *size_out = need;
      g_gpu.pool_used += need;
      g_gpu.profile.texture_pool_used = g_gpu.pool_used;
      return true;
    }
    const uint32_t end = used[i].offset + used[i].size;
    if (end > cursor)
      cursor = end;
  }
  if (TEX_POOL_BYTES >= cursor && TEX_POOL_BYTES - cursor >= need) {
    *offset_out = cursor;
    *size_out = need;
    g_gpu.pool_used += need;
    g_gpu.profile.texture_pool_used = g_gpu.pool_used;
    return true;
  }
  return false;
}

static void pool_free(uint32_t size) {
  if (g_gpu.pool_used >= size)
    g_gpu.pool_used -= size;
  else
    g_gpu.pool_used = 0u;
  g_gpu.profile.texture_pool_used = g_gpu.pool_used;
}

/* ---- Engine arbitration -------------------------------------------------- */

static int wait_all(void) {
  int rc = HPM_EXEC_OK;
  if (g_gpu.vglite_ok && hpm_vglite_wait() != HPM_EXEC_OK)
    rc = HPM_EXEC_ERROR;
  if (g_gpu.pdma_ok && hpm_pdma_wait() != HPM_EXEC_OK)
    rc = HPM_EXEC_ERROR;
  g_gpu.engine = ENGINE_NONE;
  return rc;
}

static int switch_engine(uint32_t next) {
  if (g_gpu.engine == next)
    return HPM_EXEC_OK;
  int rc = HPM_EXEC_OK;
  if (g_gpu.engine == ENGINE_VGLITE)
    rc = hpm_vglite_wait();
  else if (g_gpu.engine == ENGINE_PDMA)
    rc = hpm_pdma_wait();
  if (g_gpu.engine != ENGINE_NONE)
    ++g_gpu.profile.engine_switches;
  g_gpu.engine = next;
  return rc;
}

static bool prefer_pdma_for_fill(const pocket_hpm_gpu_cmd *cmd) {
  if (!g_gpu.pdma_ok)
    return false;
  if (g_gpu.policy == POCKET_HPM_GPU_POLICY_VGLITE_ONLY)
    return false;
  if (g_gpu.policy == POCKET_HPM_GPU_POLICY_PDMA_PREFERRED)
    return true;
  /* HYBRID: use PDMA for large opaque clears when VG-Lite does not already
   * hold pending batched commands (avoids mid-batch vg_lite_finish stalls). */
  if (g_gpu.engine == ENGINE_VGLITE && hpm_vglite_has_pending())
    return false;
  return (uint64_t)cmd->dst.w * cmd->dst.h >= PDMA_FILL_THRESHOLD;
}

static bool prefer_pdma_for_blit(const pocket_hpm_gpu_cmd *cmd) {
  if (!g_gpu.pdma_ok || g_gpu.policy == POCKET_HPM_GPU_POLICY_VGLITE_ONLY)
    return false;
  const hpm_gpu_texture *tex = hpm_gpu_texture_by_id(cmd->texture);
  if (tex == NULL ||
      (tex->format != POCKET_TEX_FORMAT_BGR565 && tex->format != POCKET_TEX_FORMAT_RGB565) ||
      cmd->color != 0xFFFFFFFFu ||
      (cmd->flags &
       (POCKET_HPM_GPU_MIRROR_X | POCKET_HPM_GPU_MIRROR_Y | POCKET_HPM_GPU_SUBTEXEL_UV)) != 0u ||
      cmd->src.w != cmd->dst.w || cmd->src.h != cmd->dst.h)
    return false;
  if (g_gpu.policy == POCKET_HPM_GPU_POLICY_PDMA_PREFERRED)
    return true;
  return g_gpu.engine == ENGINE_PDMA;
}

/* ---- pocket_hpm_gpu_ops callbacks ---------------------------------------- */

static int32_t ops_caps(void *context, pocket_hpm_gpu_caps *out) {
  pocket_hpm_gpu *gpu = context;
  if (gpu != &g_gpu || !gpu->open || out == NULL || out->struct_size < sizeof(*out))
    return POCKET_STATUS_INVALID;
  uint32_t flags = 0u;
  uint32_t min_px = POCKETJS_HPM_PDMA_MIN_PIXELS;
  if (gpu->policy == POCKET_HPM_GPU_POLICY_SW_ONLY) {
    flags = 0u;
  } else if (gpu->vglite_ok) {
    flags |= POCKET_HPM_GPU_FILL_OPAQUE | POCKET_HPM_GPU_FILL_ALPHA | POCKET_HPM_GPU_FILL_QUAD |
             POCKET_HPM_GPU_A8_BLEND | POCKET_HPM_GPU_GRADIENT | POCKET_HPM_GPU_GRADIENT_ALPHA |
             POCKET_HPM_GPU_GRADIENT_CLIP | POCKET_HPM_GPU_BLIT | POCKET_HPM_GPU_BLIT_MIRROR_Y |
             POCKET_HPM_GPU_BLIT_SUBTEXEL | POCKET_HPM_GPU_BLIT_QUAD |
             POCKET_HPM_GPU_BLIT_MODULATE | POCKET_HPM_GPU_PORTABLE_TEXTURES |
             POCKET_HPM_GPU_OWNED_TEXTURES;
    min_px = POCKETJS_HPM_GPU_MIN_PIXELS;
  } else if (gpu->pdma_ok) {
    flags |= POCKET_HPM_GPU_FILL_OPAQUE;
  }
  *out = (pocket_hpm_gpu_caps){
      .struct_size = sizeof(*out),
      .flags = flags,
      .coordinate_limit = HPM_GPU_COORD_MAX,
      .mask_row_align = HPM_GPU_MASK_ALIGN,
      .mask_bytes = MASK_BYTES,
      .tile_pixels = TILE_PIXELS,
      .min_fill = min_px,
      .min_gradient = min_px,
      .min_blend = min_px,
      .min_blit = min_px,
  };
  return POCKET_STATUS_OK;
}

static int32_t ops_begin(void *context, uint64_t target, uint32_t width, uint32_t height) {
  pocket_hpm_gpu *gpu = context;
  if (gpu != &g_gpu || !gpu->open || target == 0u || target > gpu->framebuffer_count ||
      width != gpu->width || height != gpu->height)
    return POCKET_STATUS_INVALID;
  if (wait_all() != HPM_EXEC_OK)
    return POCKET_STATUS_FAILED;
  gpu->target = (hpm_gpu_target){
      .pixels = gpu->framebuffers[target - 1u],
      .width = width,
      .height = height,
  };
  if (gpu->vglite_ok)
    hpm_vglite_bind(&gpu->target);
  return POCKET_STATUS_OK;
}

static int execute_one(const pocket_hpm_gpu_cmd *cmd) {
  int rc = HPM_EXEC_REJECT;
  switch (cmd->op) {
  case POCKET_HPM_GPU_OP_FILL:
    if (prefer_pdma_for_fill(cmd)) {
      if (switch_engine(ENGINE_PDMA) != HPM_EXEC_OK)
        return HPM_EXEC_ERROR;
      rc = hpm_pdma_fill(cmd);
    } else if (g_gpu.vglite_ok) {
      if (switch_engine(ENGINE_VGLITE) != HPM_EXEC_OK)
        return HPM_EXEC_ERROR;
      rc = hpm_vglite_fill(cmd);
    }
    break;
  case POCKET_HPM_GPU_OP_FILL_ALPHA:
    if (g_gpu.vglite_ok) {
      if (switch_engine(ENGINE_VGLITE) != HPM_EXEC_OK)
        return HPM_EXEC_ERROR;
      rc = hpm_vglite_fill(cmd);
    }
    break;
  case POCKET_HPM_GPU_OP_FILL_QUAD:
    if (g_gpu.vglite_ok) {
      if (switch_engine(ENGINE_VGLITE) != HPM_EXEC_OK)
        return HPM_EXEC_ERROR;
      rc = hpm_vglite_fill_quad(cmd);
    }
    break;
  case POCKET_HPM_GPU_OP_BLEND_A8:
    if (g_gpu.vglite_ok) {
      if (switch_engine(ENGINE_VGLITE) != HPM_EXEC_OK)
        return HPM_EXEC_ERROR;
      rc = hpm_vglite_blend_a8(cmd);
    }
    break;
  case POCKET_HPM_GPU_OP_GRADIENT:
    if (g_gpu.vglite_ok) {
      if (switch_engine(ENGINE_VGLITE) != HPM_EXEC_OK)
        return HPM_EXEC_ERROR;
      rc = hpm_vglite_gradient(cmd);
    }
    break;
  case POCKET_HPM_GPU_OP_BLIT:
    if (prefer_pdma_for_blit(cmd)) {
      if (switch_engine(ENGINE_PDMA) != HPM_EXEC_OK)
        return HPM_EXEC_ERROR;
      rc = hpm_pdma_blit_rgb565(cmd);
    } else if (g_gpu.vglite_ok) {
      if (switch_engine(ENGINE_VGLITE) != HPM_EXEC_OK)
        return HPM_EXEC_ERROR;
      rc = hpm_vglite_blit(cmd, false);
    }
    break;
  case POCKET_HPM_GPU_OP_BLIT_QUAD:
    if (g_gpu.vglite_ok) {
      if (switch_engine(ENGINE_VGLITE) != HPM_EXEC_OK)
        return HPM_EXEC_ERROR;
      rc = hpm_vglite_blit(cmd, true);
    }
    break;
  case POCKET_HPM_GPU_OP_TILE_OUT:
    if (switch_engine(ENGINE_PDMA) != HPM_EXEC_OK)
      return HPM_EXEC_ERROR;
    rc = hpm_pdma_tile_out(cmd);
    break;
  case POCKET_HPM_GPU_OP_TILE_IN:
    if (switch_engine(ENGINE_PDMA) != HPM_EXEC_OK)
      return HPM_EXEC_ERROR;
    rc = hpm_pdma_tile_in(cmd);
    break;
  case POCKET_HPM_GPU_OP_FENCE:
    ++g_gpu.profile.fences;
    rc = wait_all();
    break;
  default:
    rc = HPM_EXEC_REJECT;
    break;
  }
  return rc;
}

static int32_t ops_submit(void *context, const pocket_hpm_gpu_cmd *cmds, size_t count) {
  pocket_hpm_gpu *gpu = context;
  if (gpu != &g_gpu || !gpu->open || gpu->target.pixels == NULL || (cmds == NULL && count != 0u))
    return POCKET_STATUS_INVALID;
  for (size_t i = 0; i < count; ++i) {
    const int rc = execute_one(&cmds[i]);
    if (rc == HPM_EXEC_OK)
      continue;
    (void)wait_all();
    if (rc == HPM_EXEC_REJECT) {
      ++gpu->profile.rejected;
      return POCKET_STATUS_UNSUPPORTED;
    }
    return POCKET_STATUS_FAILED;
  }
  return POCKET_STATUS_OK;
}

static int32_t ops_flush(void *context) {
  if (context != &g_gpu || !g_gpu.open)
    return POCKET_STATUS_INVALID;
  if (g_gpu.vglite_ok && hpm_vglite_flush() != HPM_EXEC_OK)
    return POCKET_STATUS_FAILED;
  return POCKET_STATUS_OK;
}

static int32_t ops_fence(void *context) {
  if (context != &g_gpu || !g_gpu.open)
    return POCKET_STATUS_INVALID;
  ++g_gpu.profile.fences;
  return wait_all() == HPM_EXEC_OK ? POCKET_STATUS_OK : POCKET_STATUS_FAILED;
}

static int32_t ops_end(void *context) {
  if (context != &g_gpu || !g_gpu.open)
    return POCKET_STATUS_INVALID;
  const int rc = wait_all();
  g_gpu.target.pixels = NULL;
  return rc == HPM_EXEC_OK ? POCKET_STATUS_OK : POCKET_STATUS_FAILED;
}

static uint8_t *ops_mask(void *context, uint32_t plane, size_t *length) {
  return context == &g_gpu ? hpm_gpu_mask_plane(plane, length) : NULL;
}

static uint16_t *ops_tile(void *context, uint32_t tile, size_t *length) {
  return context == &g_gpu ? hpm_gpu_tile_plane(tile, length) : NULL;
}

static int32_t ops_register_texture(void *context, const pocket_hpm_gpu_texture *tex,
                                    uint32_t *id_out) {
  pocket_hpm_gpu *gpu = context;
  if (gpu != &g_gpu || !gpu->open || !gpu->vglite_ok || tex == NULL ||
      tex->struct_size < sizeof(*tex) || id_out == NULL || tex->pixels == NULL ||
      tex->width == 0u || tex->height == 0u || tex->width > HPM_GPU_COORD_MAX ||
      tex->height > HPM_GPU_COORD_MAX)
    return POCKET_STATUS_INVALID;

  uint32_t bpp = 0u;
  bool needs_palette = false;
  bool has_alpha = false;
  switch (tex->format) {
  case POCKET_TEX_FORMAT_BGR565:
  case POCKET_TEX_FORMAT_RGB565:
    bpp = 2u;
    break;
  case POCKET_TEX_FORMAT_ABGR4444:
    bpp = 2u;
    has_alpha = true;
    break;
  case POCKET_TEX_FORMAT_RGBA8:
    bpp = 4u;
    has_alpha = true;
    break;
  case POCKET_TEX_FORMAT_INDEXED8:
    bpp = 1u;
    needs_palette = true;
    has_alpha = true;
    break;
  default:
    return POCKET_STATUS_UNSUPPORTED;
  }

  if (needs_palette && tex->palette == NULL)
    return POCKET_STATUS_INVALID;
  const uint64_t src_row_bytes = (uint64_t)tex->width * bpp;
  const uint64_t src_total = src_row_bytes * tex->height;
  if (src_total > tex->pixel_bytes)
    return POCKET_STATUS_INVALID;

  uint32_t slot_idx = POCKETJS_HPM_GPU_MAX_TEXTURES;
  for (uint32_t i = 0; i < POCKETJS_HPM_GPU_MAX_TEXTURES; ++i) {
    if (!gpu->textures[i].used) {
      slot_idx = i;
      break;
    }
  }
  if (slot_idx == POCKETJS_HPM_GPU_MAX_TEXTURES)
    return POCKET_STATUS_UNSUPPORTED;

  /* GC555 gcFEATURE_VG_16PIXELS_ALIGNED: stride must be a multiple of 16 * bpp. */
  const uint32_t stride_bytes = align_up_u32(tex->width, 16u) * bpp;
  const uint64_t alloc_bytes = (uint64_t)stride_bytes * tex->height;
  if (alloc_bytes > TEX_POOL_BYTES)
    return POCKET_STATUS_UNSUPPORTED;

  uint32_t pool_offset = 0u;
  uint32_t pool_size = 0u;
  if (!pool_alloc((uint32_t)alloc_bytes, &pool_offset, &pool_size))
    return POCKET_STATUS_UNSUPPORTED;

  uint8_t *dst = g_tex_pool + pool_offset;
  for (uint32_t y = 0; y < tex->height; ++y) {
    const uint8_t *src_row = tex->pixels + (size_t)y * (size_t)src_row_bytes;
    uint8_t *dst_row = dst + (size_t)y * stride_bytes;
    if (tex->format == POCKET_TEX_FORMAT_BGR565) {
      /* Swap R and B from PocketJS BGR565 (R=4:0, G=10:5, B=15:11) into
       * standard RGB565 (R=15:11, G=10:5, B=4:0) for both VG-Lite & PDMA. */
      uint16_t *out16 = (uint16_t *)dst_row;
      for (uint32_t x = 0; x < tex->width; ++x) {
        const uint16_t w = (uint16_t)src_row[x * 2u] | ((uint16_t)src_row[x * 2u + 1u] << 8);
        const uint16_t r5 = w & 0x001Fu;
        const uint16_t g6 = w & 0x07E0u;
        const uint16_t b5 = (w >> 11) & 0x001Fu;
        out16[x] = (uint16_t)((r5 << 11) | g6 | b5);
      }
    } else {
      memcpy(dst_row, src_row, (size_t)src_row_bytes);
    }
    if (stride_bytes > (uint32_t)src_row_bytes)
      memset(dst_row + (size_t)src_row_bytes, 0, stride_bytes - (size_t)src_row_bytes);
  }

  uint32_t *clut = NULL;
  if (needs_palette) {
    clut = g_cluts[slot_idx];
    for (uint32_t i = 0; i < 256u; ++i) {
      const uint8_t *e = tex->palette + i * 4u;
      /* VG-Lite CLUT expects ARGB8888 words (A<<24 | R<<16 | G<<8 | B). */
      clut[i] = ((uint32_t)e[3] << 24) | ((uint32_t)e[0] << 16) | ((uint32_t)e[1] << 8) | e[2];
    }
  }
  __asm volatile("fence w, o");

  gpu->textures[slot_idx] = (hpm_gpu_texture){
      .used = true,
      .format = tex->format,
      .width = tex->width,
      .height = tex->height,
      .pixels = dst,
      .stride_bytes = stride_bytes,
      .pixel_alloc_bytes = (uint32_t)alloc_bytes,
      .pool_offset = pool_offset,
      .pool_size = pool_size,
      .clut = clut,
      .has_alpha = has_alpha,
  };
  ++gpu->profile.textures;
  *id_out = slot_idx + 1u;
  return POCKET_STATUS_OK;
}

static void ops_release_texture(void *context, uint32_t id) {
  pocket_hpm_gpu *gpu = context;
  if (gpu != &g_gpu || id == 0u || id > POCKETJS_HPM_GPU_MAX_TEXTURES ||
      !gpu->textures[id - 1u].used)
    return;
  (void)wait_all();
  hpm_gpu_texture *slot = &gpu->textures[id - 1u];
  if (slot->clut != NULL)
    hpm_vglite_forget_clut(slot->clut);
  pool_free(slot->pool_size);
  memset(slot, 0, sizeof(*slot));
  if (gpu->profile.textures > 0u)
    --gpu->profile.textures;
}

/* ---- Public lifecycle ---------------------------------------------------- */

int32_t pocket_hpm_gpu_create(const pocket_hpm_gpu_config *config, pocket_hpm_gpu **out) {
  if (config == NULL || out == NULL || config->struct_size < sizeof(*config) ||
      config->framebuffers == NULL || config->framebuffer_count == 0u ||
      config->framebuffer_count > MAX_FRAMEBUFFERS || config->width == 0u ||
      config->height == 0u || config->width > HPM_GPU_COORD_MAX ||
      config->height > HPM_GPU_COORD_MAX || (config->width & 15u) != 0u)
    return POCKET_STATUS_INVALID;
  *out = NULL;
  for (uint32_t i = 0; i < config->framebuffer_count; ++i) {
    if (config->framebuffers[i] == NULL || ((uintptr_t)config->framebuffers[i] & 63u) != 0u)
      return POCKET_STATUS_INVALID;
  }
  if (g_gpu.open)
    return POCKET_STATUS_UNSUPPORTED;

  memset(&g_gpu, 0, sizeof(g_gpu));
  g_gpu.pdma_ok = hpm_pdma_open();
  g_gpu.vglite_ok = hpm_vglite_open(&g_gpu.profile.chip_id, &g_gpu.profile.chip_rev);
  if (!g_gpu.vglite_ok && !g_gpu.pdma_ok) {
    hpm_pdma_close();
    return POCKET_STATUS_FAILED;
  }

  memcpy(g_gpu.framebuffers, config->framebuffers,
         config->framebuffer_count * sizeof(config->framebuffers[0]));
  g_gpu.framebuffer_count = config->framebuffer_count;
  g_gpu.width = config->width;
  g_gpu.height = config->height;
  g_gpu.policy = config->policy;
  g_gpu.engine = ENGINE_NONE;
  g_gpu.profile.struct_size = sizeof(g_gpu.profile);
  g_gpu.profile.texture_pool_total = (uint32_t)TEX_POOL_BYTES;
  g_gpu.ops = (pocket_hpm_gpu_ops){
      .struct_size = sizeof(g_gpu.ops),
      .context = &g_gpu,
      .caps = ops_caps,
      .begin = ops_begin,
      .submit = ops_submit,
      .fence = ops_fence,
      .end = ops_end,
      .mask = ops_mask,
      .tile = ops_tile,
      .register_texture = ops_register_texture,
      .release_texture = ops_release_texture,
      .flush = ops_flush,
  };
  g_gpu.open = true;
  *out = &g_gpu;
  return POCKET_STATUS_OK;
}

const pocket_hpm_gpu_ops *pocket_hpm_gpu_ops_get(pocket_hpm_gpu *gpu) {
  return gpu == &g_gpu && gpu->open ? &gpu->ops : NULL;
}

void pocket_hpm_gpu_set_policy(pocket_hpm_gpu *gpu, pocket_hpm_gpu_policy policy) {
  if (gpu == &g_gpu && gpu->open)
    gpu->policy = policy;
}

pocket_hpm_gpu_policy pocket_hpm_gpu_get_policy(const pocket_hpm_gpu *gpu) {
  return gpu == &g_gpu && gpu->open ? gpu->policy : POCKET_HPM_GPU_POLICY_HYBRID;
}

void pocket_hpm_gpu_profile_get(pocket_hpm_gpu *gpu, pocket_hpm_gpu_profile *out, bool reset) {
  if (gpu != &g_gpu || !gpu->open)
    return;
  if (out != NULL && out->struct_size >= sizeof(*out))
    *out = gpu->profile;
  if (reset) {
    const uint32_t textures = gpu->profile.textures;
    const uint32_t pool_used = gpu->profile.texture_pool_used;
    const uint32_t pool_total = gpu->profile.texture_pool_total;
    const uint32_t chip_id = gpu->profile.chip_id;
    const uint32_t chip_rev = gpu->profile.chip_rev;
    memset(&gpu->profile, 0, sizeof(gpu->profile));
    gpu->profile.struct_size = sizeof(gpu->profile);
    gpu->profile.textures = textures;
    gpu->profile.texture_pool_used = pool_used;
    gpu->profile.texture_pool_total = pool_total;
    gpu->profile.chip_id = chip_id;
    gpu->profile.chip_rev = chip_rev;
  }
}

void pocket_hpm_gpu_destroy(pocket_hpm_gpu *gpu) {
  if (gpu != &g_gpu || !gpu->open)
    return;
  (void)wait_all();
  if (gpu->vglite_ok)
    hpm_vglite_close();
  if (gpu->pdma_ok)
    hpm_pdma_close();
  memset(&g_gpu, 0, sizeof(g_gpu));
}
