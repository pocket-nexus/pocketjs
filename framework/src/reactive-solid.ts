import { createEffect as stockEffect, createMemo as stockMemo, createRoot, createSignal as stockSignal, getOwner, on as stockOn, onCleanup, type Accessor, type Setter } from "solid-js";
import { ModelRegion, registerModelRegion } from "./model-reactive.ts";
import { registerModelLifecycle } from "./lifecycle-solid-aot.ts";
import { bindTaskCancel, ModelTasks, type TaskHandle, type Wait } from "./model-tasks.ts";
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

function wait(value: unknown): Wait {
  const source = value as (Partial<Wait> & Partial<TaskHandle>) | null | undefined;
  if (source && typeof source === "object") {
    if (source.kind === "all" || source.kind === "any") return { kind: source.kind, members: source.members!.map(wait) };
    if (source.kind !== undefined) return source as Wait;
    if (source.status !== undefined) return { kind: "join", task: source as TaskHandle, wrapped: false };
  }
  throw new TypeError("a model task awaits frames(), after(), until(), join(), all(), any(), animate() or another task");
}
/** The task scope of a module, or of one instance of a factory. The compiler
 *  turns an async function of a model into a generator
 *  (framework/compiler/task-transform.ts); ModelTasks resumes it at a frame
 *  boundary. A call restarts the task, and the scope's cleanup cancels it. */
export function createModelTasks(): (fn: Function, body: () => Generator<unknown, unknown, unknown>) => TaskHandle {
  const tasks = new ModelTasks(createModelRegion());
  const ids = new Map<Function, number>();
  return (fn, body) => {
    let id = ids.get(fn);
    if (id === undefined) {
      ids.set(fn, id = ids.size);
      bindTaskCancel(fn, () => tasks.cancel(id!));
    }
    const generator = body();
    return tasks.start(id, [], (state, locals) => {
      const step = generator.next(locals[0]);
      return step.done ? { done: true, result: step.value } : { next: state + 1, bind: 0, suspend: wait(step.value) };
    });
  };
}
