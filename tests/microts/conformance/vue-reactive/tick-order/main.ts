// `nextTick` callbacks run in the order of registration. A callback registered by one of them runs
// after the others of the same frame.
import { nextTick, ref, watch } from "vue";
import type { i32 } from "@pocketjs/framework/vue-vapor/std";

const count = ref<i32>(0);
watch(count, (value) => {
  console.log("watch", value);
  nextTick(() => console.log("tick of the watcher", value));
});

export function case_two(): void {
  nextTick(() => console.log("first"));
  nextTick(() => console.log("second"));
}

export function case_nested(): void {
  nextTick(() => {
    console.log("outer");
    nextTick(() => console.log("inner"));
  });
  nextTick(() => console.log("second"));
}

export function case_from_a_watcher(): void {
  count.value = 1;
  nextTick(() => console.log("tick of the handler"));
}
