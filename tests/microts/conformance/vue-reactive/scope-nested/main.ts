// A scope stops the scopes created in it. A detached scope stays.
import { effectScope, ref, watchEffect } from "vue";
import type { i32 } from "@pocketjs/framework/vue-vapor/std";

const count = ref<i32>(0);
const outer = effectScope();
const detached = outer.run(() => {
  watchEffect(() => console.log("outer", count.value));
  effectScope().run(() => {
    watchEffect(() => console.log("inner", count.value));
  });
  const free = effectScope(true);
  free.run(() => {
    watchEffect(() => console.log("detached", count.value));
  });
  return free;
});

export function case_all(): void {
  count.value = 1;
}

// The scope is stopped after the write queued its watchers.
export function case_stop_the_outer(): void {
  count.value = 2;
  outer.stop();
}

export function case_stop_the_detached(): void {
  detached?.stop();
  count.value = 3;
}
