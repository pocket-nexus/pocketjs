/* The ring between the renderer's thread and the EPIC engine with its EZIP decoder.
 *
 * `pushed` counts the jobs submitted and only the renderer's thread writes it.
 * `done` counts the completed ones. While `running` is set, the interrupt handler
 * advances `done` and programs the registers; while it is clear, the engine
 * raises no interrupt and the renderer's thread programs them. The component owns
 * EPIC_IRQHandler and EZIP_IRQHandler; the SDK's drv_epic stays out of the build
 * (BSP_USING_EPIC unset). */
#include "../ll/ll_ezip.h"
#include "ring.h"

#include <rtdevice.h>
#include <rthw.h>

#include "mem_section.h"

#define JOBS 32u /* a power of two, so that the counts may wrap */
/* A thread that finds the ring full sleeps until this many jobs are free. */
#define ROOM (JOBS / 4u)
/* Cycles a thread polls before it sleeps. A sleep returns 3,000 to 4,000 cycles after
 * the interrupt and leaves the caches cold. */
#define POLL_CYCLES 10000u
/* Time allowed for one job: this and a millisecond per PIXELS_PER_MS. The slowest
 * drawing, a turned image in flash, takes 283 cycles a pixel and draws 850 pixels a
 * millisecond at 240 MHz. */
#define PATIENCE_MS 100u
#define PIXELS_PER_MS 128u

_Static_assert(JOBS * sizeof(epic_job) <= 8u * 1024u, "the ring takes at most 8 KB");

/* The units a job runs on. Both have to end. */
#define DRAWING (1u << 0)
#define DECODING (1u << 1)

/* A thread that waits for the first `count` jobs. The renderer's thread and the
 * one that runs callbacks have one each. */
typedef struct {
  struct rt_semaphore passed;
  volatile uint32_t count;
  volatile bool waiting;
} waiter;

L1_NON_RET_BSS_SECT(pocketjs_epic_jobs, ALIGN(4) static epic_job g_jobs[JOBS]);
static struct {
  volatile bool running;
  volatile uint32_t pushed, done;
  volatile uint32_t failures;
  uint32_t units;          /* of the running job, not ended yet */
  bool decoder;            /* its clock runs */
  bool damaged;            /* the decoder reported an error in the running job */
  uint32_t parts;          /* EPIC_JOB_* the registers hold */
  const uint32_t *palette; /* the colors the engine holds */
  waiter renderer, callbacks;
} g_ring;

/* The clock runs while jobs are left. Registers and the palette keep their
 * values without it and lose writes. A sleeping chip would stop the engine. */
static void clock_enable(void) {
#ifdef RT_USING_PM
  rt_pm_request(PM_SLEEP_MODE_IDLE);
  rt_pm_hw_device_start();
#endif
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
#ifdef RT_USING_PM
  rt_pm_hw_device_stop();
  rt_pm_release(PM_SLEEP_MODE_IDLE);
#endif
}

#if EPIC_HAS_EZIP
/* The decoder's clock runs from one job with a stream to the next without. A write
 * that is under way when a clock stops is lost, and a flag that stays set raises the
 * interrupt for ever. Reading a register back waits for the writes before it. */
EPIC_HANDLER_CODE(static void decoder_clock(bool on)) {
  g_ring.decoder = on;
  if (!on)
    (void)ll_ezip_get_flags(hwp_ezip1);
#ifdef HPSYS_RCC_ESR1_EZIP1
  if (on)
    hwp_hpsys_rcc->ESR1 = HPSYS_RCC_ESR1_EZIP1;
  else
    hwp_hpsys_rcc->ECR1 = HPSYS_RCC_ECR1_EZIP1;
#else
  if (on)
    HAL_RCC_EnableModule(RCC_MOD_EZIP);
  else
    HAL_RCC_DisableModule(RCC_MOD_EZIP);
#endif
}

EPIC_HANDLER_CODE(static void decode(const epic_job *job)) {
  const bool memory = (job->parts & EPIC_JOB_DECODE) != 0;
  const ll_ezip_config_t config = {
      .source = job->stream.address,
      .output = memory ? LL_EZIP_OUTPUT_MEMORY : LL_EZIP_OUTPUT_EPIC,
      .destination = memory ? job->address : 0,
      .x = job->stream.x,
      .y = job->stream.y,
      .width = job->stream.width,
      .height = job->stream.height,
  };
  ll_ezip_config(hwp_ezip1, &config);
  ll_ezip_clear_flags(hwp_ezip1);
  ll_ezip_set_it(hwp_ezip1, LL_EZIP_FLAG_END | LL_EZIP_FLAG_ERRORS);
  ll_ezip_start(hwp_ezip1);
}
#endif

