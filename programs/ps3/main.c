/* PlayStation 3 PocketJS runtime + closed-loop TCP hot-reload debug shell. */
#include <pocket_guest_quickjs.h>
#include <pocket_native_program.h>
#include <pocket_qjs_program.h>
#include "pocket_profile.h"
#include "package_source.h"
#include "devshell.h"
#include "display.h"
#include "input.h"

#include <sys/process.h>
#include <sysutil/sysutil.h>
#include <stdarg.h>
#include <stdbool.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

/* PS3 LV2 caps sys_process_param main thread stack at 1 MiB (0x100000). */
SYS_PROCESS_PARAM(1001, 0x100000);

#define POCKET_PS3_LOG_PATH       "/dev_hdd0/tmp/pocketjs.log"
#define POCKET_PS3_DEFAULT_BUNDLE "/dev_hdd0/game/POCKETJS1/USRDIR/app.pkb"

static const size_t kHeapLimit = 64u * 1024u * 1024u;
static const size_t kJsStackLimit = 256u * 1024u;

static volatile bool g_running = true;

static void ps3_log(const char *fmt, ...) {
  FILE *fp = fopen(POCKET_PS3_LOG_PATH, "a");
  if (!fp) return;
  va_list ap;
  va_start(ap, fmt);
  vfprintf(fp, fmt, ap);
  va_end(ap);
  fputc('\n', fp);
  fflush(fp);
  fclose(fp);
}

static void sysutil_cb(u64 status, u64 param, void *userdata) {
  (void)param;
  (void)userdata;
  if (status == SYSUTIL_EXIT_GAME) {
    ps3_log("SYSUTIL_EXIT_GAME received");
    g_running = false;
  }
}

static const char *guest_error(void *guest) {
  return pocket_guest_quickjs_error(guest);
}

static void on_js_log(void *ctx, pocket_qjs_log_level level, const uint8_t *msg, size_t len) {
  (void)ctx;
  ps3_log("[JS:%d] %.*s", (int)level, (int)len, msg ? (const char *)msg : "");
}

typedef struct {
  pocket_ps3_display display;
  pocket_ps3_input input;
  pocket_ps3_devshell devshell;
  pocket_ps3_package_source source;
  JSRuntime *js_runtime;
  JSContext *js_context;
  pocket_guest_quickjs *guest;
  PocketQjsProgram *program;
  const uint8_t *last_pixels;
  uint32_t view_width;
  uint32_t view_height;
  uint32_t stride;
  uint32_t frame;
  uint32_t reloads;
  bool app_running;
  char last_error[512];
  const char *bundle_path;
} ps3_host_state;

static void teardown_app(ps3_host_state *s) {
  s->app_running = false;
  s->last_pixels = NULL;
  s->view_width = 0;
  s->view_height = 0;
  s->stride = 0;
  if (s->program) {
    pocket_qjs_program_destroy(s->program);
    s->program = NULL;
  }
  if (s->guest) {
    pocket_guest_quickjs_destroy(s->guest);
    s->guest = NULL;
  }
  if (s->js_context) {
    JS_FreeContext(s->js_context);
    s->js_context = NULL;
  }
  if (s->js_runtime) {
    JS_FreeRuntime(s->js_runtime);
    s->js_runtime = NULL;
  }
  pocket_ps3_package_source_close(&s->source);
}

