// `includes`, `indexOf`, `some` and `every` depend on the whole array.
import { ref, watchEffect } from "vue";
import type { i32 } from "@pocketjs/framework/vue-vapor/std";

const ids = ref<i32[]>([1, 2]);
const wanted = ref<i32>(3);
watchEffect(() => console.log("includes", ids.value.includes(wanted.value)));
watchEffect(() => console.log("some", ids.value.some((id) => id === 1)));

export function case_append_the_wanted(): void {
  ids.value.push(3);
}

// `some` ended at the first element, and a write behind it runs its effect.
export function case_write_the_last(): void {
  ids.value[2] = 4;
}

export function case_other_wanted(): void {
  wanted.value = 2;
}