static uint32_t row_bytes(const ll_epic_layer_config_t *layer) {
  switch (layer->format) {
  case LL_EPIC_FORMAT_ARGB8888:
    return layer->width * 4u;
  case LL_EPIC_FORMAT_RGB888:
  case LL_EPIC_FORMAT_ARGB8565:
    return layer->width * 3u;
  case LL_EPIC_FORMAT_RGB565:
    return layer->width * 2u;
  default:
    return layer->width;
  }
}

/* Write what a job may change and disable what only the one before it used. */
EPIC_HANDLER_CODE(static void start(const epic_job *job)) {
  EPIC_TypeDef *epic = hwp_epic;
  const uint32_t parts = job->parts, stale = g_ring.parts & ~parts;

#if EPIC_HAS_EZIP
  const bool decoding = (parts & (EPIC_JOB_STREAM | EPIC_JOB_DECODE)) != 0;
  if (decoding != g_ring.decoder)
    decoder_clock(decoding);
  if (parts & EPIC_JOB_DECODE) { /* EPIC's registers keep what they hold */
    g_ring.units = DECODING;
    __COMPILER_BARRIER();
    decode(job);
    return;
  }
  if (stale & EPIC_JOB_STREAM)
    ll_epic_disconnect_ezip(epic);
#endif
  g_ring.parts = parts;
  g_ring.units = DRAWING;
  if (stale & EPIC_JOB_BELOW)
    ll_epic_disable_layer(epic, 0);
#if EPIC_HAS_LAYER1
  if (stale & EPIC_JOB_ABOVE)
    ll_epic_disable_layer(epic, 1);
#endif
  if (stale & EPIC_JOB_VIDEO)
    ll_epic_disable_video_layer(epic);
#if EPIC_HAS_MATRIX
  if (stale & EPIC_JOB_MATRIX)
    ll_epic_disable_matrix_layer(epic);
#endif
#if EPIC_HAS_DITHER
  if (stale & EPIC_JOB_DITHER)
    ll_epic_disable_dither(epic);
  if (parts & EPIC_JOB_DITHER)
    ll_epic_enable_dither(epic, 3, 2, 3);
#endif
  ll_epic_set_canvas(epic, 0, 0, job->width, job->height);
  ll_epic_set_canvas_color(epic, job->color);
  if (parts & EPIC_JOB_BYPASS)
    ll_epic_bypass_blending(epic);
  ll_epic_set_output(epic, job->format, job->address, job->gap);
  if (job->palette != NULL && job->palette != g_ring.palette) {
    ll_epic_set_palette(epic, job->palette);
    g_ring.palette = job->palette;
  }
  if (parts & EPIC_JOB_BELOW)
    ll_epic_config_layer(epic, 0, &job->below, EPIC_PREFETCH(row_bytes(&job->below)));
#if EPIC_HAS_LAYER1
  if (parts & EPIC_JOB_ABOVE)
    ll_epic_config_layer(epic, 1, &job->above, EPIC_PREFETCH(row_bytes(&job->above)));
#endif
  if (parts & EPIC_JOB_VIDEO)
    ll_epic_config_video_layer(epic, &job->above, &job->sampling,
                               EPIC_VIDEO_PREFETCH(job->above.stride));
  if (parts & EPIC_JOB_ROTATION)
    ll_epic_set_video_rotation(epic, &job->rotation);
#if EPIC_HAS_MATRIX
  if (parts & EPIC_JOB_MATRIX)
    ll_epic_config_matrix_layer(epic, &job->above, job->matrix.max_col, job->matrix.max_line,
                                job->matrix.values);
#endif
#if EPIC_HAS_EZIP
  if (parts & EPIC_JOB_STREAM) {
    ll_epic_connect_ezip(epic, parts & EPIC_JOB_VIDEO   ? LL_EPIC_EZIP_VIDEO
                               : parts & EPIC_JOB_ABOVE ? LL_EPIC_EZIP_LAYER1
                                                        : LL_EPIC_EZIP_LAYER0);
    g_ring.units = DRAWING | DECODING;
    __COMPILER_BARRIER();
    decode(job); /* waits for the drawing to take its pixels */
  }
#endif
  __COMPILER_BARRIER(); /* the interrupt may come at once */
  ll_epic_start(epic);
}

