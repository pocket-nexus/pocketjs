import { shallowRef, triggerRef, getCurrentScope, onScopeDispose, watch as stockWatch, watchEffect as stockWatchEffect, type Ref } from "vue";
import { ModelRegion, registerModelRegion } from "./model-reactive.ts";
import { registerModelLifecycle } from "./lifecycle-vue-aot.ts";
import { modelTaskScope } from "./model-tasks.ts";
export function createModelRegion(development = true, recursionLimit = 256): ModelRegion {
  const region = registerModelRegion(new ModelRegion(<T>(seed: T): [() => T, (value: T) => void] => {
    const storage = shallowRef(seed);
    return [() => storage.value, value => { const equal = value === storage.value; storage.value = value; if (equal) triggerRef(storage); }];
  }, development, recursionLimit));
  const dispose = registerModelLifecycle(region, !getCurrentScope());
  if (getCurrentScope()) onScopeDispose(dispose);
  return region;
}
type WatchSource<T> = Ref<T> | (() => T);
export function watch<T>(source: WatchSource<T>, body: (value:T, previous:T)=>void, options?: {immediate?:false}):void;
export function watch<T>(source: WatchSource<T>, body: (value:T, previous:T|undefined)=>void, options: {immediate:true}):void;
export function watch(source: readonly WatchSource<unknown>[], body:()=>void, options?:{immediate?:boolean}):void;
/** A guest build runs a Vue model as written, on Vue's own watchers; the frame
 *  loop flushes them. MicroTS analyzes the same calls and schedules them itself. */
export function watch(source: any, body: any, options?: { immediate?: boolean }): void { stockWatch(source, body, options as { immediate: false }); }
export function watchEffect(body: () => void): void { stockWatchEffect(() => body()); }
/** The task scope of a module, or of one instance of a factory (framework/compiler/task-transform.ts). */
export const createModelTasks = () => modelTaskScope(createModelRegion());
