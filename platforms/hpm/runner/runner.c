/* FreeRTOS frame runner ticking a booted pocket_runtime on pocket_tick_schedule
 * deadlines over the 64-bit 24 MHz HPM_MCHTMR microsecond clock. */
#include <stdatomic.h>
#include <string.h>

#include "FreeRTOS.h"
#include "semphr.h"
#include "task.h"

#include "pocket/hpm.h"

struct pocket_hpm_runner {
  pocket_runtime *runtime;
  pocket_tick_schedule *schedule;
  pocket_hpm_runner_config config;
  TaskHandle_t task;
  SemaphoreHandle_t wake;
  SemaphoreHandle_t exited;
  SemaphoreHandle_t stats_lock;
  atomic_bool stopping;
  pocket_hpm_runner_stats stats;
};

void pocket_hpm_runner_config_defaults(pocket_hpm_runner_config *config) {
  if (config != NULL) {
    *config = (pocket_hpm_runner_config){
        .struct_size = sizeof(*config),
        .name = "pocketjs",
        .stack_bytes = 384u * 1024u,
        .priority = (tskIDLE_PRIORITY + 3u),
        .max_lag_us = 500000ULL,
        .stop_timeout_ms = 5000u,
    };
  }
}

static void wait_until(pocket_hpm_runner *runner, uint64_t deadline) {
  while (!atomic_load_explicit(&runner->stopping, memory_order_relaxed)) {
    const uint64_t now = pocket_hpm_now_us();
    if (now >= deadline)
      return;
    const uint64_t rem_us = deadline - now;
    const uint64_t ticks = (rem_us * (uint64_t)configTICK_RATE_HZ) / 1000000ULL;
    if (ticks == 0u) {
      taskYIELD();
    } else {
      const TickType_t wait_ticks =
          ticks > (uint64_t)(portMAX_DELAY / 2u) ? (TickType_t)(portMAX_DELAY / 2u)
                                                 : (TickType_t)ticks;
      (void)xSemaphoreTake(runner->wake, wait_ticks);
    }
  }
}

static void runner_task(void *opaque) {
  pocket_hpm_runner *runner = opaque;
  while (!atomic_load_explicit(&runner->stopping, memory_order_relaxed)) {
    uint64_t deadline = 0u;
    if (pocket_tick_schedule_deadline(runner->schedule, &deadline) != POCKET_STATUS_OK)
      break;
    wait_until(runner, deadline);
    if (atomic_load_explicit(&runner->stopping, memory_order_relaxed))
      break;

    pocket_tick_timing timing = {.struct_size = sizeof(timing)};
    uint32_t ready = 0u;
    if (pocket_tick_schedule_poll(runner->schedule, pocket_hpm_now_us(), &timing, &ready) !=
        POCKET_STATUS_OK)
      break;
    if (!ready)
      continue;

    const uint64_t started = pocket_hpm_now_us();
    if (runner->config.before_tick != NULL)
      runner->config.before_tick(runner->config.user);
    int32_t result = pocket_runtime_advance(runner->runtime);
    const uint64_t after_adv = pocket_hpm_now_us();
    if (result == POCKET_STATUS_OK)
      result = pocket_runtime_present(runner->runtime);
    const uint64_t after_pres = pocket_hpm_now_us();
    if (runner->config.after_tick != NULL)
      runner->config.after_tick(result, runner->config.user);
    const uint64_t elapsed = after_pres - started;
    const uint64_t adv_us = after_adv - started;
    const uint64_t pres_us = after_pres - after_adv;

    xSemaphoreTake(runner->stats_lock, portMAX_DELAY);
    runner->stats.frames_skipped +=
        timing.skipped > UINT32_MAX ? UINT32_MAX : (uint32_t)timing.skipped;
    ++runner->stats.frames;
    if (result != POCKET_STATUS_OK)
      ++runner->stats.frame_errors;
    const uint32_t elapsed_u32 = elapsed > UINT32_MAX ? UINT32_MAX : (uint32_t)elapsed;
    runner->stats.last_frame_us = elapsed_u32;
    runner->stats.last_advance_us = adv_us > UINT32_MAX ? UINT32_MAX : (uint32_t)adv_us;
    runner->stats.last_present_us = pres_us > UINT32_MAX ? UINT32_MAX : (uint32_t)pres_us;
    if (elapsed_u32 > runner->stats.max_frame_us)
      runner->stats.max_frame_us = elapsed_u32;
    xSemaphoreGive(runner->stats_lock);
  }
  xSemaphoreGive(runner->exited);
  vTaskDelete(NULL);
}

