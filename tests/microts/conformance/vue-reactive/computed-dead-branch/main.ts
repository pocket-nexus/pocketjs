// Before an effect runs, its sources are checked in the order it read them, up to the first that
// changed. A computed value the effect does not read any more is not computed with the new state.
import { computed, ref, watchEffect } from "vue";
import type { i32 } from "@pocketjs/framework/vue-vapor/std";

const items = ref<string[]>(["a", "b"]);
const index = ref<i32>(1);
const exists = computed(() => index.value < items.value.length);
const label = computed(() => {
  console.log("label of", index.value, "in", items.value.length);
  return items.value[index.value]!.toUpperCase();
});
watchEffect(() => console.log(exists.value ? label.value : "no item"));

// `label` would read an element that does not exist.
export function case_remove_the_item(): void {
  items.value.pop();
}

export function case_add_the_item(): void {
  items.value.push("c");
}

export function case_both_change(): void {
  items.value = ["x", "y", "z"];
  index.value = 2;
}
