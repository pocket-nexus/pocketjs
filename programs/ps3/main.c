/* PlayStation 3 PocketJS runtime: RSX hardware GPU backend + closed-loop TCP DevShell. */
#include <pocket_guest_quickjs.h>
#include <pocket_native_program.h>
#include <pocket_qjs_program.h>
#include "pocket_profile.h"
#include "package_source.h"
#include "devshell.h"
#include "input.h"
#include "input_source.h"
#include "rsx_driver.h"
#include "rsx3d.h"
#include "rsx3d_js.h"
#include "spu_engine.h"
#include "ui_vp.h"
#include "ui_fp.h"
#include "pbr3d_vp.h"
#include "pbr3d_fp.h"
#include "sky3d_vp.h"
#include "sky3d_fp.h"
#include "unlit3d_vp.h"
#include "unlit3d_fp.h"
#include "bloom_quad_vp.h"
#include "bloom_extract_fp.h"
#include "bloom_blur_fp.h"
#include "bloom_comp_fp.h"
#include "earth3d_fp.h"
#include "atmo3d_fp.h"
#include "scene3d_vp.h"
#include "scene3d_fp.h"
#include "scene3d_fast_fp.h"
#include "spu_worker_elf.h"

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

static const size_t kHeapLimit = 96u * 1024u * 1024u;
static const size_t kJsStackLimit = 512u * 1024u;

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
  pocket_rsx_renderer *renderer;
  pocket_rsx_display *display;
  pocket_rsx3d *rsx3d;
  pocket_spu *spu;
  pocket_ps3_input input;
  pocket_ps3_input_source input_source;
  pocket_ps3_devshell devshell;
  pocket_ps3_package_source source;
  JSRuntime *js_runtime;
  JSContext *js_context;
  pocket_guest_quickjs *guest;
  PocketQjsProgram *program;
  pocket_runtime *runtime;
  uint32_t view_width;
  uint32_t view_height;
  uint32_t frame;
  uint32_t reloads;
  bool app_running;
  char last_error[512];
  const char *bundle_path;
} ps3_host_state;

static int32_t compose_runtime(void *ctx, pocket_runtime *runtime) {
  ps3_host_state *s = (ps3_host_state *)ctx;
  pocket_renderer_id rid = pocket_runtime_add_renderer(
    runtime, pocket_rsx_renderer_vtable(), s->renderer);
  if (rid == POCKET_RENDERER_INVALID) return -1;
  if (pocket_runtime_add_display(runtime, pocket_rsx_display_vtable(), s->display, rid)) {
    return -1;
  }
  if (pocket_runtime_add_input_source(runtime, pocket_ps3_input_source_vtable(), &s->input_source)) {
    return -1;
  }
  s->runtime = runtime;
  return 0;
}

static void release_runtime(void *ctx) {
  ps3_host_state *s = (ps3_host_state *)ctx;
  s->runtime = NULL;
}