int32_t pocket_hpm_runner_start(pocket_runtime *runtime, const pocket_hpm_runner_config *config,
                                pocket_hpm_runner **out) {
  if (runtime == NULL || config == NULL || out == NULL || config->struct_size < sizeof(*config) ||
      config->stack_bytes < 8192u || config->max_lag_us == 0u || config->stop_timeout_ms == 0u)
    return POCKET_STATUS_INVALID;
  *out = NULL;

  pocket_runtime_timing timing = {.struct_size = sizeof(timing)};
  if (pocket_runtime_get_timing(runtime, &timing) != POCKET_STATUS_OK)
    return POCKET_STATUS_INVALID;

  pocket_hpm_runner *runner = pvPortMalloc(sizeof(*runner));
  if (runner == NULL)
    return POCKET_STATUS_FAILED;
  memset(runner, 0, sizeof(*runner));
  runner->runtime = runtime;
  runner->config = *config;
  runner->stats.struct_size = sizeof(runner->stats);
  atomic_init(&runner->stopping, false);

  runner->schedule =
      pocket_tick_schedule_create(timing.cadence_hz, pocket_hpm_now_us(), config->max_lag_us);
  runner->wake = xSemaphoreCreateBinary();
  runner->exited = xSemaphoreCreateBinary();
  runner->stats_lock = xSemaphoreCreateMutex();
  if (runner->schedule == NULL || runner->wake == NULL || runner->exited == NULL ||
      runner->stats_lock == NULL)
    goto fail;

  const uint32_t stack_words = config->stack_bytes / (uint32_t)sizeof(StackType_t);
  if (xTaskCreate(runner_task, config->name != NULL ? config->name : "pocketjs",
                  (configSTACK_DEPTH_TYPE)stack_words, runner, (UBaseType_t)config->priority,
                  &runner->task) != pdPASS)
    goto fail;

  *out = runner;
  return POCKET_STATUS_OK;

fail:
  if (runner->schedule != NULL)
    pocket_tick_schedule_destroy(runner->schedule);
  if (runner->wake != NULL)
    vSemaphoreDelete(runner->wake);
  if (runner->exited != NULL)
    vSemaphoreDelete(runner->exited);
  if (runner->stats_lock != NULL)
    vSemaphoreDelete(runner->stats_lock);
  vPortFree(runner);
  return POCKET_STATUS_FAILED;
}

int32_t pocket_hpm_runner_stats_get(pocket_hpm_runner *runner, pocket_hpm_runner_stats *out) {
  if (runner == NULL || out == NULL || out->struct_size < sizeof(*out))
    return POCKET_STATUS_INVALID;
  const size_t size = out->struct_size;
  xSemaphoreTake(runner->stats_lock, portMAX_DELAY);
  *out = runner->stats;
  xSemaphoreGive(runner->stats_lock);
  out->struct_size = size;
  return POCKET_STATUS_OK;
}

int32_t pocket_hpm_runner_stop(pocket_hpm_runner *runner) {
  if (runner == NULL)
    return POCKET_STATUS_INVALID;
  atomic_store_explicit(&runner->stopping, true, memory_order_relaxed);
  if (runner->config.interrupt != NULL)
    runner->config.interrupt(runner->config.user);
  xSemaphoreGive(runner->wake);
  if (xSemaphoreTake(runner->exited, pdMS_TO_TICKS(runner->config.stop_timeout_ms)) != pdTRUE)
    return POCKET_STATUS_FAILED;
  pocket_tick_schedule_destroy(runner->schedule);
  vSemaphoreDelete(runner->wake);
  vSemaphoreDelete(runner->exited);
  vSemaphoreDelete(runner->stats_lock);
  vPortFree(runner);
  return POCKET_STATUS_OK;
}
