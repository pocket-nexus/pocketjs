// The dependencies of an effect are those of its last run.
import { ref, watchEffect } from "vue";
import type { i32 } from "@pocketjs/framework/vue-vapor/std";

const open = ref(false);
const count = ref<i32>(0);
watchEffect(() => {
  if (!open.value) {
    console.log("closed");
    return;
  }
  console.log("count", count.value);
});

export function case_write_while_closed(): void {
  count.value = 1;
}

export function case_open(): void {
  open.value = true;
}

export function case_write_while_open(): void {
  count.value = 2;
}

// The effect runs once for both writes.
export function case_write_and_close(): void {
  count.value = 3;
  open.value = false;
}

export function case_write_after_close(): void {
  count.value = 4;
}

export function case_open_again(): void {
  open.value = true;
}
