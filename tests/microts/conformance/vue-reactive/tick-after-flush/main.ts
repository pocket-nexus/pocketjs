// A `nextTick` callback runs after the watchers of the frame, also when it was registered before the
// write.
import { nextTick, ref, watch } from "vue";
import type { i32 } from "@pocketjs/framework/vue-vapor/std";

const count = ref<i32>(0);
export let seen: i32 = 0;
export const probes = ["seen"];
watch(count, (value) => {
  seen = value;
  console.log("pre", value);
});
watch(count, (value) => console.log("post", value), { flush: "post" });
nextTick(() => console.log("tick of the module", count.value));
console.log("loaded");

export function case_after_the_write(): i32 {
  count.value = 1;
  nextTick(() => console.log("tick", count.value, seen));
  console.log("handler");
  return seen;
}

export function case_before_the_write(): void {
  nextTick(() => console.log("tick", count.value, seen));
  count.value = 2;
}

export function case_without_a_write(): void {
  nextTick(() => console.log("tick", count.value));
  console.log("handler");
}
