// An assignment of the object that is already there notifies nobody, at the root and below it.
import { ref, watch, watchEffect } from "vue";
import type { i32 } from "@pocketjs/framework/vue-vapor/std";

interface Box {
  size: { width: i32 };
  items: i32[];
}

const box = ref<Box>({ size: { width: 1 }, items: [3, 1, 2] });
watchEffect(() => console.log("width", box.value.size.width));
watchEffect(() => console.log("items", box.value.items.join()));
watch(box, () => console.log("box"));

export function case_root(): void {
  box.value = box.value;
}

export function case_field(): void {
  const { size } = box.value;
  box.value.size = size;
}

// `sort` returns the array it sorted: the elements notify, and the assignment does not.
export function case_sorted_array(): void {
  box.value.items = box.value.items.sort((a, b) => a - b);
}

// The object is back before the flush.
export function case_replaced_and_back(): i32 {
  const original = box.value;
  box.value = { size: { width: 50 }, items: [] };
  box.value = original;
  return box.value.size.width;
}

// A copy with equal content is another object.
export function case_copy(): void {
  box.value = { ...box.value };
}
