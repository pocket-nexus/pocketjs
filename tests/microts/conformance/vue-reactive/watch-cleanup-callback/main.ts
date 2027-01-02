// The cleanup a `watch` callback registers runs before the next callback. Several cleanups run in the
// order of their registration.
import { ref, watch } from "vue";
import type { i32 } from "@pocketjs/framework/vue-vapor/std";

const id = ref<i32>(0);
const stop = watch(id, (value, _old, onCleanup) => {
  onCleanup(() => console.log("first cleanup of", value));
  onCleanup(() => console.log("second cleanup of", value));
  console.log("load", value);
});

export function case_first(): void {
  id.value = 1;
}

export function case_second(): void {
  id.value = 2;
}

export function case_stop(): void {
  stop();
}