static int boot_current_source(ps3_host_state *s, char *err_buf, size_t err_cap) {
  PocketNativePackage pkg = {0};
  int32_t open_status = pocket_native_package_open_source(
    pocket_ps3_package_source_vtable(), &s->source,
    pocket_profile.facts, POCKETJS_HOST_ABI, pocket_profile.profile_hash, &pkg);
  if (open_status != POCKET_PACKAGE_OPEN_OK) {
    snprintf(err_buf, err_cap, "Package admission failed (code=%d)", (int)open_status);
    return -1;
  }

  s->js_runtime = JS_NewRuntime();
  if (!s->js_runtime) {
    snprintf(err_buf, err_cap, "JS_NewRuntime failed");
    return -1;
  }
  JS_SetMaxStackSize(s->js_runtime, kJsStackLimit);
  JS_SetMemoryLimit(s->js_runtime, kHeapLimit);

  s->js_context = JS_NewContext(s->js_runtime);
  if (!s->js_context) {
    snprintf(err_buf, err_cap, "JS_NewContext failed");
    return -1;
  }

  s->guest = pocket_guest_quickjs_attach(s->js_context, POCKET_QJS_CANONICAL);
  if (!s->guest) {
    snprintf(err_buf, err_cap, "pocket_guest_quickjs_attach failed");
    return -1;
  }
  pocket_guest_quickjs_set_log_hook(s->guest, on_js_log, NULL);

  const pocket_qjs_program_host host = {
    .struct_size = sizeof host,
    .profile = pocket_profile.facts,
    .profile_hash = pocket_profile.profile_hash,
    .guest = pocket_guest_quickjs_vtable(),
    .guest_context = s->guest,
    .guest_error = guest_error,
  };
  s->program = pocket_qjs_program_create_host(&host);
  if (!s->program) {
    snprintf(err_buf, err_cap, "pocket_qjs_program_create_host failed");
    return -1;
  }

  size_t fb_budget = (size_t)pkg.view_width * (size_t)pkg.view_height * 4u * 2u;
  if (!pocket_qjs_program_boot_source(
        s->program, pocket_ps3_package_source_vtable(), &s->source,
        (int)pkg.view_width, (int)pkg.view_height, pkg.raster_density,
        kHeapLimit, fb_budget)) {
    const char *msg = pocket_qjs_program_error(s->program);
    if ((!msg || !msg[0]) && s->guest) msg = pocket_guest_quickjs_error(s->guest);
    snprintf(err_buf, err_cap, "Boot failed: %s", (msg && msg[0]) ? msg : "unknown error");
    return -1;
  }

  s->view_width = pocket_qjs_program_width(s->program);
  s->view_height = pocket_qjs_program_height(s->program);
  s->stride = pocket_qjs_program_stride(s->program);
  s->frame = 0;
  s->app_running = true;
  s->last_error[0] = '\0';
  ps3_log("Booted bundle (%lu bytes): %ux%u (stride=%u)",
          (unsigned long)s->source.length,
          (unsigned)s->view_width, (unsigned)s->view_height, (unsigned)s->stride);
  return 0;
}

static int boot_from_file(ps3_host_state *s, const char *path) {
  teardown_app(s);
  if (pocket_ps3_package_source_open_file(&s->source, path) != POCKET_STATUS_OK) {
    snprintf(s->last_error, sizeof s->last_error, "Waiting for bundle (%s not found)", path);
    ps3_log("%s", s->last_error);
    return -1;
  }
  char err[256] = {0};
  if (boot_current_source(s, err, sizeof err) != 0) {
    snprintf(s->last_error, sizeof s->last_error, "%s", err);
    ps3_log("ERROR: %s", s->last_error);
    teardown_app(s);
    return -1;
  }
  return 0;
}

static int handle_reload(void *ctx, uint8_t *bytes, size_t length, bool persist,
                         char *err_buf, size_t err_cap) {
  ps3_host_state *s = (ps3_host_state *)ctx;
  teardown_app(s);

  if (persist && s->bundle_path) {
    FILE *fp = fopen(s->bundle_path, "wb");
    if (fp) {
      fwrite(bytes, 1, length, fp);
      fflush(fp);
      fclose(fp);
    }
  }

  if (pocket_ps3_package_source_open_memory(&s->source, bytes, length) != POCKET_STATUS_OK) {
    free(bytes);
    snprintf(err_buf, err_cap, "failed to open memory bundle");
    snprintf(s->last_error, sizeof s->last_error, "%s", err_buf);
    return -1;
  }

  if (boot_current_source(s, err_buf, err_cap) != 0) {
    snprintf(s->last_error, sizeof s->last_error, "%s", err_buf);
    ps3_log("RELOAD ERROR: %s", s->last_error);
    teardown_app(s);
    pocket_ps3_display_fill(&s->display, 0x007F1D1D);
    return -1;
  }

  s->reloads++;
  ps3_log("Hot-reload #%u succeeded (%lu bytes)", (unsigned)s->reloads, (unsigned long)length);
  return 0;
}

static void handle_exit(void *ctx) {
  (void)ctx;
  ps3_log("EXIT requested via devshell");
  g_running = false;
}

