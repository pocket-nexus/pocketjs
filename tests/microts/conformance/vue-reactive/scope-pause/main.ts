// A paused scope or watcher keeps its changes and runs once when it is resumed.
import { effectScope, ref, watch, watchEffect } from "vue";
import type { i32 } from "@pocketjs/framework/vue-vapor/std";

const count = ref<i32>(0);
const scope = effectScope();
scope.run(() => {
  watchEffect(() => console.log("scope", count.value));
});
const handle = watch(count, (value, old) => console.log("watch", value, old));

export function case_pause(): void {
  scope.pause();
  handle.pause();
}

export function case_write_while_paused(): void {
  count.value = 1;
}

export function case_write_again(): void {
  count.value = 2;
}

export function case_resume(): void {
  scope.resume();
  handle.resume();
}

export function case_running(): void {
  count.value = 3;
}

// Nothing changed while the watchers were paused.
export function case_pause_and_resume(): void {
  handle.pause();
  handle.resume();
}
