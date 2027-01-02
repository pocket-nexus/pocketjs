// The function `watch` and `watchEffect` return stops the watcher.
import { ref, watch, watchEffect } from "vue";
import type { i32 } from "@pocketjs/framework/vue-vapor/std";

const count = ref<i32>(0);
const stopEffect = watchEffect(() => console.log("effect", count.value));
const stopWatch = watch(count, (value) => console.log("watch", value));

export function case_running(): void {
  count.value = 1;
}

export function case_stop_the_effect(): void {
  stopEffect();
}

export function case_one_left(): void {
  count.value = 2;
}

// The watcher is queued by the write and stopped before the flush.
export function case_stop_after_a_write(): void {
  count.value = 3;
  stopWatch();
}

export function case_stop_twice(): i32 {
  stopWatch();
  stopEffect();
  count.value = 4;
  return count.value;
}
