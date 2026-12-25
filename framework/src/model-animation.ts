import { animate as nativeAnimate, animationClass, installSlotAnimation, jump as nativeJump, type AnimateOptions } from "./anim.ts";
import { awaitable, taskTime } from "./guest-tasks.ts";
import { getOps } from "./host.ts";
import { deliverModelResult, queueModelCommand, registerModelCommandHandler, type RequestId } from "./model-tasks.ts";
import type { PropName } from "../../contracts/spec/spec.ts";
import type { NodeSlot } from "./model-node-ref.ts";
export { createNodeRef, type NodeSlot } from "./model-node-ref.ts";
export type ModelAnimationResult = "ended" | "replaced" | "dropped";
const pending = new Map<number, (result: ModelAnimationResult) => void>();

export function installModelAnimationCommands(): void { registerModelCommandHandler((region, op, args, request) => {
  if (op === "log") { console.log(...args); return; }
  if (op !== "animate" && op !== "jump") throw new Error(`Unknown model command ${op}`);
  const slot = region.refs.get(String(args[0])) as NodeSlot | undefined;
  const node = slot?.current;
  if (!node) { if (request) deliverModelResult(request, "dropped"); return; }
  if (op === "jump") { nativeJump(node, args[1] as PropName, args[2] as number); return; }
  if (request && !getOps().takeAnimationCompletions) throw new Error("Host lacks model animation completions; rebuild the host with Model AOT support");
  const id = nativeAnimate(node, args[1] as PropName, args[2] as number, args[3] as AnimateOptions | undefined);
  if (request) {
    if (id < 0) deliverModelResult(request, "dropped");
    else pending.set(id, result => deliverModelResult(request, result));
    return () => { pending.delete(id); };
  }
}); }
installModelAnimationCommands();

// animate() and jump() on a node slot, called by a model the guest runs as
// written: the slot's node exists once the view update has run.
installSlotAnimation({
  animate(slot, prop, to, opts) {
    let result: ModelAnimationResult | undefined, end = Infinity;
    queueModelCommand(() => {
      const id = slot.current ? nativeAnimate(slot.current, prop, to, opts) : -1;
      if (id < 0) result = "dropped";
      else if (animationClass === "still") result = "ended";
      else if (getOps().takeAnimationCompletions) pending.set(id, value => { result = value; });
      // A host that reports no completions: the animation's own duration.
      else end = taskTime() + (opts?.delay ?? 0) + (opts?.dur ?? 200);
    });
    return awaitable({ kind: "until", predicate: () => result !== undefined || taskTime() >= end, value: () => result ?? "ended" });
  },
  jump(slot, prop, value) { queueModelCommand(() => { if (slot.current) nativeJump(slot.current, prop, value); }); },
});

/** Called once at the input boundary, before readiness is frozen. */
export function pollModelAnimations(): void {
  if (!pending.size) return;
  const raw = getOps().takeAnimationCompletions?.();
  if (!raw) return;
  const completions = JSON.parse(raw) as [number, number][];
  for (const [id, reason] of completions) {
    const finish = pending.get(id);
    if (!finish) continue;
    pending.delete(id);
    finish(reason === 0 ? "ended" : reason === 1 ? "replaced" : "dropped");
  }
}
