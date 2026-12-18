/* RT-Thread frame runner ticking a booted pocket_runtime on pocket_tick_schedule
 * deadlines over pocket_aic_now_us (64-bit hardware microsecond clock). */
#include <rtthread.h>
#include <stdatomic.h>
#include <string.h>

#include "pocket/aic.h"

struct pocket_aic_runner {
  pocket_runtime *runtime;
  pocket_tick_schedule *schedule;
  uint32_t cadence_hz;
  pocket_aic_runner_config config;
  rt_thread_t thread;
  struct rt_semaphore wake, exited;
  struct rt_mutex stats_lock;
  atomic_bool stopping;
  pocket_aic_runner_stats stats;
};

void pocket_aic_runner_config_defaults(pocket_aic_runner_config *config) {
  if (config != NULL)
    *config = (pocket_aic_runner_config){
        .struct_size = sizeof(*config),
        .name = "pocketjs",
        .stack_bytes = 384u * 1024u,
        .priority = 21u,
        .tick_slice = 10u,
        .max_lag_us = 500000ULL,
        .stop_timeout_ms = 5000u,
    };
}

static void wait_until(pocket_aic_runner *runner, uint64_t deadline) {
  while (!atomic_load_explicit(&runner->stopping, memory_order_relaxed)) {
    const uint64_t now = pocket_aic_now_us();
    if (now >= deadline)
      return;
    const uint64_t rem_us = deadline - now;
    const uint64_t ticks = (rem_us * (uint64_t)RT_TICK_PER_SECOND) / 1000000ULL;
    if (ticks == 0u) {
      rt_thread_yield();
    } else {
      const rt_int32_t wait_ticks =
          ticks > (uint64_t)(RT_TICK_MAX / 2u) ? (rt_int32_t)(RT_TICK_MAX / 2u)
                                               : (rt_int32_t)ticks;
      (void)rt_sem_take(&runner->wake, wait_ticks);
    }
  }
}

static void runner_thread(void *opaque) {
  pocket_aic_runner *runner = opaque;
  while (!atomic_load_explicit(&runner->stopping, memory_order_relaxed)) {
    uint64_t deadline = 0u;
    if (pocket_tick_schedule_deadline(runner->schedule, &deadline) != POCKET_STATUS_OK)
      break;
    wait_until(runner, deadline);
    if (atomic_load_explicit(&runner->stopping, memory_order_relaxed))
      break;

    pocket_tick_timing timing = {.struct_size = sizeof(timing)};
    uint32_t ready = 0u;
    if (pocket_tick_schedule_poll(runner->schedule, pocket_aic_now_us(), &timing, &ready) !=
        POCKET_STATUS_OK)
      break;
    if (!ready)
      continue;

    const uint64_t started = pocket_aic_now_us();
    if (runner->config.before_tick != NULL)
      runner->config.before_tick(runner->config.user);
    int32_t result = pocket_runtime_advance(runner->runtime);
    if (result == POCKET_STATUS_OK && runner->config.before_present != NULL)
      result = runner->config.before_present(runner->config.user, runner->runtime);
    const uint64_t after_adv = pocket_aic_now_us();
    if (result == POCKET_STATUS_OK)
      result = pocket_runtime_present(runner->runtime);
    const uint64_t after_pres = pocket_aic_now_us();
    if (runner->config.after_tick != NULL)
      runner->config.after_tick(result, runner->config.user);

    const uint64_t elapsed = after_pres - started;
    const uint64_t adv_us = after_adv - started;
    const uint64_t pres_us = after_pres - after_adv;

    rt_mutex_take(&runner->stats_lock, RT_WAITING_FOREVER);
    runner->stats.frames_skipped +=
        timing.skipped > UINT32_MAX ? UINT32_MAX : (uint32_t)timing.skipped;
    ++runner->stats.frames;
    if (result != POCKET_STATUS_OK) {
      ++runner->stats.frame_errors;
      if (runner->stats.frame_errors == 1u || (runner->stats.frame_errors % 60u) == 0u) {
        rt_kprintf("[PocketJS] runner: frame %lu error=%d (total=%u)\n",
                   (unsigned long)runner->stats.frames, (int)result,
                   (unsigned)runner->stats.frame_errors);
      }
    }
    const uint32_t elapsed_u32 = elapsed > UINT32_MAX ? UINT32_MAX : (uint32_t)elapsed;
    runner->stats.last_frame_us = elapsed_u32;
    runner->stats.last_advance_us = adv_us > UINT32_MAX ? UINT32_MAX : (uint32_t)adv_us;
    runner->stats.last_present_us = pres_us > UINT32_MAX ? UINT32_MAX : (uint32_t)pres_us;
    if (elapsed_u32 > runner->stats.max_frame_us)
      runner->stats.max_frame_us = elapsed_u32;
    rt_mutex_release(&runner->stats_lock);
  }
  rt_sem_release(&runner->exited);
}

