// With `immediate` the callback runs at creation. The old value is absent then.
import { ref, watch } from "vue";
import type { i32 } from "@pocketjs/framework/vue-vapor/std";

const count = ref<i32>(5);
const copy = ref<i32>(0);
watch(
  count,
  (value, old) => {
    copy.value = value;
    console.log("watch", value, old, old === undefined);
  },
  { immediate: true },
);
console.log("copy", copy.value);

export function case_write(): i32 {
  count.value = 6;
  return copy.value;
}

export function case_state(): i32 {
  return copy.value;
}
