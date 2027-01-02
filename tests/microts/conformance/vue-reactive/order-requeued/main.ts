// A callback writes the source of watchers of the same flush. One that has not run yet runs once with
// all changes. One that has run is queued again behind the others.
import { ref, watch } from "vue";
import type { i32 } from "@pocketjs/framework/vue-vapor/std";

const start = ref<i32>(0);
const extra = ref<i32>(0);
watch([start, extra], ([s, e]) => console.log("before", s, e));
watch(start, (value) => {
  console.log("writer", value);
  extra.value = value * 10;
});
watch([start, extra], ([s, e]) => console.log("after", s, e));
watch(start, (value) => console.log("last", value));

export function case_write(): void {
  start.value = 1;
}
