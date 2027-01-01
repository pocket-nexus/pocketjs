// A `sync` watcher of a computed value computes it inside each write and runs when it differs.
import { computed, ref, watch } from "vue";
import type { i32 } from "@pocketjs/framework/vue-vapor/std";

const a = ref<i32>(1);
const b = ref<i32>(1);
const sum = computed(() => {
  console.log("compute", a.value, b.value);
  return a.value + b.value;
});
watch(sum, (value, old) => console.log("sum", value, old), { flush: "sync" });

// The watcher sees the state between the two writes.
export function case_two_writes(): i32 {
  a.value = 2;
  b.value = 0;
  return sum.value;
}

export function case_one_write(): void {
  a.value = 5;
}
