// A deep watcher compares nothing: it calls back for a field write that was taken back. An object that
// was replaced and is back before anyone read the ref calls back for nothing.
import { reactive, ref, watch } from "vue";
import type { i32 } from "@pocketjs/framework/vue-vapor/std";

interface Point {
  x: i32;
}
const point = ref<Point>({ x: 0 });
const state = reactive<Point>({ x: 0 });
watch(point, (value) => console.log("deep", value.x), { deep: true });
watch(state, (value) => console.log("reactive", value.x));

export function case_fields(): void {
  point.value.x = 1;
  point.value.x = 0;
  state.x = 1;
  state.x = 0;
}

export function case_root(): void {
  const original = point.value;
  point.value = { x: 5 };
  point.value = original;
}

export function case_same_value(): void {
  point.value.x = 0;
  state.x = 0;
}
