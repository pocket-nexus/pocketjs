import { effectScope, shallowRef, triggerRef, getCurrentScope, onScopeDispose, watch as stockWatch, watchEffect as stockWatchEffect, type Ref } from "vue";
import { ModelRegion, registerModelRegion } from "./model-reactive.ts";
import { registerModelLifecycle } from "./lifecycle-vue-aot.ts";
import { taskScope } from "./guest-tasks.ts";
export function createModelRegion(development = true, recursionLimit = 256): ModelRegion {
  const region = registerModelRegion(new ModelRegion(<T>(seed: T): [() => T, (value: T) => void] => {
    const storage = shallowRef(seed);
    return [() => storage.value, value => { const equal = value === storage.value; storage.value = value; if (equal) triggerRef(storage); }];
  }, development, recursionLimit));
  const dispose = registerModelLifecycle(region, !getCurrentScope());
  if (getCurrentScope()) onScopeDispose(dispose);
  return region;
}
/** A guest build runs a Vue model as written, on Vue's own watchers from the
 *  mount on, when the module has loaded; the frame loop flushes them. MicroTS
 *  analyzes the same calls and schedules them itself. */
function atMount(create: () => void): void {
  const region = createModelRegion(), owner = getCurrentScope();
  region.effect(0, [], () => {
    const scope = owner ?? effectScope(true);
    if (!owner) region.onDispose = () => scope.stop();
    scope.run(create);
  });
  region.finish([0]);
}
type WatchSource<T> = Ref<T> | (() => T);
export function watch<T>(source: WatchSource<T>, body: (value:T, previous:T)=>void, options?: {immediate?:false}):void;
export function watch<T>(source: WatchSource<T>, body: (value:T, previous:T|undefined)=>void, options: {immediate:true}):void;
export function watch(source: readonly WatchSource<unknown>[], body:()=>void, options?:{immediate?:boolean}):void;
export function watch(source: any, body: any, options?: { immediate?: boolean }): void { atMount(() => { stockWatch(source, body, options as { immediate: false }); }); }
export function watchEffect(body: () => void): void { atMount(() => { stockWatchEffect(() => body()); }); }
/** The tasks a module or a function body declares (framework/compiler/task-transform.ts). */
export const createModelTasks = (functions: readonly Function[]) => taskScope(dispose => {
  if (!getCurrentScope()) return false;
  onScopeDispose(dispose);
  return true;
}, functions);