static void teardown_app(ps3_host_state *s) {
  s->app_running = false;
  s->runtime = NULL;
  s->view_width = 0;
  s->view_height = 0;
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
  pocket_rsx_renderer_reset(s->renderer);
  if (s->rsx3d) pocket_rsx3d_reset(s->rsx3d);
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
  if (s->rsx3d && !pocket_rsx3d_js_install(s->js_context, s->rsx3d, s->spu)) {
    snprintf(err_buf, err_cap, "pocket_rsx3d_js_install failed");
    return -1;
  }

  const pocket_qjs_program_host host = {
    .struct_size = sizeof host,
    .profile = pocket_profile.facts,
    .profile_hash = pocket_profile.profile_hash,
    .guest = pocket_guest_quickjs_vtable(),
    .guest_context = s->guest,
    .guest_error = guest_error,
    .compose = compose_runtime,
    .release = release_runtime,
    .context = s,
  };
  s->program = pocket_qjs_program_create_host(&host);
  if (!s->program) {
    snprintf(err_buf, err_cap, "pocket_qjs_program_create_host failed");
    return -1;
  }

  const pocket_profile_display *disp = pocket_profile.facts->display;
  size_t fb_budget = (size_t)disp->physical[0] * (size_t)disp->physical[1] * 4u * 2u;
  if (!pocket_qjs_program_boot_source(
        s->program, pocket_ps3_package_source_vtable(), &s->source,
        (int)pkg.view_width, (int)pkg.view_height, pkg.raster_density,
        kHeapLimit, fb_budget)) {
    const char *msg = pocket_qjs_program_error(s->program);
    if ((!msg || !msg[0]) && s->guest) msg = pocket_guest_quickjs_error(s->guest);
    snprintf(err_buf, err_cap, "Boot failed: %s", (msg && msg[0]) ? msg : "unknown error");
    return -1;
  }

  s->view_width = pkg.view_width;
  s->view_height = pkg.view_height;
  s->frame = 0;
  s->app_running = true;
  s->last_error[0] = '\0';
  ps3_log("Booted RSX bundle (%lu bytes): %ux%u @%ux -> %ux%u",
          (unsigned long)s->source.length,
          (unsigned)pkg.view_width, (unsigned)pkg.view_height, (unsigned)pkg.raster_density,
          (unsigned)pocket_rsx_renderer_tv_width(s->renderer),
          (unsigned)pocket_rsx_renderer_tv_height(s->renderer));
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
    pocket_rsx_display_fill(s->display, 0x007F1D1D);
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
  ps3_log("PocketJS PS3 (RSX) starting (profile=%s)", (const char *)pocket_profile.facts->id);

  sysUtilRegisterCallback(0, sysutil_cb, NULL);
  pocket_ps3_input_init(&state.input);
  pocket_ps3_input_source_init(&state.input_source);

  const pocket_rsx_config gpu_cfg = {
    .vp_data = ui_vp_vpo,
    .vp_size = sizeof ui_vp_vpo,
    .fp_data = ui_fp_fpo,
    .fp_size = sizeof ui_fp_fpo,
    .texture_budget = 48u * 1024u * 1024u,
  };
  state.renderer = pocket_rsx_renderer_create(&gpu_cfg);
  if (!state.renderer) {
    ps3_log("ERROR: RSX GPU renderer init failed");
    pocket_ps3_input_shutdown();
    return 1;
  }
  const pocket_profile_display *disp = pocket_profile.facts->display;
  state.display = pocket_rsx_display_create(
    state.renderer, POCKET_DISPLAY_ROLE_PRIMARY, disp->physical[0], disp->physical[1]);
  if (!state.display) {
    ps3_log("ERROR: RSX display init failed");
    pocket_rsx_renderer_destroy(state.renderer);
    pocket_ps3_input_shutdown();
    return 1;
  }
  const pocket_rsx3d_shaders rsx3d_cfg = {
    .pbr_vp = pbr3d_vp_vpo,                   .pbr_vp_size = sizeof pbr3d_vp_vpo,
    .pbr_fp = pbr3d_fp_fpo,                   .pbr_fp_size = sizeof pbr3d_fp_fpo,
    .sky_vp = sky3d_vp_vpo,                   .sky_vp_size = sizeof sky3d_vp_vpo,
    .sky_fp = sky3d_fp_fpo,                   .sky_fp_size = sizeof sky3d_fp_fpo,
    .unlit_vp = unlit3d_vp_vpo,               .unlit_vp_size = sizeof unlit3d_vp_vpo,
    .unlit_fp = unlit3d_fp_fpo,               .unlit_fp_size = sizeof unlit3d_fp_fpo,
    .bloom_vp = bloom_quad_vp_vpo,            .bloom_vp_size = sizeof bloom_quad_vp_vpo,
    .bloom_extract_fp = bloom_extract_fp_fpo, .bloom_extract_fp_size = sizeof bloom_extract_fp_fpo,
    .bloom_blur_fp = bloom_blur_fp_fpo,       .bloom_blur_fp_size = sizeof bloom_blur_fp_fpo,
    .bloom_comp_fp = bloom_comp_fp_fpo,       .bloom_comp_fp_size = sizeof bloom_comp_fp_fpo,
    .earth_fp = earth3d_fp_fpo,               .earth_fp_size = sizeof earth3d_fp_fpo,
    .atmo_fp = atmo3d_fp_fpo,                 .atmo_fp_size = sizeof atmo3d_fp_fpo,
    .scene_vp = scene3d_vp_vpo,               .scene_vp_size = sizeof scene3d_vp_vpo,
    .scene_fp = scene3d_fp_fpo,               .scene_fp_size = sizeof scene3d_fp_fpo,
    .scene_fast_fp = scene3d_fast_fp_fpo,     .scene_fast_fp_size = sizeof scene3d_fast_fp_fpo,
  };
  state.rsx3d = pocket_rsx3d_create(&rsx3d_cfg);
  if (state.rsx3d) {
    pocket_rsx_renderer_set_scene_callback(state.renderer, pocket_rsx3d_execute_pass, state.rsx3d);
    ps3_log("RSX 3D PBR engine ready (Z24S8 + NV40 PBR/Sky/Points/Mirror/Bloom)");
  } else {
    ps3_log("Warning: RSX 3D engine init failed; continuing in 2D UI mode");
  }
  state.spu = pocket_spu_create(spu_worker_elf, sizeof spu_worker_elf);
  if (state.spu) {
    PocketSpuStats spu_st;
    pocket_spu_get_stats(state.spu, &spu_st);
    ps3_log("Cell SPU compute pool ready (%u hardware SPUs active)", (unsigned)spu_st.active_spus);
  } else {
    ps3_log("Warning: Cell SPU pool init failed; continuing on PPU/RSX");
  }

  ps3_log("RSX GPU ready: TV %ux%u (profile panel %ux%u @%ux)",
          (unsigned)pocket_rsx_renderer_tv_width(state.renderer),
          (unsigned)pocket_rsx_renderer_tv_height(state.renderer),
          (unsigned)disp->physical[0], (unsigned)disp->physical[1],
          (unsigned)disp->raster_density);

  if (pocket_ps3_devshell_init(&state.devshell, POCKET_PS3_DEVSHELL_PORT) == 0) {
    ps3_log("DevShell listening on TCP port %u", (unsigned)POCKET_PS3_DEVSHELL_PORT);
  } else {
    ps3_log("Warning: DevShell TCP listener failed to start");
  }

  if (boot_from_file(&state, state.bundle_path) != 0) {
    pocket_rsx_display_fill(state.display, 0x001E293B);
  }

  const pocket_ps3_devshell_callbacks callbacks = {
    .on_reload = handle_reload,
    .on_exit = handle_exit,
    .ctx = &state,
  };

  while (g_running) {
    const uint8_t *shot_pixels = NULL;
    uint32_t shot_w = 0, shot_h = 0, shot_stride = 0;
    pocket_rsx_display_front_buffer(state.display, &shot_pixels, &shot_w, &shot_h, &shot_stride);

    const pocket_ps3_devshell_state ds = {
      .tv_width = pocket_rsx_renderer_tv_width(state.renderer),
      .tv_height = pocket_rsx_renderer_tv_height(state.renderer),
      .view_width = state.view_width,
      .view_height = state.view_height,
      .shot_width = shot_w,
      .shot_height = shot_h,
      .shot_stride = shot_stride,
      .frame = state.frame,
      .reloads = state.reloads,
      .vertices = pocket_rsx_renderer_vertices(state.renderer),
      .commands = pocket_rsx_renderer_commands(state.renderer),
      .bundle_bytes = state.source.length,
      .app_running = state.app_running,
      .pixels_argb = true,
      .profile_id = (const char *)pocket_profile.facts->id,
      .last_error = state.last_error,
      .last_pixels = shot_pixels,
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
    pocket_ps3_input_source_set(&state.input_source, &frame);

    if (state.app_running && state.runtime) {
      int32_t rc = pocket_runtime_tick(state.runtime);
      if (rc != POCKET_STATUS_OK) {
        const char *gerr = state.guest ? pocket_guest_quickjs_error(state.guest) : "";
        snprintf(state.last_error, sizeof state.last_error,
                 "RSX tick failed (code=%d): %s", (int)rc, (gerr && gerr[0]) ? gerr : "runtime error");
        ps3_log("ERROR: %s", state.last_error);
        teardown_app(&state);
        pocket_rsx_display_fill(state.display, 0x007F1D1D);
        continue;
      }

      if (state.frame == 0 || state.frame == 60) {
        ps3_log("Rendered RSX frame %u (%u verts, %u cmds, %ux%u -> %ux%u)",
                (unsigned)state.frame,
                (unsigned)pocket_rsx_renderer_vertices(state.renderer),
                (unsigned)pocket_rsx_renderer_commands(state.renderer),
                (unsigned)state.view_width, (unsigned)state.view_height,
                (unsigned)pocket_rsx_renderer_tv_width(state.renderer),
                (unsigned)pocket_rsx_renderer_tv_height(state.renderer));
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
  pocket_rsx_renderer_set_scene_callback(state.renderer, NULL, NULL);
  if (state.spu) pocket_spu_destroy(state.spu);
  if (state.rsx3d) pocket_rsx3d_destroy(state.rsx3d);
  pocket_rsx_renderer_destroy(state.renderer);
  pocket_ps3_input_shutdown();
  return 0;
}
