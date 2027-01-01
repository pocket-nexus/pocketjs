// A task and a function that write in one frame run a watcher once. The task resumes first.
import { ref, watch } from "vue";
import { frames } from "@pocketjs/framework/vue-vapor/std";
import type { i32 } from "@pocketjs/framework/vue-vapor/std";

const count = ref<i32>(0);
watch(count, (value, old) => console.log("watch", value, old));

async function run(): Promise<void> {
  count.value += 1;
  await frames(1);
  count.value += 10;
  console.log("task", count.value);
  await frames(1);
  count.value += 100;
}

export function case_start(): i32 {
  void run();
  return count.value;
}

export function case_same_frame(): i32 {
  console.log("function", count.value);
  count.value += 1000;
  return count.value;
}

export function case_idle(): void {}
