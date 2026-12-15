/* PocketJS owns the screen. Mote updates the scene texture between the
 * guest frame and presentation, on the same RT-Thread thread. */
#include <rtthread.h>
#include <rtdevice.h>
#include <stdatomic.h>
#include <string.h>

#include "bf0_hal.h"
#include "board.h"
#include "mem_section.h"
#include "mosaico.h"
#include "pocket/mote.h"
#include "pocket_profile.h"
#include "pocket_spec.h"

#define SIDE 480u
#define FRAMES 90u
#define GUEST_HEAP (2600u * 1024u)
extern const uint8_t pocketjs_app_data[];
extern const uint32_t pocketjs_app_size;

L2_NON_RET_BSS_SECT_BEGIN(frambuf)
L2_NON_RET_BSS_SECT(frambuf, ALIGN(64) static uint16_t pixels[2][SIDE * SIDE]);
L2_NON_RET_BSS_SECT_END
static uint16_t *const fb[] = {pixels[0], pixels[1]};

static uint32_t frame_hash(const uint16_t *image) {
  uint32_t hash = 2166136261u;
  for (unsigned i = 0; i < SIDE * SIDE; ++i)
    hash = (hash ^ image[i]) * 16777619u;
  return hash;
}
/* Read back the completed RGB565 buffer. Skip solid background blocks.
 * A rolling checksum covers all pixels, including those skipped. */
static void dump(const uint16_t *image) {
  static const char hex[] = "0123456789abcdef";
  uint32_t hash = frame_hash(image);
  rt_kprintf("RGB565 %u %04x\n", SIDE, image[0]);
  for (unsigned at = 0; at < SIDE * SIDE; at += 24) {
    char line[24 * 4 + 1];
    bool solid = true;
    for (int j = 0; j < 24; j++) {
      uint16_t v = image[at + j];
      solid &= v == image[0];
      for (int k = 0; k < 4; k++)
        line[4 * j + k] = hex[(v >> (12 - k * 4)) & 15];
    }
    line[96] = 0;
    if (!solid)
      rt_kprintf("P%06x%s\n", at, line);
    if ((at / 24) % 8 == 7)
      rt_thread_mdelay(1);
  }
  rt_kprintf("END %08x\n", (unsigned)hash);
}

enum command { IDLE, BENCH, SNAP, TAP, DRAG, RESET_VIEW, STATUS };
static atomic_int pending;
static int mote(int argc, char **argv) {
  static const char *const names[] = {"", "bench", "snap", "tap", "drag", "reset", "status"};
  for (int i = BENCH; i <= STATUS; i++) {
    if (argc == 2 && !strcmp(argv[1], names[i])) {
      atomic_store(&pending, i);
      return 0;
    }
  }
  rt_kprintf("mote bench|snap|tap|drag|reset|status\n");
  return -1;
}
MSH_CMD_EXPORT(mote, Probe the PocketJS orca page);

/* Run each probe gesture through the same hit test as a panel contact. */
typedef struct {
  unsigned step;
  int command;
} probe_input;
static uint32_t classes(void *ctx) {
  (void)ctx;
  return POCKET_INPUT_CLASS_CONTACT;
}
static int32_t poll_probe(void *ctx, pocket_input_frame_builder *builder) {
  probe_input *input = ctx;
  bool down = input->command != IDLE;
  pocket_contact contact = {.struct_size = sizeof(contact),
                            .id = 1,
                            .x = 240 + 32 * input->step,
                            .y = input->command == TAP ? 355 : 210};
  pocket_input_frame frame = {.struct_size = sizeof(frame),
                              .contacts = down ? &contact : NULL,
                              .contact_count = down ? 1 : 0};
  if (input->command != DRAG || ++input->step == 4)
    *input = (probe_input){0};
  return builder->append(builder->context, &frame);
}
static const pocket_input_source_v1 probe = {
    .struct_size = sizeof(probe), .classes = classes, .poll = poll_probe};

static const uint16_t *settle(pocket_runtime *runtime, pocket_sifli_display *display,
                              uint64_t *count) {
  if (pocket_runtime_complete_presentation(runtime) != POCKET_STATUS_OK)
    return NULL;
  return pocket_sifli_display_readback(display, count);
}

