// The cleanup of a `watch` runs when its source function is evaluated again, also when the result is
// equal and the callback does not run. The callback then has no cleanup left.
import { ref, watch } from "vue";
import type { i32 } from "@pocketjs/framework/vue-vapor/std";

const count = ref<i32>(0);
watch(
  () => count.value >= 10,
  (high, _old, onCleanup) => {
    console.log("high", high);
    onCleanup(() => console.log("cleanup of", high));
  },
);

export function case_cross(): void {
  count.value = 10;
}

export function case_equal_result(): void {
  count.value = 11;
}

export function case_equal_result_again(): void {
  count.value = 12;
}

export function case_cross_back(): void {
  count.value = 0;
}