/* Whether the first `count` jobs have completed. An empty ring has completed
 * every job there is, whatever the count. */
static bool passed(uint32_t count) {
  const uint32_t done = g_ring.done;
  return (int32_t)(done - count) >= 0 || done == g_ring.pushed;
}

/* Release the thread behind `w` when its jobs are done; in the handler or with
 * interrupts masked. */
static void wake(waiter *w) {
  if (w->waiting && passed(w->count)) {
    w->waiting = false;
    rt_sem_release(&w->passed);
  }
}

/* A unit of the running job has ended; in the handler. The last one completes the
 * job. EPIC's interrupt and the decoder's have one priority, so neither runs inside
 * the other. */
static inline __attribute__((always_inline)) void ended(uint32_t unit) {
  if (!g_ring.running || (g_ring.units & unit) == 0)
    return;
  g_ring.units &= ~unit;
  if (g_ring.units != 0)
    return;
#if EPIC_HAS_EZIP
  if (g_ring.damaged) { /* the decoder may go on, and spoil the next image */
    HAL_RCC_ResetModule(RCC_MOD_EZIP);
    HAL_NVIC_ClearPendingIRQ(EZIP_IRQn);
    g_ring.damaged = false;
    ++g_ring.failures;
  }
#endif
  const uint32_t done = g_ring.done + 1u;
  g_ring.done = done;
  if (done != g_ring.pushed) {
    start(&g_jobs[done % JOBS]);
  } else {
#if EPIC_HAS_EZIP
    if (g_ring.decoder)
      decoder_clock(false);
#endif
    (void)READ_REG(hwp_epic->EOF_IRQ); /* as in decoder_clock */
    clock_disable();
    g_ring.running = false;
  }
  wake(&g_ring.renderer);
  wake(&g_ring.callbacks);
}

void EPIC_IRQHandler(void);
EPIC_HANDLER_CODE(void EPIC_IRQHandler(void)) {
  rt_interrupt_enter();
  ll_epic_clear_flag_eof(hwp_epic);
  ended(DRAWING);
  rt_interrupt_leave();
}

#if EPIC_HAS_EZIP
/* The decoder ends after the drawing that reads it. An error ends it too: a drawing
 * gets its pixels all the same, wrong ones, and the end may never come. */
void EZIP_IRQHandler(void);
EPIC_HANDLER_CODE(void EZIP_IRQHandler(void)) {
  rt_interrupt_enter();
  const uint32_t flags = ll_ezip_get_flags(hwp_ezip1);
  ll_ezip_clear_flags(hwp_ezip1);
  if (flags & LL_EZIP_FLAG_ERRORS)
    g_ring.damaged = true;
  if (flags & (LL_EZIP_FLAG_END | LL_EZIP_FLAG_ERRORS))
    ended(DECODING);
  rt_interrupt_leave();
}
#endif

/* The job after `seen` completed ones has not ended in time. Reset both units and
 * drop every job, unless an interrupt came at the last moment or the other waiting
 * thread was faster. An engine reset in the middle of a memory access answers no
 * more until the chip restarts, so the time allowed is generous. */
static void abandon(uint32_t seen) {
  const rt_base_t level = rt_hw_interrupt_disable();
  if (g_ring.running && g_ring.done == seen) {
    HAL_RCC_ResetModule(RCC_MOD_EPIC);
#if EPIC_HAS_EZIP
    HAL_RCC_ResetModule(RCC_MOD_EZIP);
    if (g_ring.decoder)
      decoder_clock(false);
    HAL_NVIC_ClearPendingIRQ(EZIP_IRQn);
    g_ring.damaged = false;
#endif
    clock_disable();
    HAL_NVIC_ClearPendingIRQ(EPIC_IRQn);
    g_ring.parts = 0;
    g_ring.palette = NULL;
    g_ring.done = g_ring.pushed;
    g_ring.running = false;
    ++g_ring.failures;
    wake(&g_ring.renderer);
    wake(&g_ring.callbacks);
  }
  rt_hw_interrupt_enable(level);
}

/* Sleep until the first `count` jobs have completed.
 *
 * The thread publishes `count`, then `waiting`, then looks at `done`; the handler
 * advances `done`, then looks at `waiting`. Whichever comes second sees the other:
 * the thread does not sleep, or the handler releases it. When both see each other
 * the semaphore keeps a count that ends a later sleep early, and the loop goes on. */
