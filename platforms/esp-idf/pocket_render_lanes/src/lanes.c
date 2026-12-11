#include "pocket/render_lanes.h"

#include <stdatomic.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>

#include "esp_heap_caps.h"
#include "freertos/FreeRTOS.h"
#include "freertos/semphr.h"
#include "freertos/task.h"

#define DEFAULT_HELPER_STACK_BYTES (16U * 1024U)
#define MIN_HELPER_STACK_BYTES (4U * 1024U)
#define DEFAULT_BAND_ROWS 16U
#define MAX_BAND_ROWS 32U
#define MAX_RENDER_SCALE 4U
#define LIVE_SUBMISSIONS_CAP 16U

typedef struct pocket_idf_software_lanes pocket_idf_software_lanes_t;

extern pocket_idf_software_lanes_t *
pocket_idf_software_lanes_create(uint32_t scale);
extern void
pocket_idf_software_lanes_destroy(pocket_idf_software_lanes_t *lanes);
extern void
pocket_idf_software_lanes_shrink_to_fit(pocket_idf_software_lanes_t *lanes);
extern int32_t pocket_idf_software_lanes_descriptor(
    const pocket_idf_software_lanes_t *lanes, pocket_renderer_descriptor *out);
extern int32_t pocket_idf_software_lanes_prepare(
    pocket_idf_software_lanes_t *lanes, const pocket_frame_input *frame,
    uint32_t band_rows, uint32_t *out_jobs);
extern int32_t pocket_idf_software_lanes_run_job(
    const pocket_idf_software_lanes_t *lanes, const pocket_frame_input *frame,
    uint32_t job_index);
extern void
pocket_idf_software_lanes_finish(pocket_idf_software_lanes_t *lanes);

struct pocket_render_lanes {
  pocket_idf_software_lanes_t *native;
  uint32_t band_rows;
  TaskHandle_t helper;
  SemaphoreHandle_t start;
  SemaphoreHandle_t done;
  const pocket_frame_input *active_frame;
  uint32_t job_count;
  _Atomic uint32_t next_job;
  _Atomic int32_t job_status;
  atomic_bool stopping;
  uint64_t next;
  uint64_t live[LIVE_SUBMISSIONS_CAP];
  size_t live_count;
};

static void run_worker(pocket_render_lanes_t *lanes) {
  const uint32_t total = lanes->job_count;
  for (;;) {
    const uint32_t job =
        atomic_fetch_add_explicit(&lanes->next_job, 1U, memory_order_relaxed);
    if (job >= total)
      break;
    if (atomic_load_explicit(&lanes->job_status, memory_order_relaxed) !=
        POCKET_STATUS_OK)
      break;
    const int32_t status = pocket_idf_software_lanes_run_job(
        lanes->native, lanes->active_frame, job);
    if (status != POCKET_STATUS_OK) {
      int32_t expected = POCKET_STATUS_OK;
      atomic_compare_exchange_strong_explicit(&lanes->job_status, &expected,
                                              status, memory_order_relaxed,
                                              memory_order_relaxed);
      break;
    }
  }
}

static void helper_task(void *context) {
  pocket_render_lanes_t *lanes = context;
  for (;;) {
    xSemaphoreTake(lanes->start, portMAX_DELAY);
    if (atomic_load_explicit(&lanes->stopping, memory_order_acquire))
      break;
    run_worker(lanes);
    xSemaphoreGive(lanes->done);
  }
  xSemaphoreGive(lanes->done);
  vTaskDelete(NULL);
}

void pocket_render_lanes_config_defaults(pocket_render_lanes_config_t *config) {
  if (!config)
    return;
  *config = (pocket_render_lanes_config_t){
      .struct_size = sizeof(*config),
      .scale = 1U,
      .helper_core = 0,
      .helper_priority = 0,
      .helper_stack_bytes = DEFAULT_HELPER_STACK_BYTES,
      .band_rows = DEFAULT_BAND_ROWS,
  };
}

static void free_resources(pocket_render_lanes_t *lanes) {
  if (!lanes)
    return;
  if (lanes->start)
    vSemaphoreDelete(lanes->start);
  if (lanes->done)
    vSemaphoreDelete(lanes->done);
  if (lanes->native)
    pocket_idf_software_lanes_destroy(lanes->native);
  heap_caps_free(lanes);
}