int32_t pocket_aic_runner_start(pocket_runtime *runtime,
                                const pocket_aic_runner_config *config,
                                pocket_aic_runner **out) {
  if (runtime == NULL || config == NULL || out == NULL || config->struct_size < sizeof(*config) ||
      config->stack_bytes < 8192u || (uint32_t)config->priority >= RT_THREAD_PRIORITY_MAX ||
      config->tick_slice == 0u || config->max_lag_us == 0u || config->stop_timeout_ms == 0u)
    return POCKET_STATUS_INVALID;
  *out = NULL;

  pocket_runtime_timing timing = {.struct_size = sizeof(timing)};
  if (pocket_runtime_get_timing(runtime, &timing) != POCKET_STATUS_OK)
    return POCKET_STATUS_INVALID;

  pocket_aic_runner *runner = rt_calloc(1, sizeof(*runner));
  if (runner == NULL)
    return POCKET_STATUS_FAILED;
  runner->runtime = runtime;
  runner->config = *config;
  runner->stats.struct_size = sizeof(runner->stats);
  atomic_init(&runner->stopping, false);
  runner->cadence_hz = timing.cadence_hz;
  runner->schedule =
      pocket_tick_schedule_create(timing.cadence_hz, pocket_aic_now_us(), config->max_lag_us);
  if (runner->schedule == NULL) {
    rt_free(runner);
    return POCKET_STATUS_INVALID;
  }

  rt_sem_init(&runner->wake, "pjs_wake", 0, RT_IPC_FLAG_FIFO);
  rt_sem_init(&runner->exited, "pjs_exit", 0, RT_IPC_FLAG_FIFO);
  rt_mutex_init(&runner->stats_lock, "pjs_stat", RT_IPC_FLAG_PRIO);
  runner->thread = rt_thread_create(config->name != NULL ? config->name : "pocketjs",
                                    runner_thread, runner, config->stack_bytes,
                                    config->priority, config->tick_slice);
  if (runner->thread == RT_NULL || rt_thread_startup(runner->thread) != RT_EOK) {
    if (runner->thread != RT_NULL)
      rt_thread_delete(runner->thread);
    rt_sem_detach(&runner->wake);
    rt_sem_detach(&runner->exited);
    rt_mutex_detach(&runner->stats_lock);
    pocket_tick_schedule_destroy(runner->schedule);
    rt_free(runner);
    return POCKET_STATUS_FAILED;
  }
  *out = runner;
  return POCKET_STATUS_OK;
}

void pocket_aic_runner_set_runtime(pocket_aic_runner *runner, pocket_runtime *runtime) {
  if (runner == NULL || runtime == NULL)
    return;
  runner->runtime = runtime;
  pocket_runtime_timing timing = {.struct_size = sizeof(timing)};
  if (pocket_runtime_get_timing(runtime, &timing) != POCKET_STATUS_OK ||
      timing.cadence_hz == runner->cadence_hz)
    return;
  pocket_tick_schedule *schedule =
      pocket_tick_schedule_create(timing.cadence_hz, pocket_aic_now_us(), runner->config.max_lag_us);
  if (schedule == NULL)
    return;
  pocket_tick_schedule_destroy(runner->schedule);
  runner->schedule = schedule;
  runner->cadence_hz = timing.cadence_hz;
}

int32_t pocket_aic_runner_stats_get(pocket_aic_runner *runner, pocket_aic_runner_stats *out) {
  if (runner == NULL || out == NULL || out->struct_size < sizeof(*out))
    return POCKET_STATUS_INVALID;
  const size_t size = out->struct_size;
  rt_mutex_take(&runner->stats_lock, RT_WAITING_FOREVER);
  *out = runner->stats;
  rt_mutex_release(&runner->stats_lock);
  out->struct_size = size;
  return POCKET_STATUS_OK;
}

int32_t pocket_aic_runner_stop(pocket_aic_runner *runner) {
  if (runner == NULL)
    return POCKET_STATUS_INVALID;
  atomic_store_explicit(&runner->stopping, true, memory_order_relaxed);
  if (runner->config.interrupt != NULL)
    runner->config.interrupt(runner->config.user);
  rt_sem_release(&runner->wake);
  const rt_int32_t timeout = rt_tick_from_millisecond((rt_int32_t)runner->config.stop_timeout_ms);
  if (rt_sem_take(&runner->exited, timeout) != RT_EOK)
    return POCKET_STATUS_FAILED;
  rt_sem_detach(&runner->wake);
  rt_sem_detach(&runner->exited);
  rt_mutex_detach(&runner->stats_lock);
  pocket_tick_schedule_destroy(runner->schedule);
  rt_free(runner);
  return POCKET_STATUS_OK;
}
