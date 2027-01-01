// A ref keeps the value its dependents saw last. A write that is taken back before anyone reads the
// ref runs nothing.
import { computed, ref, watch, watchEffect } from "vue";
import type { i32 } from "@pocketjs/framework/vue-vapor/std";

const count = ref<i32>(0);
const double = computed(() => count.value * 2);

watchEffect(() => console.log("effect", count.value));
watchEffect(() => console.log("double effect", double.value));
watch(count, (value, old) => console.log("watch", value, old));

export function case_not_read_between(): void {
  count.value = 1;
  count.value = 0;
}

// The read makes the intermediate value the last seen one: the effect runs with the value it had.
// The callback of `watch` compares with its own last value and does not run.
export function case_read_between(): i32 {
  count.value = 1;
  const between = count.value;
  count.value = 0;
  return between;
}

// A read through a computed value is a read of the ref.
export function case_computed_read_between(): i32 {
  count.value = 1;
  const between = double.value;
  count.value = 0;
  return between;
}

export function case_later_change(): void {
  count.value = 2;
}
