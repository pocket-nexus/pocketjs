#define _POSIX_C_SOURCE 200112L
/* Host contract runner for the DSi program: the same memory package source,
 * input source, display outputs and QuickJS facade composition as
 * programs/dsi/main.c, on the build machine. The native program is the real one,
 * built with the CPU raster the device uses (software-only), and the guest is the
 * generated Bellard guest. */
#include <pocket_guest_quickjs.h>
#include <pocket_qjs_program.h>
#include "pocket_profile.h"
#include "package_source.h"
#include "display.h"
#include "input_source.h"
#include <assert.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

static size_t live_allocations;

void *pocket_host_alloc(size_t size, size_t alignment) {
  void *p = NULL;
  if (alignment < sizeof(void *)) alignment = sizeof(void *);
  if (posix_memalign(&p, alignment, size ? size : 1)) return NULL;
  live_allocations++;
  return p;
}
void pocket_host_free(void *p, size_t size, size_t alignment) {
  (void)size; (void)alignment;
  if (p) { assert(live_allocations); live_allocations--; free(p); }
}
void *pocket_host_realloc(void *p, size_t old_size, size_t alignment, size_t size) {
  void *next = pocket_host_alloc(size, alignment);
  if (!next) return NULL;
  if (p) memcpy(next, p, old_size < size ? old_size : size);
  pocket_host_free(p, old_size, alignment);
  return next;
}
void pocket_host_panic(const char *s, size_t n) { fwrite(s, 1, n, stderr); abort(); }
void pocket_host_log(int32_t level, const char *s, size_t n) { (void)level; fwrite(s, 1, n, stderr); }

typedef struct { pocket_dsi_input_source *input; struct dsi_display primary, auxiliary; pocket_runtime *runtime; unsigned composed, released; } Composition;

static int32_t compose(void *context, pocket_runtime *runtime) {
  Composition *c = context;
  c->composed++;
  pocket_renderer_id renderer = pocket_runtime_add_renderer(runtime, dsi_renderer_vtable(), NULL);
  if (renderer == POCKET_RENDERER_INVALID ||
      pocket_runtime_add_display(runtime, dsi_display_vtable(), &c->primary, renderer) ||
      pocket_runtime_add_display(runtime, dsi_display_vtable(), &c->auxiliary, renderer) ||
      pocket_runtime_add_input_source(runtime, pocket_dsi_input_source_vtable(), c->input))
    return -1;
  c->runtime = runtime;
  return 0;
}
static void release(void *context) { Composition *c = context; c->released++; c->runtime = NULL; }
static const char *guest_error(void *guest) { return pocket_guest_quickjs_error(guest); }

static void evaluate(JSContext *ctx, const char *code) {
  JSValue value = JS_Eval(ctx, code, strlen(code), "fixture", JS_EVAL_TYPE_GLOBAL);
  if (JS_IsException(value)) {
    JSValue error = JS_GetException(ctx);
    const char *text = JS_ToCString(ctx, error);
    fprintf(stderr, "guest assertion: %s\n", text ? text : "exception");
    JS_FreeCString(ctx, text); JS_FreeValue(ctx, error); abort();
  }
  JS_FreeValue(ctx, value);
}

/* Reads a whole file into memory: the bytes the memory source borrows. */
static unsigned char *read_file(const char *path, size_t *length) {
  FILE *file = fopen(path, "rb");
  assert(file);
  assert(!fseek(file, 0, SEEK_END));
  long size = ftell(file);
  assert(size >= 0 && !fseek(file, 0, SEEK_SET));
  unsigned char *bytes = malloc(size ? (size_t)size : 1);
  assert(bytes);
  assert(fread(bytes, 1, (size_t)size, file) == (size_t)size);
  fclose(file);
  *length = (size_t)size;
  return bytes;
}

