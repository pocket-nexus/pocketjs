// An effect stops itself while it runs. The run goes on to its end, and what it reads afterwards is not
// a dependency.
import { ref, watchEffect } from "vue";
import type { i32 } from "@pocketjs/framework/vue-vapor/std";

const count = ref<i32>(0);
const other = ref<i32>(0);
const stop = watchEffect((onCleanup) => {
  onCleanup(() => console.log("cleanup"));
  if (count.value >= 2) {
    stop();
    console.log("stopped");
  }
  console.log("effect", count.value, other.value);
});

export function case_running(): void {
  count.value = 1;
}

export function case_stops(): void {
  count.value = 2;
}

export function case_after_it(): void {
  count.value = 3;
  other.value = 1;
}
