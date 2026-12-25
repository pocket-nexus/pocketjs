import { createEffect as stockEffect, createMemo as stockMemo, createRoot, createSignal as stockSignal, getOwner, on as stockOn, onCleanup, runWithOwner, type Accessor, type Setter } from "solid-js";
import { ModelRegion, registerModelRegion } from "./model-reactive.ts";
import { registerModelLifecycle } from "./lifecycle-solid-aot.ts";
import { taskScope } from "./guest-tasks.ts";
export function createModelRegion(development = true, recursionLimit = 256): ModelRegion {
  const region = registerModelRegion(new ModelRegion(<T>(seed: T): [() => T, (value: T) => void] => {
    const [read, set] = stockSignal(seed, { equals: false });
    return [read, (value: T) => { set(() => value); }];
  }, development, recursionLimit));
  const dispose = registerModelLifecycle(region, !getOwner());
  if (getOwner()) onCleanup(dispose);
  return region;
}
/** A guest build runs a Solid model as written, on Solid's own signals, memos
 *  and effects. MicroTS analyzes the same calls and registers their
 *  dependency sets instead. */
export function createSignal<T>(value: T): [Accessor<T>, Setter<T>] { return stockSignal(value); }
/** Created at the first read: a module may declare a memo above what it reads. */
export function createMemo<T>(body: () => T): Accessor<T> {
  const owner = getOwner();
  let memo: Accessor<T> | undefined;
  return () => (memo ??= owner ? runWithOwner(owner, () => stockMemo(body))! : createRoot(() => stockMemo(body)))();
}
interface Subscribed { sources: Accessor<unknown>[]; defer: boolean }
export function on<T>(sources: Accessor<T>[], body: () => void, options: { defer?: boolean } = {}): (() => void) & { sources: Accessor<T>[]; defer: boolean } {
  return Object.assign(body, { sources, defer: options.defer ?? false });
}
/** Runs from the mount on, when the module has loaded. */
export function createEffect(body: (() => void) & Partial<Subscribed>): void {
  const { sources, defer } = body, owner = getOwner(), region = createModelRegion();
  const create = () => sources ? stockEffect(stockOn(sources, () => body(), { defer: defer as false })) : stockEffect(() => body());
  region.effect(0, [], () => {
    if (owner) runWithOwner(owner, create);
    else createRoot(dispose => { region.onDispose = dispose; create(); });
  });
  region.finish([0]);
}
/** The tasks a module or a function body declares (framework/compiler/task-transform.ts). */
export const createModelTasks = (functions: readonly Function[]) => taskScope(dispose => {
  if (!getOwner()) return false;
  onCleanup(dispose);
  return true;
}, functions);
