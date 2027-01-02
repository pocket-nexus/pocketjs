// An async `watchEffect` depends on what it read before the first `await`.
import { nextTick, ref, watchEffect } from "vue";
import type { i32 } from "@pocketjs/framework/vue-vapor/std";

const before = ref<i32>(0);
const after = ref<i32>(0);
watchEffect(async () => {
  console.log("start", before.value);
  await nextTick();
  console.log("continue", after.value);
});

export function case_read_after_the_await(): void {
  after.value = 1;
}

export function case_read_before_the_await(): void {
  before.value = 1;
}
