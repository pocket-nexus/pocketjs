// A `once` callback that writes its own source runs once.
import { ref, watch } from "vue";
import type { i32 } from "@pocketjs/framework/vue-vapor/std";

const count = ref<i32>(0);
watch(
  count,
  (value) => {
    console.log("once", value);
    count.value += 1;
  },
  { once: true },
);

export function case_write(): i32 {
  count.value = 1;
  return count.value;
}

export function case_state(): i32 {
  return count.value;
}
