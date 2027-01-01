// An async function continues after `await nextTick()` when the watchers of the frame have run.
import { nextTick, ref, watch } from "vue";
import type { i32 } from "@pocketjs/framework/vue-vapor/std";

const open = ref(false);
const height = ref<i32>(0);
watch(open, (value) => {
  height.value = value ? 100 : 0;
});
watch(height, (value) => console.log("height", value));

async function toggle(): Promise<void> {
  open.value = !open.value;
  console.log("before", height.value);
  await nextTick();
  console.log("after", height.value);
  height.value += 1;
  await nextTick();
  console.log("end", height.value);
}

export function case_open(): i32 {
  void toggle();
  return height.value;
}

export function case_close(): i32 {
  void toggle();
  return height.value;
}
