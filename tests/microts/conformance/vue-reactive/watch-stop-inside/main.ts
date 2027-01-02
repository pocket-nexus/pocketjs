// A callback stops its own watcher. A watcher stops another one that is queued in the same flush.
import { ref, watch, watchEffect } from "vue";
import type { i32 } from "@pocketjs/framework/vue-vapor/std";

const count = ref<i32>(0);
const stopSelf = watch(count, (value) => {
  console.log("self", value);
  if (value >= 2) stopSelf();
});
watch(count, (value) => {
  console.log("first", value);
  if (value === 3) stopLater();
});
const stopLater = watchEffect(() => console.log("later", count.value));

export function case_one(): void {
  count.value = 1;
}

export function case_self_stops(): void {
  count.value = 2;
}

export function case_later_is_stopped(): void {
  count.value = 3;
}

export function case_after_it(): void {
  count.value = 4;
}
