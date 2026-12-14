// @pocketjs/framework/diorama/host — the guest-side pump of a diorama tape
// (framework/src/diorama/diorama.ts). A guest build calls `connectDiorama()`
// once at mount; a native AOT program uses `pocket_diorama::pump` instead.
//
// The pump runs with the service pumps at the start of every frame, before
// frame hooks and model tasks: it binds image names the application added
// since the last frame (`image` records with the handles `<Image src>` uses),
// sends the tape in one `physicsApply` crossing, and appends the engine's
// events to the inbox. A frame without records or events costs the
// `physicsEvents` crossing only.

import { PHYSICS_CMD } from "../../../contracts/spec/physics.ts";
import { DIORAMA_OP } from "../../../contracts/spec/diorama.ts";
import { getOps } from "../host.ts";
import { resolveTexture } from "../native-tree.ts";
import { registerServicePump } from "../services.ts";
import * as dio from "./diorama.ts";

let stop: (() => void) | null = null;
let bound = 0;

/** Send the pending tape now (the pump also does it every frame). */
export function flushDiorama(): void {
  const ops = getOps();
  if (!ops.physicsApply) return;
  if (dio.tape.length === 0 && bound >= dio.images.length) return;
  const words: number[] = [0, PHYSICS_CMD.tape, 0];
  for (; bound < dio.images.length; bound++) {
    words.push(DIORAMA_OP.image, 2, bound, resolveTexture(dio.images[bound]!) ?? -1);
  }
  for (const value of dio.tape) words.push(value);
  dio.tape.length = 0;
  // A Uint8Array view: the ESP-IDF binding profile admits no other byte form.
  ops.physicsApply(new Uint8Array(new Float64Array(words).buffer));
}

function pump(): void {
  flushDiorama();
  const events = getOps().physicsEvents?.();
  if (events && events.byteLength) {
    for (const value of new Float64Array(events)) dio.inbox.push(value);
  }
}

/** Start the pump; returns the function that stops it. Requires the
 *  `ui.physics` feature. */
export function connectDiorama(): () => void {
  if (stop) return stop;
  const ops = getOps();
  if (!ops.physicsApply || !ops.physicsEvents) {
    throw new Error("PocketJS: the diorama needs ui.physics; list it in app.features and build for a host that provides it");
  }
  const unregister = registerServicePump(pump);
  stop = () => {
    unregister();
    stop = null;
  };
  return stop;
}
