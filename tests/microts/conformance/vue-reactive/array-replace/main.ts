// The array is replaced by a new one built from the old one.
import { ref, watch, watchEffect } from "vue";
import type { i32 } from "@pocketjs/framework/vue-vapor/std";

interface Item {
  id: i32;
  name: string;
}

const items = ref<Item[]>([]);
let nextId: i32 = 1;
watchEffect(() => console.log("names", items.value.map((item) => item.name).join()));
watch(items, (value, old) => console.log("length", value.length, "was", old.length));

function add(name: string): void {
  items.value = [...items.value, { id: nextId, name }];
  nextId += 1;
}

export function case_append(): i32 {
  add("a");
  add("b");
  add("c");
  return items.value.length;
}

export function case_remove(): void {
  items.value = items.value.filter((item) => item.id !== 2);
}

export function case_update_one(): void {
  items.value = items.value.map((item) => (item.id === 3 ? { ...item, name: "C" } : item));
}

// A filter that removes nothing gives a new array.
export function case_filter_keeps_all(): void {
  items.value = items.value.filter((item) => item.id > 0);
}

// The old array has its content after the replacement.
export function case_old_array(): i32[] {
  const old = items.value;
  items.value = old.slice(1);
  return [old.length, items.value.length];
}

export function case_clear(): void {
  items.value = [];
}