static void sleep_until(waiter *w, uint32_t count) {
  uint32_t seen = g_ring.done;
  w->count = count;
  w->waiting = true;
  while (!passed(count)) {
    const epic_job *job = &g_jobs[seen % JOBS];
    const uint32_t patience = PATIENCE_MS + job->width * job->height / PIXELS_PER_MS;
    if (rt_sem_take(&w->passed, rt_tick_from_millisecond((rt_int32_t)patience)) == RT_EOK)
      continue;
    if (seen == g_ring.done)
      abandon(seen);
    seen = g_ring.done;
  }
  w->waiting = false;
}

/* Poll for the first `count` jobs, then sleep until the first `enough` are done. */
static void wait_until(uint32_t count, uint32_t enough) {
  if (passed(count))
    return;
  const uint32_t started = HAL_DBG_DWT_GetCycles();
  while (!passed(count))
    if (HAL_DBG_DWT_GetCycles() - started > POLL_CYCLES) {
      sleep_until(&g_ring.renderer, enough);
      break;
    }
  epic_profile_wait(started);
}

void epic_ring_wait(uint32_t count) { wait_until(count, count); }

EPIC_FRAME_CODE(void epic_ring_wait_command(uint32_t commands)) {
  uint32_t count = g_ring.done;
  while (count != g_ring.pushed && g_jobs[count % JOBS].command <= commands)
    ++count;
  epic_ring_wait(count);
}

void epic_ring_await(uint32_t count) { sleep_until(&g_ring.callbacks, count); }

uint32_t epic_ring_pushed(void) { return g_ring.pushed; }

uint32_t epic_ring_failures(void) { return g_ring.failures; }

void epic_ring_forget_palette(const uint8_t *palette) {
  if (g_ring.palette == (const uint32_t *)palette)
    g_ring.palette = NULL;
}

EPIC_FRAME_CODE(epic_job *epic_ring_reserve(void)) {
  const uint32_t pushed = g_ring.pushed;
  wait_until(pushed - JOBS + 1u, pushed - JOBS + ROOM);
  epic_job *job = &g_jobs[pushed % JOBS];
  job->command = epic_command();
  job->parts = 0;
  job->palette = NULL;
  return job;
}

EPIC_FRAME_CODE(void epic_ring_push(void)) {
  __DMB(); /* the handler and the engine read the job, and pixels the CPU wrote */
  g_ring.pushed = g_ring.pushed + 1u;
  epic_profile_transaction();
  /* An engine still running reaches the job by itself: the handler compares
   * `done` with `pushed` before it clears `running`. One that has stopped raises no
   * interrupt, so this thread starts it alone. */
  if (g_ring.running || g_ring.done == g_ring.pushed)
    return;
  g_ring.running = true;
  __COMPILER_BARRIER(); /* the handler wrote `parts` and `palette` */
  clock_enable();
  ll_epic_enable_it_eof(hwp_epic);
  if (READ_REG(hwp_epic->AHB_MEM) == 0)
    g_ring.palette = NULL; /* the chip lost the engine's memory in standby */
  start(&g_jobs[g_ring.done % JOBS]);
}

void epic_ring_open(void) {
  rt_memset(&g_ring, 0, sizeof(g_ring));
  rt_sem_init(&g_ring.renderer.passed, "epicdone", 0, RT_IPC_FLAG_FIFO);
  rt_sem_init(&g_ring.callbacks.passed, "epiccall", 0, RT_IPC_FLAG_FIFO);
  HAL_RCC_ResetModule(RCC_MOD_EPIC);
  HAL_NVIC_SetPriority(EPIC_IRQn, 3, 0);
  HAL_NVIC_EnableIRQ(EPIC_IRQn);
#if EPIC_HAS_EZIP
  HAL_RCC_ResetModule(RCC_MOD_EZIP);
  HAL_NVIC_SetPriority(EZIP_IRQn, 3, 0);
  HAL_NVIC_EnableIRQ(EZIP_IRQn);
#endif
}

void epic_ring_close(void) {
  epic_ring_wait(g_ring.pushed);
  HAL_NVIC_DisableIRQ(EPIC_IRQn);
#if EPIC_HAS_EZIP
  HAL_NVIC_DisableIRQ(EZIP_IRQn);
#endif
  rt_sem_detach(&g_ring.renderer.passed);
  rt_sem_detach(&g_ring.callbacks.passed);
}
