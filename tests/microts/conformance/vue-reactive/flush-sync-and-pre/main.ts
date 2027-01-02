// A `sync` watcher writes the source of a `pre` watcher. The `pre` watcher sees the last state once.
import { ref, watch } from "vue";
import type { i32 } from "@pocketjs/framework/vue-vapor/std";

const count = ref<i32>(0);
const history = ref<i32[]>([]);
watch(
  count,
  (value) => {
    history.value.push(value);
  },
  { flush: "sync" },
);
watch(
  () => history.value.length,
  (length, old) => console.log("history", length, old, history.value.join()),
);

export function case_three_writes(): i32 {
  count.value = 1;
  count.value = 2;
  count.value = 3;
  return history.value.length;
}
