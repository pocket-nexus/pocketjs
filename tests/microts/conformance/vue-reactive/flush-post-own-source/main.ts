// A `post` callback that writes its source runs again in the next round of the same flush. A `pre`
// watcher of the source runs before it in each round.
import { ref, watch } from "vue";
import type { i32 } from "@pocketjs/framework/vue-vapor/std";

const level = ref<i32>(0);
watch(
  level,
  (value, old) => {
    console.log("post", value, old);
    if (value < 3) level.value = value + 1;
  },
  { flush: "post" },
);
watch(level, (value, old) => console.log("pre", value, old));

export function case_write(): void {
  level.value = 1;
}

export function case_state(): i32 {
  return level.value;
}
