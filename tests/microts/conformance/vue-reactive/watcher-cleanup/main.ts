// `onWatcherCleanup` registers a cleanup from a function the watcher calls.
import { onWatcherCleanup, ref, watch, watchEffect } from "vue";
import type { i32 } from "@pocketjs/framework/vue-vapor/std";

const id = ref<i32>(0);
function open(name: string, value: i32): void {
  console.log("open", name, value);
  onWatcherCleanup(() => console.log("close", name, value));
}
const stopEffect = watchEffect(() => open("effect", id.value));
const stopWatch = watch(id, (value, _old, onCleanup) => {
  onCleanup(() => console.log("argument first", value));
  open("watch", value);
});

export function case_first(): void {
  id.value = 1;
}

export function case_second(): void {
  id.value = 2;
}

export function case_stop(): void {
  stopWatch();
  stopEffect();
}
