// A `Map` and a `Set` in a ref are reactive: entries, size and iteration are dependencies.
import { ref, watchEffect } from "vue";
import type { i32 } from "@pocketjs/framework/vue-vapor/std";

const stock = ref(new Map<string, i32>([["tea", 1]]));
const marked = ref(new Set<i32>());
watchEffect(() => console.log("tea", stock.value.get("tea")));
watchEffect(() => console.log("size", stock.value.size));
watchEffect(() => console.log("has 2", marked.value.has(2)));
watchEffect(() => console.log("marked", [...marked.value].join()));

export function case_set_an_entry(): void {
  stock.value.set("tea", 2);
}

export function case_same_entry(): void {
  stock.value.set("tea", 2);
}

export function case_add_an_entry(): void {
  stock.value.set("cup", 5);
}

export function case_add_to_the_set(): void {
  marked.value.add(1);
}

export function case_add_twice(): void {
  marked.value.add(1);
  marked.value.add(2);
}

export function case_clear(): i32 {
  stock.value.clear();
  marked.value.delete(1);
  return stock.value.size + marked.value.size;
}
