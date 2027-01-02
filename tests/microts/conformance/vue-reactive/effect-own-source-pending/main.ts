// A `watchEffect` does not run for its own write, but the write counts as a change of its sources. The
// next notification runs the effect, also when the source that notified has an equal value.
import { computed, ref, watchEffect } from "vue";
import type { i32 } from "@pocketjs/framework/vue-vapor/std";

const input = ref<i32>(1);
const odd = computed(() => input.value % 2 === 1);
const own = ref<i32>(0);
watchEffect(() => {
  console.log("writes its source", odd.value, own.value);
  own.value += 1;
});
watchEffect(() => console.log("writes nothing", odd.value));

export function case_idle(): void {}

export function case_equal_result(): void {
  input.value = 3;
}

export function case_equal_result_again(): void {
  input.value = 5;
}
