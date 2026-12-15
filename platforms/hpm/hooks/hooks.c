/* PocketJS host hooks for HPM6880:
 * - Bounded O(1) two-level segregated fit (TLSF) allocator in cached SDRAM,
 *   shared by the Rust runtime archive and QuickJS-NG guest.
 * - 64-bit monotonic microsecond clock backed by the 24 MHz HPM_MCHTMR.
 * - `_gettimeofday` syscall implementation for QuickJS-NG Date/performance timers. */
#include <limits.h>
#include <stddef.h>
#include <stdio.h>
#include <string.h>
#include <sys/time.h>

#include "FreeRTOS.h"
#include "task.h"

#include "board.h"
#include "hpm_clock_drv.h"
#include "hpm_mchtmr_drv.h"
#include "pocket/hpm.h"

#ifndef POCKETJS_HPM_HEAP_KB
#define POCKETJS_HPM_HEAP_KB 16384u
#endif

#define HEAP_BYTES ((size_t)POCKETJS_HPM_HEAP_KB * 1024u)

__attribute__((aligned(64))) static uint8_t g_pool[HEAP_BYTES];

typedef struct block {
  struct block *previous;
  uint32_t size;
  struct block *next_free, *previous_free;
} block;

#define BLOCK_FREE 1u
#define HEADER ((uint32_t)offsetof(block, next_free))
#define MIN_PAYLOAD ((uint32_t)(sizeof(block) - HEADER))
#define SMALL 256u
#define CLASSES 32u
#define LEVELS 20u /* payloads up to 128 MiB */

static block *g_free[LEVELS][CLASSES];
static uint32_t g_levels;
static uint32_t g_classes[LEVELS];
static size_t g_used;
static size_t g_max_used;
static bool g_ready;
static uint32_t g_mchtmr_mhz;

static inline bool scheduler_running(void) {
  return xTaskGetSchedulerState() != taskSCHEDULER_NOT_STARTED;
}

static inline void lock_heap(void) {
  if (scheduler_running())
    taskENTER_CRITICAL();
}

static inline void unlock_heap(void) {
  if (scheduler_running())
    taskEXIT_CRITICAL();
}

static uint32_t payload(const block *b) { return b->size & ~BLOCK_FREE; }
static block *next_block(block *b) { return (block *)((uint8_t *)b + HEADER + payload(b)); }

static void class_of(uint32_t size, uint32_t *level, uint32_t *cls) {
  if (size < SMALL) {
    *level = 0;
    *cls = size / 8u;
  } else {
    const uint32_t log2 = 31u - (uint32_t)__builtin_clz(size);
    *level = log2 - 7u;
    *cls = (size >> (log2 - 5u)) & (CLASSES - 1u);
  }
}

static void insert(block *b) {
  uint32_t level, cls;
  class_of(payload(b), &level, &cls);
  b->size |= BLOCK_FREE;
  b->previous_free = NULL;
  b->next_free = g_free[level][cls];
  if (b->next_free != NULL)
    b->next_free->previous_free = b;
  g_free[level][cls] = b;
  g_levels |= 1u << level;
  g_classes[level] |= 1u << cls;
}

static void unlink_block(block *b) {
  uint32_t level, cls;
  class_of(payload(b), &level, &cls);
  b->size &= ~BLOCK_FREE;
  if (b->next_free != NULL)
    b->next_free->previous_free = b->previous_free;
  if (b->previous_free != NULL) {
    b->previous_free->next_free = b->next_free;
  } else if ((g_free[level][cls] = b->next_free) == NULL &&
             (g_classes[level] &= ~(1u << cls)) == 0u) {
    g_levels &= ~(1u << level);
  }
}

static block *find_block(uint32_t size) {
  uint32_t level, cls;
  if (size >= SMALL)
    size += (1u << (31u - (uint32_t)__builtin_clz(size) - 5u)) - 1u;
  class_of(size, &level, &cls);
  if (level >= LEVELS)
    return NULL;
  uint32_t classes = g_classes[level] & (UINT32_MAX << cls);
  if (classes == 0u) {
    const uint32_t levels = g_levels & ~((2u << level) - 1u);
    if (levels == 0u)
      return NULL;
    level = (uint32_t)__builtin_ctz(levels);
    classes = g_classes[level];
  }
  return g_free[level][__builtin_ctz(classes)];
}

static block *split_block(block *b, uint32_t size) {
  block *rest = (block *)((uint8_t *)b + HEADER + size);
  rest->previous = b;
  rest->size = payload(b) - size - HEADER;
  b->size = size;
  next_block(rest)->previous = rest;
  return rest;
}

