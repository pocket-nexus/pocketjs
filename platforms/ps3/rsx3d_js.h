#pragma once
#include "rsx3d.h"
#include "spu_engine.h"
#include <quickjs.h>
#include <stdbool.h>

/* Install globalThis.__rsx3d native bindings (RSX 3D + 6-SPU Cell compute) on a
 * freshly created JSContext. Must be called before booting the guest bundle. */
bool pocket_rsx3d_js_install(JSContext *ctx, pocket_rsx3d *engine, pocket_spu *spu);