esp_err_t pocket_render_lanes_create(const pocket_render_lanes_config_t *config,
                                     pocket_render_lanes_t **out) {
  if (!config || !out || config->struct_size < sizeof(*config))
    return ESP_ERR_INVALID_ARG;
  *out = NULL;

  const uint32_t scale = config->scale ? config->scale : 1U;
  const uint32_t band_rows =
      config->band_rows ? config->band_rows : DEFAULT_BAND_ROWS;
  const uint32_t stack_bytes = config->helper_stack_bytes
                                   ? config->helper_stack_bytes
                                   : DEFAULT_HELPER_STACK_BYTES;
  if (scale == 0U || scale > MAX_RENDER_SCALE || band_rows == 0U ||
      band_rows > MAX_BAND_ROWS || (MAX_BAND_ROWS % band_rows) != 0U ||
      stack_bytes < MIN_HELPER_STACK_BYTES) {
    return ESP_ERR_INVALID_ARG;
  }

  pocket_render_lanes_t *lanes = heap_caps_malloc(
      sizeof(*lanes), MALLOC_CAP_INTERNAL | MALLOC_CAP_8BIT);
  if (!lanes)
    return ESP_ERR_NO_MEM;
  memset(lanes, 0, sizeof(*lanes));
  lanes->band_rows = band_rows;
  atomic_init(&lanes->next_job, 0U);
  atomic_init(&lanes->job_status, POCKET_STATUS_OK);
  atomic_init(&lanes->stopping, false);

  lanes->native = pocket_idf_software_lanes_create(scale);
  if (!lanes->native) {
    free_resources(lanes);
    return ESP_ERR_NO_MEM;
  }

  lanes->start = xSemaphoreCreateBinary();
  lanes->done = xSemaphoreCreateBinary();
  UBaseType_t priority = config->helper_priority > 0
                             ? (UBaseType_t)config->helper_priority
                             : uxTaskPriorityGet(NULL);
  if (priority == 0U)
    priority = 5U;

  if (!lanes->start || !lanes->done ||
      xTaskCreatePinnedToCore(helper_task, "pocketjs_lane", stack_bytes, lanes,
                              priority, &lanes->helper,
                              config->helper_core) != pdPASS) {
    free_resources(lanes);
    return ESP_ERR_NO_MEM;
  }

  *out = lanes;
  return ESP_OK;
}

void pocket_render_lanes_shrink_to_fit(pocket_render_lanes_t *lanes) {
  if (!lanes || !lanes->native)
    return;
  pocket_idf_software_lanes_shrink_to_fit(lanes->native);
}

void pocket_render_lanes_destroy(pocket_render_lanes_t *lanes) {
  if (!lanes)
    return;
  atomic_store_explicit(&lanes->stopping, true, memory_order_release);
  xSemaphoreGive(lanes->start);
  xSemaphoreTake(lanes->done, portMAX_DELAY);
  lanes->helper = NULL;
  free_resources(lanes);
}

static int32_t lanes_descriptor(void *context,
                                pocket_renderer_descriptor *out) {
  const pocket_render_lanes_t *lanes = context;
  if (!lanes)
    return POCKET_STATUS_INVALID;
  return pocket_idf_software_lanes_descriptor(lanes->native, out);
}

static int32_t record_submission(pocket_render_lanes_t *lanes,
                                 uint64_t *submission) {
  if (lanes->next == UINT64_MAX || lanes->live_count >= LIVE_SUBMISSIONS_CAP)
    return POCKET_STATUS_FAILED;
  const uint64_t id = ++lanes->next;
  lanes->live[lanes->live_count++] = id;
  *submission = id;
  return POCKET_STATUS_OK;
}

static int32_t lanes_render(void *context, const pocket_frame_input *frame,
                            uint64_t *submission) {
  pocket_render_lanes_t *lanes = context;
  if (!lanes || !frame || !submission)
    return POCKET_STATUS_INVALID;
  if (lanes->next == UINT64_MAX || lanes->live_count >= LIVE_SUBMISSIONS_CAP)
    return POCKET_STATUS_FAILED;

  uint32_t jobs = 0U;
  int32_t status = pocket_idf_software_lanes_prepare(lanes->native, frame,
                                                     lanes->band_rows, &jobs);
  if (status != POCKET_STATUS_OK)
    return status;

  if (jobs == 0U) {
    pocket_idf_software_lanes_finish(lanes->native);
    return record_submission(lanes, submission);
  }

  if (jobs == 1U) {
    status = pocket_idf_software_lanes_run_job(lanes->native, frame, 0U);
    pocket_idf_software_lanes_finish(lanes->native);
    if (status != POCKET_STATUS_OK)
      return status;
    return record_submission(lanes, submission);
  }

  lanes->active_frame = frame;
  lanes->job_count = jobs;
  atomic_store_explicit(&lanes->next_job, 0U, memory_order_relaxed);
  atomic_store_explicit(&lanes->job_status, POCKET_STATUS_OK,
                        memory_order_relaxed);

  xSemaphoreGive(lanes->start);
  run_worker(lanes);
  xSemaphoreTake(lanes->done, portMAX_DELAY);

  lanes->active_frame = NULL;
  lanes->job_count = 0U;
  pocket_idf_software_lanes_finish(lanes->native);

  status = atomic_load_explicit(&lanes->job_status, memory_order_relaxed);
  if (status != POCKET_STATUS_OK)
    return status;
  return record_submission(lanes, submission);
}

static int32_t lanes_wait(void *context, uint64_t submission) {
  const pocket_render_lanes_t *lanes = context;
  if (!lanes || submission == 0U)
    return POCKET_STATUS_INVALID;
  for (size_t i = 0U; i < lanes->live_count; i++) {
    if (lanes->live[i] == submission)
      return POCKET_STATUS_OK;
  }
  return POCKET_STATUS_INVALID;
}

static void lanes_retire(void *context, uint64_t submission) {
  pocket_render_lanes_t *lanes = context;
  if (!lanes || submission == 0U)
    return;
  for (size_t i = 0U; i < lanes->live_count; i++) {
    if (lanes->live[i] == submission) {
      lanes->live[i] = lanes->live[--lanes->live_count];
      return;
    }
  }
}

static const pocket_renderer_v1 VTABLE = {
    .struct_size = sizeof(VTABLE),
    .descriptor = lanes_descriptor,
    .render = lanes_render,
    .wait = lanes_wait,
    .retire = lanes_retire,
    .render_zero_copy = NULL,
};

const pocket_renderer_v1 *pocket_render_lanes_vtable(void) { return &VTABLE; }
