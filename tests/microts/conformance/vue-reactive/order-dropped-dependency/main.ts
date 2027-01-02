// An effect that stops reading one ref moves behind the other dependents of every ref it reads after
// that place, although it read those in each run. A read that is added moves nothing.
import { ref, watchEffect } from "vue";
import type { i32 } from "@pocketjs/framework/vue-vapor/std";

const detailed = ref(true);
const extra = ref<i32>(0);
const count = ref<i32>(0);
watchEffect(() => {
  if (detailed.value) console.log("extra", extra.value);
  console.log("first", count.value);
});
watchEffect(() => console.log("second", count.value));

export function case_created_order(): void {
  count.value = 1;
}

export function case_drop(): void {
  detailed.value = false;
}

export function case_moved(): void {
  count.value = 2;
}

export function case_add(): void {
  detailed.value = true;
}

export function case_not_moved_again(): void {
  count.value = 3;
}
