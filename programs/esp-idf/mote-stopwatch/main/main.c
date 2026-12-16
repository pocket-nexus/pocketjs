/* PocketJS and Mote run on core 1. The LCD presenter copies the changed
 * windows to the CO5300 through two internal DMA strips on core 0. */
#include "driver/usb_serial_jtag.h"
#include "esp_cpu.h"
#include "esp_heap_caps.h"
#include "esp_log.h"
#include "esp_timer.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "m5_stopwatch/bsp.h"
#include "pocket/display_esp_lcd.h"
#include "pocket/guest_idf.h"
#include "pocket/input_touch.h"
#include "pocket/mote_quickjs.h"
#include "pocket/package_source.h"
#include "pocket_profile.h"
#include <string.h>

#define SIDE POCKET_PROFILE_WIDTH
#define FRAMES 90u
#define MHZ CONFIG_ESP_DEFAULT_CPU_FREQ_MHZ
#include "../../../native/mote/probe.h"

_Static_assert(SIDE == M5_STOPWATCH_LCD_H_RES && SIDE == M5_STOPWATCH_LCD_V_RES &&
               SIDE == POCKET_PROFILE_HEIGHT, "profile and panel must match");
extern const uint8_t _binary_app_pkb_start[], _binary_app_pkb_end[];
static m5_stopwatch_handles_t board;
static pocket_guest_idf *guest;

static void check(int32_t status, const char *where) {
  if (status != POCKET_STATUS_OK) {
    ESP_LOGE("mote", "%s status=%d guest=%s", where, (int)status,
             pocket_guest_idf_error(guest));
    abort();
  }
}
#define CHECK(call) check((call), #call)

static uint32_t millis(void) { return (uint32_t)(esp_timer_get_time() / 1000); }
static uint32_t cycles(void) { return esp_cpu_get_cycle_count(); }
static bool refresh(void *context, uint32_t timeout, pocket_display_esp_lcd_refresh *out) {
  (void)context;
  return m5_stopwatch_display_wait_refresh(timeout, &out->start_us, &out->period_us);
}

static void emit(const char *line) {
  usb_serial_jtag_write_bytes(line, strlen(line), pdMS_TO_TICKS(500));
}

static int read_command(void) {
  static const char *const names[] = {"", "mote bench", "mote snap", "mote tap",
                                       "mote drag", "mote reset", "mote status"};
  static char line[32];
  static size_t length;
  char c;
  while (usb_serial_jtag_read_bytes(&c, 1, 0) == 1) {
    if (c == '\r' || c == '\n') {
      line[length] = 0;
      length = 0;
      for (int i = BENCH; i <= STATUS; i++)
        if (!strcmp(line, names[i]))
          return i;
    } else if (length + 1 < sizeof(line)) {
      line[length++] = c;
    }
  }
  return IDLE;
}

/* Capture a requested full repaint at flush, before the presenter owns it.
 * Other frames only contain changed windows. Never copy them for profiling. */
static uint16_t *snapshot;
static const void *source;
static int32_t acquire(void *ctx, const pocket_rect *region, pocket_target *out) {
  int32_t rc = pocket_display_esp_lcd_vtable()->acquire(ctx, region, out);
  if (snapshot && rc == POCKET_STATUS_OK && region->height == SIDE)
    source = out->surface->pixels;
  return rc;
}
static int32_t flush(void *ctx, const pocket_rect *regions, size_t n, uint64_t *token) {
  if (snapshot && source)
    memcpy(snapshot, source, SIDE * SIDE * sizeof(uint16_t));
  return pocket_display_esp_lcd_vtable()->flush(ctx, regions, n, token);
}

static pocket_display_esp_lcd_stats settle(pocket_runtime *runtime,
                                            pocket_display_esp_lcd *lcd) {
  CHECK(pocket_runtime_complete_presentation(runtime));
  pocket_display_esp_lcd_drain(lcd);
  pocket_display_esp_lcd_stats stats = {.struct_size = sizeof(stats)};
  ESP_ERROR_CHECK(pocket_display_esp_lcd_get_stats(lcd, &stats) ? ESP_OK : ESP_FAIL);
  return stats;
}

