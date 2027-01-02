// With `immediate` the old values of several sources are absent at the first call.
import { ref, watch } from "vue";
import type { i32 } from "@pocketjs/framework/vue-vapor/std";

const a = ref<i32>(1);
const b = ref("x");
watch(
  [a, b],
  ([newA, newB], [oldA, oldB]) => console.log("watch", newA, newB, oldA, oldB),
  { immediate: true },
);

export function case_write(): void {
  b.value = "y";
}
