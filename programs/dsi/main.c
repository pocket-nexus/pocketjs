/* Nintendo DSi program: the PocketJS runtime on the ARM9, composed through the
 * QuickJS facade. The application bundle comes from the ROM's slot
 * (platforms/dsi/bundle.c). The runtime's CPU output is copied to the top screen
 * after each tick, for the changed rectangle only. The ROM is DSi-only (unit code
 * 0x03): the runtime's code and the bundle need the DSi's second load region and
 * more memory than DS mode has. */
#include <nds.h>
#include <pocket_guest_quickjs.h>
#include <pocket_qjs_program.h>
#include <pocket_runtime.h>
#include <stdio.h>
#include <string.h>
#include "pocket_profile.h"
#include "package_source.h"
#include "bundle.h"
#include "display.h"
#include "input.h"
#include "input_source.h"
#include "present.h"
#include "profile.h"

/* The JavaScript stack, and the heap limit the guest may use. */
#define JS_STACK_BYTES (256u * 1024u)
#define HEAP_LIMIT (6u * 1024u * 1024u)
#define WIDTH 256
#define HEIGHT 192

/* What compose registers on each runtime the facade creates. The runtime's CPU
 * output is the pixel source (its software build adds its own display); these
 * displays are the top and bottom screens' roles, and their renderer owns no
 * pixels. The host reads the changed rectangle from the facade instead. */
typedef struct {
  pocket_dsi_input_source *input;
  struct dsi_display primary, auxiliary;
  pocket_runtime *runtime;
} composition;

static int32_t compose(void *context, pocket_runtime *runtime) {
  composition *c = context;
  pocket_renderer_id renderer = pocket_runtime_add_renderer(runtime, dsi_renderer_vtable(), NULL);
  if (renderer == POCKET_RENDERER_INVALID ||
      pocket_runtime_add_display(runtime, dsi_display_vtable(), &c->primary, renderer) ||
      pocket_runtime_add_display(runtime, dsi_display_vtable(), &c->auxiliary, renderer) ||
      pocket_runtime_add_input_source(runtime, pocket_dsi_input_source_vtable(), c->input))
    return -1;
  c->runtime = runtime;
  return 0;
}

static void release(void *context) { ((composition *)context)->runtime = NULL; }
static const char *guest_error(void *guest) { return pocket_guest_quickjs_error(guest); }

/* The ARM9's user stack is DTCM, about 15 KB, too small for the runtime's boot,
 * so the host runs on a buffer in main RAM. */
static uint8_t host_stack[256 * 1024] __attribute__((aligned(8)));
__attribute__((used, noinline)) int host_main(void);

int main(void) {
  int result;
  uintptr_t top = (uintptr_t)(host_stack + sizeof host_stack);
  __asm__ volatile(
    "mov r4, sp\n\t"
    "mov sp, %1\n\t"
    "bl host_main\n\t"
    "mov sp, r4\n\t"
    "mov %0, r0\n\t"
    : "=r"(result)
    : "r"(top)
    : "r0", "r1", "r2", "r3", "r4", "r12", "lr", "cc", "memory");
  return result;
}

/* A failure is logged to stderr (no console on the DS, so this is for harnesses) and
 * shows a yellow top screen until START. */
/* The application's natives: the generated bindings define install() when the ROM carries
 * them (APP_NATIVE and APP_GEN in the Makefile); without them the guest sees no native. */
__attribute__((weak)) void install(JSContext *ctx) { (void)ctx; }

static void fail(const char *message) {
  fprintf(stderr, "%s\n", message);
  uint16_t *top = bgGetGfxPtr(3);
  for (int i = 0; i < WIDTH * HEIGHT; i++) top[i] = RGB15(31, 31, 0) | BIT(15);
  while (pmMainLoop()) {
    swiWaitForVBlank();
    scanKeys();
    if (keysDown() & KEY_START) break;
  }
}

