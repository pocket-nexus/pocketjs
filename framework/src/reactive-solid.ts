import { createEffect as stockEffect, createMemo as stockMemo, createRoot, createSignal as stockSignal, getOwner, on as stockOn, onCleanup, type Accessor, type Setter } from "solid-js";
import { ModelRegion, registerModelRegion } from "./model-reactive.ts";
import { registerModelLifecycle } from "./lifecycle-solid-aot.ts";
import { modelTaskScope } from "./model-tasks.ts";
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
/** A module has no owner; its computations live as long as the realm. */
const owned = <T>(create: () => T): T => getOwner() ? create() : createRoot(create);
export function createMemo<T>(body: () => T): Accessor<T> { return owned(() => stockMemo(body)); }
interface Subscribed { sources: Accessor<unknown>[]; defer: boolean }
export function on<T>(sources: Accessor<T>[], body: () => void, options: { defer?: boolean } = {}): (() => void) & { sources: Accessor<T>[]; defer: boolean } {
  return Object.assign(body, { sources, defer: options.defer ?? false });
}
export function createEffect(body: (() => void) & Partial<Subscribed>): void {
  const { sources, defer } = body;
  owned(() => sources ? stockEffect(stockOn(sources, () => body(), { defer: defer as false })) : stockEffect(() => body()));
}

/** The task scope of a module, or of one instance of a factory (framework/compiler/task-transform.ts). */
export const createModelTasks = () => modelTaskScope(createModelRegion());
