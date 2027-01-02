// The watchers of a function that throws do not run before the exception leaves the frame.
import { ref, watch } from "vue";
import type { i32 } from "@pocketjs/framework/vue-vapor/std";

const count = ref<i32>(0);
watch(count, (value, old) => console.log("watch", value, old));

function fail(): never {
  throw new Error("handler failed");
}

export function case_write(): void {
  count.value = 1;
}

export function case_trap_after_a_write(): void {
  count.value = 2;
  console.log("function", count.value);
  fail();
}
