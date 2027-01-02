// Reads outside the tracked function are not dependencies: in the callback of `watch`, in a function
// an event handler calls, and in a `nextTick` callback the effect starts.
import { nextTick, ref, watch, watchEffect } from "vue";
import type { i32 } from "@pocketjs/framework/vue-vapor/std";

const trigger = ref<i32>(0);
const other = ref<i32>(0);

watch(trigger, () => console.log("callback reads", other.value));
watch(
  trigger,
  () => {
    console.log("immediate callback reads", other.value);
  },
  { immediate: true },
);
// A dependency on `other` would evaluate this source again.
watch(
  () => {
    console.log("evaluate");
    return trigger.value;
  },
  (value) => console.log("callback of", value, "reads", other.value),
);
watchEffect(() => {
  const now = trigger.value;
  nextTick(() => console.log("tick of", now, "reads", other.value));
});

export function case_write_what_the_callbacks_read(): void {
  other.value = 1;
}

export function case_trigger(): void {
  trigger.value = 1;
}

export function case_write_again(): void {
  other.value = 2;
}
