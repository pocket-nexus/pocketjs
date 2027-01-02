// `slice` reads the length and the elements it copies. A write to another element does not run its
// effect.
import { ref, watchEffect } from "vue";
import type { i32 } from "@pocketjs/framework/vue-vapor/std";

const list = ref<i32[]>([1, 2, 3, 4]);
watchEffect(() => console.log("page", list.value.slice(0, 2).join()));

export function case_outside(): void {
  list.value[3] = 40;
}

export function case_inside(): void {
  list.value[1] = 20;
}

export function case_append(): void {
  list.value.push(5);
}
