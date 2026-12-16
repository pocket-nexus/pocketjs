#include "pocket/mote_quickjs.h"
#include "mote_asset.h"
#include <quickjs.h>
#include <math.h>
#include <string.h>

typedef struct layer {
  struct layer *next;
  int32_t handle;
  float phase, pitch, yaw;
  bool dirty;
  mote_asset asset;
  size_t length;
  uint8_t data[];
} layer;

struct pocket_mote {
  JSContext *ctx;
  uint32_t (*millis)(void);
  uint32_t (*cycles)(void);
  layer *layers;
  uint16_t pixels[SCREEN * SCREEN];
};

static layer **lookup(pocket_mote *host, int32_t id) {
  layer **slot = &host->layers;
  while (*slot && (*slot)->handle != id)
    slot = &(*slot)->next;
  return slot;
}

static void release_layer(layer **slot) {
  layer *old = *slot;
  *slot = old->next;
  pocket_host_free(old, sizeof(*old) + old->length, _Alignof(layer));
}

static JSValue open_layer(JSContext *ctx, JSValueConst self, int argc, JSValueConst *args) {
  (void)self;
  int32_t id;
  pocket_mote *host = JS_GetContextOpaque(ctx);
  if (!host || argc != 2 || JS_ToInt32(ctx, &id, args[0]) || id < 0 || *lookup(host, id))
    return JS_ThrowTypeError(ctx, "Invalid or duplicate Mote handle");
  size_t n;
  const uint8_t *data = JS_GetArrayBuffer(ctx, &n, args[1]);
  if (!data)
    return JS_EXCEPTION;
  if (n > 128 * 1024)
    return JS_ThrowRangeError(ctx, "Mote asset exceeds the scene budget");
  layer *l = pocket_host_alloc(sizeof(*l) + n, _Alignof(layer));
  if (!l)
    return JS_ThrowOutOfMemory(ctx);
  *l = (layer){.next = host->layers, .handle = id, .dirty = true, .length = n};
  /* The JS buffer can be detached or modified after the callback. */
  memcpy(l->data, data, n);
  if (!mote_open(&l->asset, l->data, n)) {
    pocket_host_free(l, sizeof(*l) + n, _Alignof(layer));
    return JS_ThrowTypeError(ctx, "Invalid .mote asset");
  }
  host->layers = l;
  return JS_UNDEFINED;
}

static JSValue pose_layer(JSContext *ctx, JSValueConst self, int argc, JSValueConst *args) {
  (void)self;
  pocket_mote *host = JS_GetContextOpaque(ctx);
  int32_t id;
  double phase, pitch, yaw;
  if (!host || argc != 4 || JS_ToInt32(ctx, &id, args[0]) || JS_ToFloat64(ctx, &phase, args[1]) ||
      JS_ToFloat64(ctx, &pitch, args[2]) || JS_ToFloat64(ctx, &yaw, args[3]) || !isfinite(phase) ||
      phase < 0 || phase > 1 || !isfinite((float)pitch) || !isfinite((float)yaw))
    return JS_ThrowTypeError(ctx, "Invalid Mote pose");
  layer *l = *lookup(host, id);
  if (!l)
    return JS_ThrowTypeError(ctx, "Mote canvas was released");
  if (l->asset.scene.key_count == 1)
    phase = 0;
  l->dirty |= l->phase != (float)phase || l->pitch != (float)pitch || l->yaw != (float)yaw;
  l->phase = (float)phase;
  l->pitch = (float)pitch;
  l->yaw = (float)yaw;
  return JS_UNDEFINED;
}

static JSValue close_layer(JSContext *ctx, JSValueConst self, int argc, JSValueConst *args) {
  (void)self;
  int32_t id;
  pocket_mote *host = JS_GetContextOpaque(ctx);
  if (!host || argc != 1 || JS_ToInt32(ctx, &id, args[0]))
    return JS_ThrowTypeError(ctx, "Invalid Mote handle");
  layer **slot = lookup(host, id);
  if (*slot)
    release_layer(slot);
  return JS_UNDEFINED;
}

static JSValue clock_ms(JSContext *ctx, JSValueConst self, int argc, JSValueConst *args) {
  (void)self;
  (void)argc;
  (void)args;
  pocket_mote *host = JS_GetContextOpaque(ctx);
  return host ? JS_NewUint32(ctx, host->millis()) : JS_ThrowTypeError(ctx, "Mote detached");
}

pocket_mote *pocket_mote_attach(JSContext *ctx, uint32_t (*millis)(void),
                                uint32_t (*cycles)(void)) {
  if (!ctx || !millis || !cycles || JS_GetContextOpaque(ctx))
    return NULL;
  pocket_mote *host = pocket_host_alloc(sizeof(*host), _Alignof(pocket_mote));
  if (!host)
    return NULL;
  host->ctx = ctx;
  host->millis = millis;
  host->cycles = cycles;
  host->layers = NULL;
  JSValue global = JS_GetGlobalObject(ctx);
  JSValue api = JS_NewObject(ctx);
  if (JS_IsException(api) || JS_SetPropertyStr(ctx, api, "size", JS_NewInt32(ctx, SCREEN)) < 0 ||
      JS_SetPropertyStr(ctx, api, "now", JS_NewCFunction(ctx, clock_ms, "now", 0)) < 0 ||
      JS_SetPropertyStr(ctx, api, "open", JS_NewCFunction(ctx, open_layer, "open", 2)) < 0 ||
      JS_SetPropertyStr(ctx, api, "pose", JS_NewCFunction(ctx, pose_layer, "pose", 4)) < 0 ||
      JS_SetPropertyStr(ctx, api, "close", JS_NewCFunction(ctx, close_layer, "close", 1)) < 0 ||
      JS_SetPropertyStr(ctx, global, "__pocketMote", JS_DupValue(ctx, api)) < 0) {
    pocket_host_free(host, sizeof(*host), _Alignof(pocket_mote));
    host = NULL;
  }
  JS_FreeValue(ctx, api);
  JS_FreeValue(ctx, global);
  JS_SetContextOpaque(ctx, host);
  return host;
}

int32_t pocket_mote_draw(pocket_mote *host, pocket_runtime *runtime, pocket_mote_stats *out) {
  if (!host || !runtime)
    return POCKET_STATUS_INVALID;
  for (layer *l = host->layers; l; l = l->next) {
    if (!l->dirty)
      continue;
    uint32_t start = host->cycles();
    mote_draw(&l->asset, l->phase, l->pitch, l->yaw, true, host->pixels);
    uint32_t upload = host->cycles();
    int32_t status =
        pocket_runtime_update_texture(runtime, l->handle, 0, 0, SCREEN, SCREEN,
                                      (const uint8_t *)host->pixels, sizeof(host->pixels));
    if (status != POCKET_STATUS_OK)
      return status;
    if (out) {
      out->frames++;
      out->draw_cycles += upload - start;
      out->upload_cycles += host->cycles() - upload;
    }
    l->dirty = false;
  }
  return POCKET_STATUS_OK;
}

void pocket_mote_destroy(pocket_mote *host) {
  if (!host)
    return;
  JS_SetContextOpaque(host->ctx, NULL);
  while (host->layers)
    release_layer(&host->layers);
  pocket_host_free(host, sizeof(*host), _Alignof(pocket_mote));
}
