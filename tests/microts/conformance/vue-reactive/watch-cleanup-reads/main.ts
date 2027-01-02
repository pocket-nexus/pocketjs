// What a cleanup reads is not a dependency. A cleanup runs before the new run reads its sources, and the
// new run sees what the cleanup wrote.
import { ref, watchEffect } from "vue";
import type { i32 } from "@pocketjs/framework/vue-vapor/std";

const id = ref<i32>(0);
const unread = ref<i32>(0);
const active = ref<i32>(0);
watchEffect((onCleanup) => {
  console.log("run", id.value, "active", active.value);
  onCleanup(() => {
    console.log("cleanup", unread.value);
    active.value -= 1;
  });
});

export function case_read_by_the_cleanup(): void {
  unread.value = 1;
}

export function case_run(): void {
  id.value = 1;
}

export function case_read_by_the_cleanup_again(): void {
  unread.value = 2;
}