int main(int argc, char **argv) {
  ps3_host_state state;
  memset(&state, 0, sizeof state);
  state.bundle_path = (argc > 1 && argv[1] && argv[1][0]) ? argv[1] : POCKET_PS3_DEFAULT_BUNDLE;

  remove(POCKET_PS3_LOG_PATH);
  ps3_log("PocketJS PS3 starting (profile=%s)", pocket_profile.facts->id);

  sysUtilRegisterCallback(0, sysutil_cb, NULL);
  pocket_ps3_input_init(&state.input);

  if (pocket_ps3_display_init(&state.display) != 0) {
    ps3_log("ERROR: RSX display init failed");
    pocket_ps3_input_shutdown();
    return 1;
  }
  ps3_log("RSX display ready: %ux%u", (unsigned)state.display.width, (unsigned)state.display.height);

  if (pocket_ps3_devshell_init(&state.devshell, POCKET_PS3_DEVSHELL_PORT) == 0) {
    ps3_log("DevShell listening on TCP port %u", (unsigned)POCKET_PS3_DEVSHELL_PORT);
  } else {
    ps3_log("Warning: DevShell TCP listener failed to start");
  }

  if (boot_from_file(&state, state.bundle_path) != 0) {
    /* Stay alive in DevShell standby (slate blue) so `ps3-dev push` can hot-load a bundle. */
    pocket_ps3_display_fill(&state.display, 0x001E293B);
  }

  const pocket_ps3_devshell_callbacks callbacks = {
    .on_reload = handle_reload,
    .on_exit = handle_exit,
    .ctx = &state,
  };

  while (g_running) {
    const pocket_ps3_devshell_state ds = {
      .tv_width = state.display.width,
      .tv_height = state.display.height,
      .view_width = state.view_width,
      .view_height = state.view_height,
      .stride = state.stride,
      .frame = state.frame,
      .reloads = state.reloads,
      .bundle_bytes = state.source.length,
      .app_running = state.app_running,
      .profile_id = (const char *)pocket_profile.facts->id,
      .last_error = state.last_error,
      .last_pixels = state.last_pixels,
    };
    pocket_ps3_devshell_poll(&state.devshell, &ds, &callbacks);
    if (!g_running) break;

    pocket_input_frame frame;
    pocket_ps3_input_poll(&state.input, &frame);
    if (state.frame > 30 && state.input.exit_combo) {
      ps3_log("Exit combo (L1+R1+START) pressed at frame %u", (unsigned)state.frame);
      break;
    }
    pocket_ps3_devshell_consume_input(&state.devshell, &frame);

    if (state.app_running && state.program) {
      if (!pocket_qjs_program_advance(state.program, &frame, 1)) {
        snprintf(state.last_error, sizeof state.last_error,
                 "Advance failed: %s", pocket_qjs_program_error(state.program));
        ps3_log("ERROR: %s", state.last_error);
        teardown_app(&state);
        pocket_ps3_display_fill(&state.display, 0x007F1D1D);
        continue;
      }

      const uint8_t *pixels = pocket_qjs_program_render(state.program);
      if (!pixels) {
        snprintf(state.last_error, sizeof state.last_error,
                 "Render failed: %s", pocket_qjs_program_error(state.program));
        ps3_log("ERROR: %s", state.last_error);
        teardown_app(&state);
        pocket_ps3_display_fill(&state.display, 0x007F1D1D);
        continue;
      }

      state.last_pixels = pixels;
      pocket_ps3_display_present(
        &state.display, pixels,
        state.view_width, state.view_height, state.stride);

      if (state.frame == 0 || state.frame == 60) {
        ps3_log("Rendered frame %u (%ux%u -> %ux%u)",
                (unsigned)state.frame,
                (unsigned)state.view_width, (unsigned)state.view_height,
                (unsigned)state.display.width, (unsigned)state.display.height);
      }
      state.frame++;
    } else {
      usleep(16666);
    }

    sysUtilCheckCallback();
  }

  ps3_log("Exiting cleanly (reloads=%u, frames=%u)",
          (unsigned)state.reloads, (unsigned)state.frame);
  teardown_app(&state);
  pocket_ps3_devshell_shutdown(&state.devshell);
  pocket_ps3_display_shutdown(&state.display);
  pocket_ps3_input_shutdown();
  return 0;
}
