// Two effects count their runs in two elements of one array. Each depends on its own element, so the
// flush ends. With one dependency for all elements each effect would run the other for ever.
import { ref, watchEffect } from "vue";
import type { i32 } from "@pocketjs/framework/vue-vapor/std";

interface Counter {
  hits: i32;
}
const input = ref<i32>(0);
const runs = ref<i32[]>([0, 0]);
const counters = ref<Counter[]>([{ hits: 0 }, { hits: 0 }]);
watchEffect(() => {
  console.log("first", input.value);
  runs.value[0]! += 1;
  counters.value[0]!.hits += 1;
});
watchEffect(() => {
  console.log("second", input.value);
  runs.value[1]! += 1;
  counters.value[1]!.hits += 1;
});

export function case_write(): void {
  input.value = 1;
}

export function case_state(): i32[] {
  return [...runs.value, ...counters.value.map((counter) => counter.hits)];
}
