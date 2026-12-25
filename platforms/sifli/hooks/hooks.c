/* The pocket_host_* hooks of the Rust archive: one bounded heap in cached
 * PSRAM, shared with the QuickJS guest. The guest allocates thousands of small
 * objects per frame, so the heap is a two-level segregated fit: allocation and
 * release take constant time at any level of fragmentation. rt_memheap walks
 * its free list for both. */
#include <limits.h>
#include <rtthread.h>
#include <stddef.h>
#include <string.h>

#include "mem_section.h"
#include "pocket/sifli.h"

#define HEAP_BYTES ((size_t)POCKETJS_HEAP_KB * 1024u)

L2_CACHE_NON_RET_BSS_SECT_BEGIN(pocketjs_heap)
// clang-format off
ALIGN(64) static uint8_t g_pool[HEAP_BYTES] L2_CACHE_NON_RET_BSS_SECT(pocketjs_heap);
// clang-format on
L2_CACHE_NON_RET_BSS_SECT_END

/* `size` counts the payload after the header, a multiple of 8, with
 * BLOCK_FREE in bit 0. The links overlay the payload of a free block. */
typedef struct block {
  struct block *previous; /* physical neighbour, NULL at the pool start */
  uint32_t size;
  struct block *next_free, *previous_free;
} block;

#define BLOCK_FREE 1u
#define HEADER ((uint32_t)offsetof(block, next_free))
#define MIN_PAYLOAD ((uint32_t)(sizeof(block) - HEADER))
#define SMALL 256u  /* below this one class per 8 bytes */
#define CLASSES 32u /* per power of two */
#define LEVELS 18u  /* payloads below 32 MiB */

static block *g_free[LEVELS][CLASSES];
static uint32_t g_levels, g_classes[LEVELS];
static size_t g_used, g_max_used;
static bool g_ready;

static uint32_t payload(const block *b) { return b->size & ~BLOCK_FREE; }
static block *next_block(block *b) { return (block *)((uint8_t *)b + HEADER + payload(b)); }

static void class_of(uint32_t size, uint32_t *level, uint32_t *class) {
  if (size < SMALL) {
    *level = 0;
    *class = size / 8u;
  } else {
    const uint32_t log2 = 31u - (uint32_t)__builtin_clz(size);
    *level = log2 - 7u;
    *class = (size >> (log2 - 5u)) & (CLASSES - 1u);
  }
}

static void insert(block *b) {
  uint32_t level, class;
  class_of(payload(b), &level, &class);
  b->size |= BLOCK_FREE;
  b->previous_free = NULL;
  b->next_free = g_free[level][class];
  if (b->next_free != NULL)
    b->next_free->previous_free = b;
  g_free[level][class] = b;
  g_levels |= 1u << level;
  g_classes[level] |= 1u << class;
}

static void unlink(block *b) {
  uint32_t level, class;
  class_of(payload(b), &level, &class);
  b->size &= ~BLOCK_FREE;
  if (b->next_free != NULL)
    b->next_free->previous_free = b->previous_free;
  if (b->previous_free != NULL) {
    b->previous_free->next_free = b->next_free;
  } else if ((g_free[level][class] = b->next_free) == NULL &&
             (g_classes[level] &= ~(1u << class)) == 0u) {
    g_levels &= ~(1u << level);
  }
}

/* The first class whose every block holds `size`. */
static block *find(uint32_t size) {
  uint32_t level, class;
  if (size >= SMALL)
    size += (1u << (31u - (uint32_t)__builtin_clz(size) - 5u)) - 1u;
  class_of(size, &level, &class);
  if (level >= LEVELS)
    return NULL;
  uint32_t classes = g_classes[level] & (UINT32_MAX << class);
  if (classes == 0u) {
    const uint32_t levels = g_levels & ~((2u << level) - 1u);
    if (levels == 0u)
      return NULL;
    level = (uint32_t)__builtin_ctz(levels);
    classes = g_classes[level];
  }
  return g_free[level][__builtin_ctz(classes)];
}

/* Cut an unlinked block after `size` payload bytes; the rest becomes a block
 * of its own, which the caller owns. */
static block *split(block *b, uint32_t size) {
  block *rest = (block *)((uint8_t *)b + HEADER + size);
  rest->previous = b;
  rest->size = payload(b) - size - HEADER;
  b->size = size;
  next_block(rest)->previous = rest;
  return rest;
}

