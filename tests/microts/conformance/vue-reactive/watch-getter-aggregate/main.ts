// A source function that builds an array or an object gives a new one for each evaluation: the
// callback runs although the content is equal.
import { ref, watch } from "vue";
import type { i32 } from "@pocketjs/framework/vue-vapor/std";

const a = ref<i32>(1);
const b = ref<i32>(2);
watch(
  () => [a.value > 0, b.value > 0] as const,
  ([first, second], [oldFirst, oldSecond]) => console.log("tuple", first, second, oldFirst, oldSecond),
);
watch(
  () => ({ sum: a.value + b.value }),
  (value, old) => console.log("object", value.sum, old.sum),
);

export function case_equal_content(): void {
  a.value = 2;
  b.value = 1;
}

export function case_other_content(): void {
  b.value = -1;
}

// No source was written.
export function case_idle(): void {}
