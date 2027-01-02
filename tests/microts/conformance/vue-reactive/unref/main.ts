// `unref` reads a ref and returns any other value as it is. The read is a dependency.
import { ref, unref, watchEffect } from "vue";
import type { i32 } from "@pocketjs/framework/vue-vapor/std";

const width = ref<i32>(3);
const height: i32 = 2;
watchEffect(() => console.log("area", unref(width) * unref(height)));

export function case_mixed(): i32[] {
  return [unref(width), unref(height)];
}

export function case_write(): void {
  width.value = 7;
}
