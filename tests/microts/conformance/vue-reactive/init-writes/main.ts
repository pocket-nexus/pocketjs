// A write at module level queues the watchers created before it. They run once, after the modules
// are loaded.
import { ref, watch, watchEffect } from "vue";
import type { i32 } from "@pocketjs/framework/vue-vapor/std";

const count = ref<i32>(0);
watchEffect(() => console.log("effect", count.value));
watch(count, (value, old) => console.log("watch", value, old));
count.value = 1;
watchEffect(() => console.log("late effect", count.value));
count.value = 2;
watch(count, (value, old) => console.log("late watch", value, old));
console.log("loaded", count.value);

export function case_first_frame(): i32 {
  return count.value;
}
