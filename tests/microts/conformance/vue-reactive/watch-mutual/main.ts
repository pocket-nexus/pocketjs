// Two watchers write each other's source and settle in one flush.
import { ref, watch } from "vue";
import type { i32 } from "@pocketjs/framework/vue-vapor/std";

const meters = ref<i32>(0);
const centimeters = ref<i32>(0);
watch(meters, (value) => {
  console.log("meters", value);
  centimeters.value = value * 100;
});
watch(centimeters, (value) => {
  console.log("centimeters", value);
  meters.value = Math.floor(value / 100);
});

export function case_write_meters(): void {
  meters.value = 2;
}

export function case_state(): i32[] {
  return [meters.value, centimeters.value];
}

// `meters` is written, which writes `centimeters` a second time.
export function case_write_centimeters(): void {
  centimeters.value = 345;
}

export function case_state_rounded(): i32[] {
  return [meters.value, centimeters.value];
}
