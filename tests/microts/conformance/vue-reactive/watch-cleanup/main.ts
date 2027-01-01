// The cleanup of a `watchEffect` runs before the next run and when the effect is stopped.
import { ref, watchEffect } from "vue";
import type { i32 } from "@pocketjs/framework/vue-vapor/std";

const id = ref<i32>(1);
const stop = watchEffect((onCleanup) => {
  const current = id.value;
  console.log("open", current);
  onCleanup(() => console.log("close", current, "while id is", id.value));
});

export function case_change(): void {
  id.value = 2;
}

export function case_two_changes(): void {
  id.value = 3;
  id.value = 4;
}

// The stop runs the cleanup at once.
export function case_stop(): void {
  stop();
  console.log("stopped");
}

export function case_after_stop(): void {
  id.value = 5;
}
