// Watchers of different refs run in the order of the writes that queued them, not of their creation.
import { ref, watch } from "vue";
import type { i32 } from "@pocketjs/framework/vue-vapor/std";

const a = ref<i32>(0);
const b = ref<i32>(0);
watch(a, (value) => console.log("a", value));
watch(b, (value) => console.log("b", value));
watch([a, b], ([x, y]) => console.log("both", x, y));

export function case_a_then_b(): void {
  a.value = 1;
  b.value = 1;
}

export function case_b_then_a(): void {
  b.value = 2;
  a.value = 2;
}

// The position is that of the first write.
export function case_b_a_b(): void {
  b.value = 3;
  a.value = 3;
  b.value = 4;
}

// The write of `b` is taken back: its own watcher does not run. The place `both` got by it stays.
export function case_reverted_first(): void {
  b.value = 5;
  a.value = 5;
  b.value = 4;
}