static void run(void *arg) {
  (void)arg;
  const pocket_display_esp_lcd_config dc = {
      .struct_size = sizeof(dc), .panel = board.lcd, .io = board.lcd_io,
      .width = SIDE, .height = SIDE, .strip_rows = SIDE, .buffer_count = 2,
      .frame_buffer_budget = 2 * SIDE * SIDE * sizeof(uint16_t),
      .byte_swap = true, .transfer_rows = 32, .buffer_caps = MALLOC_CAP_SPIRAM,
      .wait_refresh = refresh, .presenter_core = 0, .column_alignment = 2};
  pocket_display_esp_lcd *lcd = pocket_display_esp_lcd_create(&dc);
  ESP_ERROR_CHECK(lcd ? ESP_OK : ESP_ERR_NO_MEM);
  pocket_display_output_v1 display = *pocket_display_esp_lcd_vtable();
  display.acquire = acquire;
  display.flush = flush;

  const pocket_guest_idf_config gc = {
      .heap_limit = 4 * 1024 * 1024, .stack_limit = 48 * 1024, .prefer_psram = true};
  guest = pocket_guest_idf_create(&gc);
  ESP_ERROR_CHECK(guest ? ESP_OK : ESP_ERR_NO_MEM);
  pocket_mote *mote = pocket_mote_attach(pocket_guest_idf_context(guest), millis, cycles);
  ESP_ERROR_CHECK(mote ? ESP_OK : ESP_FAIL);
  pocket_runtime_config cfg = {
      .struct_size = sizeof(cfg), .host_abi = pocket_profile.host_abi,
      .tick_hz = pocket_profile.tick_hz, .heap_limit = 4 * 1024 * 1024,
      .frame_buffer_budget = dc.frame_buffer_budget, .profile = pocket_profile.facts};
  memcpy(cfg.profile_hash, pocket_profile.profile_hash, sizeof(cfg.profile_hash));
  pocket_runtime *runtime = pocket_runtime_create(&cfg);
  ESP_ERROR_CHECK(runtime ? ESP_OK : ESP_ERR_NO_MEM);
  pocket_memory_package pkg = {.data = _binary_app_pkb_start,
                                .size = _binary_app_pkb_end - _binary_app_pkb_start};
  CHECK(pocket_runtime_add_display(runtime, &display, lcd, POCKET_RENDERER_SOFTWARE));
  CHECK(pocket_runtime_set_package_source(runtime, pocket_memory_package_vtable(), &pkg));
  CHECK(pocket_runtime_set_guest(runtime, pocket_guest_idf_vtable(), guest));
  const pocket_input_touch_config tc = {
      .struct_size = sizeof(tc), .touch = board.touch, .scale_x = 1, .scale_y = 1};
  pocket_input_touch *touch = pocket_input_touch_create(&tc);
  if (touch)
    CHECK(pocket_runtime_add_input_source(runtime, pocket_input_touch_vtable(), touch));
  probe_input input = {0};
  CHECK(pocket_runtime_add_input_source(runtime, &probe, &input));
  CHECK(pocket_runtime_boot_deferred(runtime));
  CHECK(pocket_mote_draw(mote, runtime, NULL));
  CHECK(pocket_runtime_present(runtime));
  pocket_display_esp_lcd_stats first = settle(runtime, lcd);
  ESP_LOGI("mote", "ready lcd=%u touch=%d", (unsigned)first.frames, !!touch);

  unsigned remaining = 0, worst = 0;
  int64_t start = 0;
  uint64_t ui = 0, present = 0;
  pocket_mote_stats stats = {0};
  char line[200];
  for (;;) {
    int cmd = remaining ? IDLE : read_command();
    if (cmd == BENCH) {
      first = settle(runtime, lcd);
      stats = (pocket_mote_stats){0};
      ui = present = worst = 0;
      remaining = FRAMES;
      start = esp_timer_get_time();
    } else if (cmd == SNAP) {
      CHECK(pocket_runtime_complete_presentation(runtime));
      snapshot = heap_caps_malloc(SIDE * SIDE * sizeof(uint16_t), MALLOC_CAP_SPIRAM);
      if (snapshot)
        pocket_display_esp_lcd_invalidate(lcd);
      else
        emit("[mote] capture allocation failed\n");
    } else if (cmd == STATUS) {
      pocket_display_esp_lcd_stats s = settle(runtime, lcd);
      snprintf(line, sizeof(line),
               "[mote] lcd=%u late=%u unsynced=%u internal=%u psram=%u stack=%u touch=%d\n",
               (unsigned)s.frames, (unsigned)s.late, (unsigned)s.unsynced,
               (unsigned)heap_caps_get_free_size(MALLOC_CAP_INTERNAL),
               (unsigned)heap_caps_get_free_size(MALLOC_CAP_SPIRAM),
               (unsigned)uxTaskGetStackHighWaterMark(NULL),
               touch ? (int)pocket_input_touch_last_error(touch) : -1);
      emit(line);
    } else if (cmd != IDLE) {
      input = (probe_input){.command = cmd};
    }
    unsigned before = stats.frames;
    uint32_t a = cycles();
    CHECK(pocket_runtime_advance(runtime));
    uint32_t b = cycles();
    CHECK(pocket_mote_draw(mote, runtime, &stats));
    uint32_t c = cycles();
    CHECK(pocket_runtime_present(runtime));
    uint32_t d = cycles();
    if (snapshot) {
      settle(runtime, lcd);
      if (source)
        dump(snapshot, emit);
      else
        emit("[mote] no full surface\n");
      free(snapshot);
      snapshot = NULL;
      source = NULL;
    }
    vTaskDelay(pdMS_TO_TICKS(before == stats.frames ? 16 : 1));
    if (remaining) {
      ui += b - a;
      present += d - c;
      if (d - a > worst)
        worst = d - a;
      if (!--remaining) {
        pocket_display_esp_lcd_stats end = settle(runtime, lcd);
        unsigned elapsed = (unsigned)(esp_timer_get_time() - start);
        snprintf(line, sizeof(line),
                 "[mote] frames=%u lcd=%u draws=%u elapsed_us=%u MHz=%u late=%u unsynced=%u\n"
                 "[us] ui=%u draw=%u upload=%u present=%u worst=%u\n",
                 FRAMES, (unsigned)(end.frames - first.frames), (unsigned)stats.frames,
                 elapsed, MHZ, (unsigned)(end.late - first.late),
                 (unsigned)(end.unsynced - first.unsynced),
                 (unsigned)(ui / FRAMES / MHZ), (unsigned)(stats.draw_cycles / FRAMES / MHZ),
                 (unsigned)(stats.upload_cycles / FRAMES / MHZ),
                 (unsigned)(present / FRAMES / MHZ), worst / MHZ);
        emit(line);
      }
    }
  }
}

void app_main(void) {
  usb_serial_jtag_driver_config_t serial = {.tx_buffer_size = 4096, .rx_buffer_size = 256};
  ESP_ERROR_CHECK(usb_serial_jtag_driver_install(&serial));
  const m5_stopwatch_config_t config = M5_STOPWATCH_CONFIG_DEFAULT();
  ESP_ERROR_CHECK(m5_stopwatch_init(&config, &board));
  ESP_LOGI("mote", "startup internal=%u largest=%u psram=%u",
           (unsigned)heap_caps_get_free_size(MALLOC_CAP_INTERNAL),
           (unsigned)heap_caps_get_largest_free_block(MALLOC_CAP_INTERNAL),
           (unsigned)heap_caps_get_free_size(MALLOC_CAP_SPIRAM));
  ESP_ERROR_CHECK(xTaskCreatePinnedToCore(run, "ocean", 64 * 1024, NULL, 5, NULL, 1)
                      == pdPASS ? ESP_OK : ESP_ERR_NO_MEM);
}