uint64_t pocket_hpm_now_us(void) {
  uint32_t mhz = g_mchtmr_mhz;
  if (mhz == 0u) {
    uint32_t hz = clock_get_frequency(clock_mchtmr0);
    mhz = hz >= 1000000u ? (hz / 1000000u) : 24u;
    g_mchtmr_mhz = mhz;
  }
  return mchtmr_get_count(HPM_MCHTMR) / mhz;
}

int _gettimeofday(struct timeval *tv, void *tz) {
  (void)tz;
  if (tv != NULL) {
    uint64_t us = pocket_hpm_now_us();
    tv->tv_sec = (time_t)(us / 1000000ULL);
    tv->tv_usec = (suseconds_t)(us % 1000000ULL);
  }
  return 0;
}

int32_t pocket_hpm_heap_init(void) {
  if (g_ready)
    return POCKET_STATUS_OK;
  memset(g_free, 0, sizeof(g_free));
  memset(g_classes, 0, sizeof(g_classes));
  g_levels = 0;
  g_used = 0;
  g_max_used = 0;

  block *first = (block *)g_pool;
  first->previous = NULL;
  first->size = (uint32_t)(sizeof(g_pool) - HEADER - sizeof(block));
  block *end = next_block(first);
  end->previous = first;
  end->size = 0u;
  insert(first);
  (void)pocket_hpm_now_us();
  g_ready = true;
  return POCKET_STATUS_OK;
}

void pocket_hpm_heap_stats_get(pocket_hpm_heap_stats *out) {
  if (out == NULL)
    return;
  lock_heap();
  *out = (pocket_hpm_heap_stats){
      .total = sizeof(g_pool),
      .used = g_used,
      .max_used = g_max_used,
  };
  unlock_heap();
}

void *pocket_host_alloc(size_t size, size_t align) {
  if (!g_ready || align == 0u || (align & (align - 1u)) != 0u || size > sizeof(g_pool) ||
      align > sizeof(g_pool))
    return NULL;
  const uint32_t wanted = size < MIN_PAYLOAD ? MIN_PAYLOAD : ((uint32_t)size + 7u) & ~7u;
  const uint32_t slack = align <= 8u ? 0u : (uint32_t)align + HEADER + MIN_PAYLOAD;
  lock_heap();
  block *b = find_block(wanted + slack);
  if (b != NULL) {
    unlink_block(b);
    const uintptr_t start = (uintptr_t)b + HEADER;
    if (slack != 0u && (start & (align - 1u)) != 0u) {
      const uintptr_t moved =
          (start + HEADER + MIN_PAYLOAD + align - 1u) & ~(uintptr_t)(align - 1u);
      block *lead = b;
      b = split_block(lead, (uint32_t)(moved - start) - HEADER);
      insert(lead);
    }
    if (payload(b) >= wanted + HEADER + MIN_PAYLOAD)
      insert(split_block(b, wanted));
    g_used += HEADER + payload(b);
    if (g_used > g_max_used)
      g_max_used = g_used;
  }
  unlock_heap();
  return b == NULL ? NULL : (uint8_t *)b + HEADER;
}

void pocket_host_free(void *pointer, size_t size, size_t align) {
  (void)size;
  (void)align;
  if (pointer == NULL)
    return;
  block *b = (block *)((uint8_t *)pointer - HEADER);
  lock_heap();
  if ((b->size & BLOCK_FREE) != 0u) {
    unlock_heap();
    printf("[PocketJS] double free at %p\r\n", pointer);
    for (;;) {
    }
  }
  g_used -= HEADER + payload(b);
  block *next = next_block(b);
  if ((next->size & BLOCK_FREE) != 0u) {
    unlink_block(next);
    b->size += HEADER + payload(next);
    next_block(b)->previous = b;
  }
  if (b->previous != NULL && (b->previous->size & BLOCK_FREE) != 0u) {
    block *previous = b->previous;
    unlink_block(previous);
    previous->size += HEADER + payload(b);
    next_block(previous)->previous = previous;
    b = previous;
  }
  insert(b);
  unlock_heap();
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
  printf("[PocketJS] runtime[%d] %.*s\r\n", (int)level,
         length > INT_MAX ? INT_MAX : (int)length, message != NULL ? message : "");
}

void pocket_host_panic(const char *message, size_t length) {
  printf("[PocketJS] PANIC: %.*s\r\n", length > INT_MAX ? INT_MAX : (int)length,
         message != NULL ? message : "");
  for (;;) {
  }
}

void pocket_host_boot_stage(int32_t stage) { (void)stage; }