int32_t pocket_sifli_heap_init(void) {
  if (g_ready)
    return POCKET_STATUS_OK;
#ifdef PSRAM_DATA_START_ADDR
  const uintptr_t start = (uintptr_t)g_pool;
  if (start < PSRAM_DATA_START_ADDR ||
      start + sizeof(g_pool) > PSRAM_DATA_START_ADDR + PSRAM_DATA_SIZE) {
    rt_kprintf("[PocketJS] heap is not linked into the PSRAM data partition\n");
    return POCKET_STATUS_FAILED;
  }
#endif
  /* An allocated block without payload ends the pool. */
  block *first = (block *)g_pool;
  first->previous = NULL;
  first->size = (uint32_t)(sizeof(g_pool) - HEADER - sizeof(block));
  block *end = next_block(first);
  end->previous = first;
  end->size = 0u;
  insert(first);
  g_ready = true;
  return POCKET_STATUS_OK;
}

void pocket_sifli_heap_stats_get(pocket_sifli_heap_stats *out) {
  if (out != NULL)
    *out = (pocket_sifli_heap_stats){
        .total = sizeof(g_pool), .used = g_used, .max_used = g_max_used};
}

void *pocket_host_alloc(size_t size, size_t align) {
  if (!g_ready || align == 0U || (align & (align - 1U)) != 0U || size > sizeof(g_pool) ||
      align > sizeof(g_pool))
    return NULL;
  const uint32_t wanted = size < MIN_PAYLOAD ? MIN_PAYLOAD : ((uint32_t)size + 7u) & ~7u;
  /* Room to move the payload to its alignment and leave a block before it. */
  const uint32_t slack = align <= 8u ? 0u : (uint32_t)align + HEADER + MIN_PAYLOAD;
  rt_enter_critical();
  block *b = find(wanted + slack);
  if (b != NULL) {
    unlink(b);
    const uintptr_t start = (uintptr_t)b + HEADER;
    if (slack != 0u && (start & (align - 1u)) != 0u) {
      const uintptr_t moved =
          (start + HEADER + MIN_PAYLOAD + align - 1u) & ~(uintptr_t)(align - 1u);
      block *lead = b;
      b = split(lead, (uint32_t)(moved - start) - HEADER);
      insert(lead);
    }
    if (payload(b) >= wanted + HEADER + MIN_PAYLOAD)
      insert(split(b, wanted));
    g_used += HEADER + payload(b);
    if (g_used > g_max_used)
      g_max_used = g_used;
  }
  rt_exit_critical();
  return b == NULL ? NULL : (uint8_t *)b + HEADER;
}

void pocket_host_free(void *pointer, size_t size, size_t align) {
  (void)size;
  (void)align;
  if (pointer == NULL)
    return;
  block *b = (block *)((uint8_t *)pointer - HEADER);
  rt_enter_critical();
  RT_ASSERT((b->size & BLOCK_FREE) == 0u);
  g_used -= HEADER + payload(b);
  block *next = next_block(b);
  if ((next->size & BLOCK_FREE) != 0u) {
    unlink(next);
    b->size += HEADER + payload(next);
    next_block(b)->previous = b;
  }
  if (b->previous != NULL && (b->previous->size & BLOCK_FREE) != 0u) {
    block *previous = b->previous;
    unlink(previous);
    previous->size += HEADER + payload(b);
    next_block(previous)->previous = previous;
    b = previous;
  }
  insert(b);
  rt_exit_critical();
}

void *pocket_host_realloc(void *pointer, size_t old_size, size_t align, size_t new_size) {
  void *next = pocket_host_alloc(new_size, align);
  if (next == NULL)
    return NULL;
  if (pointer != NULL) {
    memcpy(next, pointer, old_size < new_size ? old_size : new_size);
    pocket_host_free(pointer, old_size, align);
  }
  return next;
}

void pocket_host_log(int32_t level, const char *message, size_t length) {
  rt_kprintf("[PocketJS] runtime[%d] %.*s\n", (int)level,
             length > INT_MAX ? INT_MAX : (int)length, message != NULL ? message : "");
}

void pocket_host_panic(const char *message, size_t length) {
  rt_kprintf("[PocketJS] panic: %.*s\n", length > INT_MAX ? INT_MAX : (int)length,
             message != NULL ? message : "");
  RT_ASSERT(0);
  for (;;) {
  }
}

void pocket_host_boot_stage(int32_t stage) { (void)stage; }
