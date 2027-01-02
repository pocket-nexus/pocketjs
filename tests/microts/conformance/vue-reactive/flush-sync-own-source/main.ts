// A `sync` callback that writes its source runs again inside its own write.
import { ref, watch } from "vue";
import type { i32 } from "@pocketjs/framework/vue-vapor/std";

const level = ref<i32>(0);
watch(
  level,
  (value, old) => {
    console.log("enter", value, old);
    if (value > 100) level.value = 100;
    console.log("leave", value, level.value);
  },
  { flush: "sync" },
);

export function case_in_range(): i32 {
  level.value = 50;
  return level.value;
}

// The value is corrected before the statement after the write.
export function case_limited(): i32 {
  level.value = 500;
  return level.value;
}

export function case_at_the_limit(): i32 {
  level.value = 400;
  return level.value;
}
