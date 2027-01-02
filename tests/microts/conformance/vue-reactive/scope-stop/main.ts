// An `effectScope` collects the watchers created in it and stops them together.
import { computed, effectScope, onScopeDispose, ref, watch, watchEffect } from "vue";
import type { i32 } from "@pocketjs/framework/vue-vapor/std";

const count = ref<i32>(0);
const scope = effectScope();
const inside = scope.run(() => {
  onScopeDispose(() => console.log("dispose 1"));
  const local = ref<i32>(10);
  const sum = computed(() => local.value + count.value);
  watchEffect((onCleanup) => {
    console.log("effect", sum.value);
    onCleanup(() => console.log("cleanup of the effect"));
  });
  watch(count, (value) => console.log("watch", value));
  onScopeDispose(() => console.log("dispose 2"));
  return { local, sum };
});
watchEffect(() => console.log("outside", count.value));

export function case_running(): void {
  count.value = 1;
}

export function case_stop(): boolean {
  scope.stop();
  console.log("stopped");
  return scope.active;
}

export function case_after_stop(): void {
  count.value = 2;
}

// Refs and computed values go on working. The watchers do not.
export function case_state_of_the_scope(): i32 {
  inside!.local.value = 20;
  return inside!.sum.value;
}

export function case_stop_twice(): void {
  scope.stop();
}