__attribute__((used, noinline)) int host_main(void) {
  char failure[256] = "DSi graphics initialization failed";
  pocket_dsi_input_source input = {0};
  composition parts = {.input = &input};
  PocketQjsProgram *program = NULL;
  pocket_guest_quickjs *guest = NULL;
  JSRuntime *js_runtime = NULL;
  JSContext *js_context = NULL;
  int result = 1;

  videoSetMode(MODE_5_2D);
  videoSetModeSub(MODE_5_2D);
  vramSetBankA(VRAM_A_MAIN_BG);
  vramSetBankC(VRAM_C_SUB_BG);
  bgInit(3, BgType_Bmp16, BgSize_B16_256x256, 0, 0);
  uint16_t *top = bgGetGfxPtr(3);
  bgInitSub(3, BgType_Bmp16, BgSize_B16_256x256, 0, 0);

  const uint8_t *bundle = NULL;
  size_t bundle_length = 0;
  snprintf(failure, sizeof failure,
    "This ROM has no application bundle. Pack one: bun tools/pocket.ts pack --target dsi");
  if (!pocket_dsi_bundle_view(&bundle, &bundle_length)) goto done;
  pocket_dsi_memory_source source = {.bytes = bundle, .length = bundle_length};

  snprintf(failure, sizeof failure, "DSi Runtime initialization failed");
  js_runtime = JS_NewRuntime();
  if (!js_runtime) goto done;
  JS_SetMaxStackSize(js_runtime, JS_STACK_BYTES);
  JS_SetMemoryLimit(js_runtime, HEAP_LIMIT);
  js_context = JS_NewContext(js_runtime);
  if (!js_context) goto done;
  guest = pocket_guest_quickjs_attach(js_context, POCKET_QJS_CANONICAL);
  if (!guest) goto done;
  install(js_context);

  pocket_dsi_poll_input(&input);
  dsi_display_set(&parts.primary, POCKET_DISPLAY_ROLE_PRIMARY, WIDTH, HEIGHT, POCKET_DISPLAY_ROLE_PRIMARY);
  dsi_display_set(&parts.auxiliary, POCKET_DISPLAY_ROLE_AUXILIARY, WIDTH, HEIGHT, POCKET_DISPLAY_ROLE_AUXILIARY);
  const pocket_qjs_program_host host = {.struct_size = sizeof host,
    .profile = pocket_profile.facts, .profile_hash = pocket_profile.profile_hash,
    .guest = pocket_guest_quickjs_vtable(), .guest_context = guest, .guest_error = guest_error,
    .compose = compose, .release = release, .context = &parts};
  program = pocket_qjs_program_create_host(&host);
  if (!program) goto done;

  snprintf(failure, sizeof failure, "Package admission or guest boot failed");
  const pocket_profile_display *view = pocket_profile.facts->display;
  if (!pocket_qjs_program_boot_source(program, pocket_dsi_memory_source_vtable(), &source,
        (int)view->logical[0], (int)view->logical[1], view->raster_density,
        HEAP_LIMIT, WIDTH * HEIGHT * 4u * 2u)) {
    snprintf(failure, sizeof failure, "%s", pocket_qjs_program_error(program));
    goto done;
  }

  profile_start();
  while (pmMainLoop()) {
    swiWaitForVBlank();
    profile_split(PROFILE_WAIT);
    pocket_dsi_poll_input(&input);
    profile_split(PROFILE_INPUT);
    if (pocket_runtime_tick(parts.runtime)) {
      snprintf(failure, sizeof failure, "Runtime frame failed");
      goto done;
    }
    profile_split(PROFILE_TICK);
    int32_t damage[4] = {0, 0, WIDTH, HEIGHT};
    uint64_t changed = pocket_qjs_program_damage_pixels(program);
    pocket_qjs_program_damage_bounds(program, damage);
    profile_damage((uint32_t)changed);
    const uint8_t *pixels = pocket_qjs_program_render(program);
    profile_split(PROFILE_RENDER);
    if (pixels && changed)
      pocket_dsi_present(top, pixels, pocket_qjs_program_stride(program), WIDTH, HEIGHT, damage);
    profile_split(PROFILE_PRESENT);
    profile_frame(BG_GFX_SUB);
  }
  result = 0;

done:
  if (result && guest && pocket_guest_quickjs_error(guest)[0])
    snprintf(failure, sizeof failure, "%s", pocket_guest_quickjs_error(guest));
  /* The facade ends all guest callbacks before the contexts die. */
  pocket_qjs_program_destroy(program);
  pocket_guest_quickjs_destroy(guest);
  if (js_context) JS_FreeContext(js_context);
  if (js_runtime) JS_FreeRuntime(js_runtime);
  if (result) fail(failure);
  return result;
}