static void exercise(const char *path, int valid, int fixture) {
  size_t baseline = live_allocations;
  size_t length = 0;
  unsigned char *bytes = read_file(path, &length);
  pocket_dsi_memory_source source = {.bytes = bytes, .length = length};
  JSRuntime *engine = JS_NewRuntime(); assert(engine);
  JSContext *ctx = JS_NewContext(engine); assert(ctx);
  pocket_guest_quickjs *guest = pocket_guest_quickjs_attach(ctx, POCKET_QJS_CANONICAL); assert(guest);
  pocket_dsi_input_source input = {0};
  /* B and DOWN held: the guest checks the contract buttons CROSS (16384) and DOWN (64). */
  pocket_dsi_input_source_set(&input, pocket_dsi_buttons_from_keys(POCKET_DSI_KEY_B | POCKET_DSI_KEY_DOWN),
    POCKET_DSI_NEUTRAL_AXES, NULL, 0, POCKET_DSI_NEUTRAL_AXES);
  Composition parts = {.input = &input};
  /* The same display roles main.c sets before the program is created. */
  dsi_display_set(&parts.primary, POCKET_DISPLAY_ROLE_PRIMARY, 256, 192, POCKET_DISPLAY_ROLE_PRIMARY);
  dsi_display_set(&parts.auxiliary, POCKET_DISPLAY_ROLE_AUXILIARY, 256, 192, POCKET_DISPLAY_ROLE_AUXILIARY);
  const pocket_qjs_program_host host = {.struct_size = sizeof host,
    .profile = pocket_profile.facts, .profile_hash = pocket_profile.profile_hash,
    .guest = pocket_guest_quickjs_vtable(), .guest_context = guest, .guest_error = guest_error,
    .compose = compose, .release = release, .context = &parts};
  PocketQjsProgram *program = pocket_qjs_program_create_host(&host); assert(program);
  const pocket_profile_display *view = pocket_profile.facts->display;
  int booted = pocket_qjs_program_boot_source(program, pocket_dsi_memory_source_vtable(), &source,
    (int)view->logical[0], (int)view->logical[1], view->raster_density,
    6u*1024u*1024u, 256u*192u*4u*2u);
  if (valid) {
    if (!booted) fprintf(stderr, "boot failed: %s\n", pocket_qjs_program_error(program));
    assert(booted && parts.runtime == pocket_qjs_program_runtime(program));
    assert(!pocket_runtime_tick(parts.runtime)); assert(!pocket_runtime_tick(parts.runtime));
    assert(parts.primary.token && parts.auxiliary.token);
    if (fixture) evaluate(ctx, "if(__turns!==2)throw new Error('frame count');globalThis.saved=ui.createNode");
    printf("file runtime: primary=%llu auxiliary=%llu frames=2\n",
      (unsigned long long)parts.primary.token, (unsigned long long)parts.auxiliary.token);
  } else {
    /* A rejected boot shuts its program down and releases the composition. */
    assert(!booted && pocket_qjs_program_error(program)[0]);
    assert(parts.released == 1 && !pocket_qjs_program_runtime(program));
    assert(!parts.primary.token && !parts.auxiliary.token);
    evaluate(ctx, "if('__turns' in globalThis)throw new Error('rejected package ran guest')");
  }
  pocket_qjs_program_destroy(program);
  assert(parts.released == 1 && !parts.runtime);
  if (valid && fixture)
    evaluate(ctx, "let rejected=false;try{saved(0)}catch(e){rejected=true}if(!rejected||'ui' in globalThis)throw new Error('shutdown lifetime')");
  /* The program borrows the bytes: they stay ours until we free them. */
  assert(bytes && length == source.length);
  pocket_guest_quickjs_destroy(guest);
  JS_FreeContext(ctx); JS_FreeRuntime(engine);
  free(bytes);
  assert(live_allocations == baseline);
}

int main(int argc, char **argv) {
  if (argc == 3 && !strcmp(argv[1], "--smoke")) { exercise(argv[2], 1, 0); return 0; }
  assert(argc == 4);
  for (unsigned i = 0; i < 3; i++) exercise(argv[1], 1, 1);
  exercise(argv[2], 0, 1); exercise(argv[3], 0, 1);
  puts("DSi minimal Runtime through the QuickJS facade: memory boot, generated guest, input, profile rejection, truncation, terminal teardown and zero leaks passed");
  return 0;
}