#define CHECK(call)                                                                                \
  do {                                                                                             \
    int status = (call);                                                                           \
    if (status != POCKET_STATUS_OK) {                                                              \
      rt_kprintf("[mote] L%d status=%d guest=%s\n", __LINE__, status,                              \
                 guest ? pocket_sifli_guest_error(guest) : "-");                                   \
      return -1;                                                                                   \
    }                                                                                              \
  } while (0)
#define REQUIRE(expr)                                                                              \
  do {                                                                                             \
    if (!(expr)) {                                                                                 \
      rt_kprintf("[mote] L%d failed\n", __LINE__);                                                 \
      return -1;                                                                                   \
    }                                                                                              \
  } while (0)

int main(void) {
  HAL_DBG_DWT_Init();
  unsigned mhz = HAL_RCC_GetHCLKFreq(CORE_ID_HCPU) / 1000000u;
  rt_uint8_t priority = RT_THREAD_PRIORITY_MAX - 4;
  rt_thread_control(rt_thread_self(), RT_THREAD_CTRL_CHANGE_PRIORITY, &priority);
  rt_kprintf("[mote] start %u MHz, package=%u\n", mhz, (unsigned)pocketjs_app_size);
  pocket_sifli_guest *guest = NULL;
  REQUIRE(mosaico_power_on());
  CHECK(pocket_sifli_heap_init());
  pocket_sifli_epic_config ec = {.struct_size = sizeof(ec),
                                 .framebuffers = fb,
                                 .framebuffer_count = 2,
                                 .width = SIDE,
                                 .height = SIDE};
  pocket_sifli_epic *epic = NULL;
  CHECK(pocket_sifli_epic_create(&ec, &epic));
  pocket_epic_config rc = {
      .struct_size = sizeof(rc), .scale = 1, .max_textures = POCKETJS_EPIC_MAX_TEXTURES};
  pocket_render_sifli_epic *renderer =
      pocket_render_sifli_epic_create(&rc, pocket_sifli_epic_ops(epic));
  REQUIRE(renderer);
  pocket_sifli_display_config dc = {.struct_size = sizeof(dc),
                                    .device = "lcd",
                                    .framebuffers = fb,
                                    .framebuffer_count = 2,
                                    .width = SIDE,
                                    .height = SIDE,
                                    .brightness = 80,
                                    .wait_timeout_ms = 1000,
                                    .panel_memory = true,
                                    .epic = epic};
  pocket_sifli_display *display = pocket_sifli_display_create(&dc);
  REQUIRE(display);
  pocket_sifli_touch_config tc = {.struct_size = sizeof(tc),
                                  .device = "touch",
                                  .scale = 1,
                                  .logical_width = SIDE,
                                  .logical_height = SIDE};
  pocket_sifli_touch *touch = pocket_sifli_touch_create(&tc);
  mosaico_rotate_panel();
  const pocket_sifli_key key = {
      .pin = BSP_KEY1_PIN, .buttons = POCKET_BTN_CROSS, .active_high = true};
  rt_pin_mode(key.pin, PIN_MODE_INPUT);
  pocket_sifli_keys_config kc = {
      .struct_size = sizeof(kc), .keys = &key, .key_count = 1, .debounce_ms = 20};
  pocket_sifli_keys *keys = pocket_sifli_keys_create(&kc);
  pocket_sifli_guest_config gc = {
      .struct_size = sizeof(gc), .heap_limit = GUEST_HEAP, .stack_limit = 110 * 1024};
  guest = pocket_sifli_guest_create(&gc);
  REQUIRE(guest);
  pocket_mote *bridge = pocket_mote_create(guest);
  REQUIRE(bridge);
  pocket_runtime_config conf = {.struct_size = sizeof(conf),
                                .host_abi = pocket_profile.host_abi,
                                .tick_hz = pocket_profile.tick_hz,
                                .heap_limit = GUEST_HEAP,
                                .frame_buffer_budget = sizeof(pixels),
                                .profile = pocket_profile.facts};
  memcpy(conf.profile_hash, pocket_profile.profile_hash, sizeof(conf.profile_hash));
  pocket_runtime *runtime = pocket_runtime_create(&conf);
  REQUIRE(runtime);
  pocket_sifli_package pkg = {pocketjs_app_data, pocketjs_app_size};
  pocket_renderer_id rid =
      pocket_runtime_add_renderer(runtime, pocket_render_sifli_epic_vtable(), renderer);
  REQUIRE(rid != POCKET_RENDERER_INVALID);
  CHECK(pocket_runtime_add_display(runtime, pocket_sifli_display_vtable(), display, rid));
  CHECK(pocket_runtime_set_package_source(runtime, pocket_sifli_package_vtable(), &pkg));
  CHECK(pocket_runtime_set_guest(runtime, pocket_sifli_guest_vtable(), guest));
  if (touch)
    CHECK(pocket_runtime_add_input_source(runtime, pocket_sifli_touch_vtable(), touch));
  if (keys)
    CHECK(pocket_runtime_add_input_source(runtime, pocket_sifli_keys_vtable(), keys));
  probe_input input = {0};
  CHECK(pocket_runtime_add_input_source(runtime, &probe, &input));
  CHECK(pocket_runtime_boot_deferred(runtime));
  CHECK(pocket_mote_draw(bridge, runtime, NULL));
  CHECK(pocket_runtime_present(runtime));
  uint64_t count;
  REQUIRE(settle(runtime, display, &count));
  rt_kprintf("[mote] ready lcd=%u touch=%d keys=%d\n", (unsigned)count, !!touch, !!keys);

  unsigned remaining = 0, worst = 0;
  uint64_t first = 0, ui = 0, present = 0;
  rt_tick_t start = 0;
  pocket_mote_stats stats = {0};
  for (;;) {
    int cmd = remaining ? IDLE : atomic_exchange(&pending, IDLE);
    if (cmd == BENCH || cmd == SNAP || cmd == STATUS) {
      const uint16_t *frame = settle(runtime, display, &count);
      REQUIRE(frame);
      if (cmd == SNAP)
        dump(frame);
      else if (cmd == STATUS)
        rt_kprintf("[mote] lcd=%u hash=%08x\n", (unsigned)count, (unsigned)frame_hash(frame));
      else {
        ui = present = worst = 0;
        pocket_sifli_epic_profile_get(epic, NULL, true);
        stats = (pocket_mote_stats){0};
        first = count;
        remaining = FRAMES;
        start = rt_tick_get();
      }
    }
    if (cmd == TAP || cmd == DRAG || cmd == RESET_VIEW)
      input = (probe_input){.command = cmd};
    unsigned before = stats.frames;
    uint32_t a = HAL_DBG_DWT_GetCycles();
    CHECK(pocket_runtime_advance(runtime));
    uint32_t b = HAL_DBG_DWT_GetCycles();
    CHECK(pocket_mote_draw(bridge, runtime, &stats));
    uint32_t c = HAL_DBG_DWT_GetCycles();
    CHECK(pocket_runtime_present(runtime));
    uint32_t d = HAL_DBG_DWT_GetCycles();
    if (before == stats.frames)
      rt_thread_mdelay(16);
    if (remaining) {
      ui += b - a;
      present += d - c;
      if (d - a > worst)
        worst = d - a;
      if (!--remaining) {
        REQUIRE(settle(runtime, display, &count));
        uint32_t elapsed = (rt_tick_get() - start) * 1000u / RT_TICK_PER_SECOND;
        pocket_sifli_epic_profile profile = {.struct_size = sizeof(profile)};
        pocket_sifli_epic_profile_get(epic, &profile, false);
        pocket_sifli_heap_stats heap;
        pocket_sifli_heap_stats_get(&heap);
        rt_kprintf("[mote] epic=%u rejected=%u textures=%u heap=%u peak=%u total=%u\n",
                   (unsigned)profile.transactions, (unsigned)profile.rejected,
                   (unsigned)profile.textures, (unsigned)heap.used, (unsigned)heap.max_used,
                   (unsigned)heap.total);
        rt_kprintf("[mote] frames=%u lcd=%u draws=%u ms=%u MHz=%u\n", FRAMES,
                   (unsigned)(count - first), (unsigned)stats.frames, (unsigned)elapsed, mhz);
        rt_kprintf("[us] ui=%u draw=%u upload=%u present=%u worst=%u\n",
                   (unsigned)(ui / FRAMES / mhz), (unsigned)(stats.draw_cycles / FRAMES / mhz),
                   (unsigned)(stats.upload_cycles / FRAMES / mhz),
                   (unsigned)(present / FRAMES / mhz), worst / mhz);
      }
    }
  }
}
