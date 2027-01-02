// A computation that gives an equal value runs neither the effects nor the computed values that read it.
import { computed, ref, watch, watchEffect } from "vue";
import type { i32 } from "@pocketjs/framework/vue-vapor/std";

const count = ref<i32>(1);
const even = computed(() => {
  console.log("even?");
  return count.value % 2 === 0;
});
const text = computed(() => {
  console.log("text");
  return even.value ? "even" : "odd";
});
watchEffect(() => console.log("effect", text.value));
watch(even, (value, old) => console.log("watch", value, old));

export function case_same_parity(): void {
  count.value = 3;
}

export function case_other_parity(): void {
  count.value = 4;
}

// The value at the end of the frame counts.
export function case_back_to_the_same_parity(): void {
  count.value = 5;
  count.value = 6;
}

// `even` was read while it was different, so `text` is computed again. Its result is equal, and neither
// the effect nor the callback runs.
export function case_read_between(): boolean {
  count.value = 7;
  const between = even.value;
  count.value = 8;
  return between;
}
