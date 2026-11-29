// Public host/tooling SDK for external benchmarks (such as AX333) and
// third-party UI framework adapters building on PocketJS's native tree,
// Tailwind compiler, font baker, deterministic WASM simulator, and PSP packer.
//
// Host/Node/Bun-side module only (not guest runtime code).

import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** Absolute root directory of the installed `@pocketjs/framework` package. */
export const POCKETJS_ROOT = resolve(fileURLToPath(new URL("../..", import.meta.url)));

// Compiler: Tailwind styles, baked font atlases, .pak archive format
export { compileClasses, generateStylesModule } from "../compiler/tailwind.ts";
export { bakeAtlases } from "../compiler/bake-font.ts";
export { appFontFaces } from "../compiler/font-config.ts";
export { KEY_STYLES, keyFont, pack, unpack, type PakBlob } from "../compiler/pak.ts";
export { resolveAppPlan } from "../compiler/app-plan.ts";

// Deterministic WASM simulator & virtual clock / touch packing
export { createWasmUi } from "../../platforms/web/wasm-ops.js";
export { normalizeHz, TICKS_PER_SECOND } from "./clock.ts";
export { createTouchHitFacts, __packTouch } from "./touch.ts";
export { treeHasText, fnv1a, type SimViewportOptions } from "../../programs/sim/sim.ts";

// Native host contracts, profiles, and PSP `.pkb` bundle encoding
export { BTN, ENUMS, PROP, SCREEN_H, SCREEN_W } from "../../contracts/spec/spec.ts";
export { BUTTON_GLYPHS, PORTABLE_MODALITY } from "../../contracts/spec/modality.ts";
export { encodeBundle } from "../../contracts/spec/bundle.ts";
export { POCKET_PROFILES } from "../../hosts/index.ts";
export { makeBundle } from "../../tools/bundle.ts";
export { profileRegistry } from "../../tools/profile-resolver.ts";
