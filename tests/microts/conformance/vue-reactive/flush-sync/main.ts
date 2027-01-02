// A `sync` watcher runs inside the write, once for each write that changes the value.
import { ref, watch, watchEffect } from "vue";
import type { i32 } from "@pocketjs/framework/vue-vapor/std";

const count = ref<i32>(0);
export let last: i32 = 0;
export const probes = ["last"];
watch(
  count,
  (value, old) => {
    last = value;
    console.log("sync", value, old);
  },
  { flush: "sync" },
);
watchEffect(() => console.log("sync effect", count.value), { flush: "sync" });

export function case_result_of_the_watcher(): i32[] {
  count.value = 1;
  const first = last;
  count.value = 2;
  return [first, last];
}

export function case_same_value(): void {
  count.value = 2;
}

// Nothing is delayed, so the write that is taken back runs the watchers twice.
export function case_reverted(): void {
  count.value = 3;
  count.value = 2;
}
