// A `watch` callback that writes its source runs again in the same flush, until nothing changes.
import { ref, watch } from "vue";
import type { i32 } from "@pocketjs/framework/vue-vapor/std";

const level = ref<i32>(0);
watch(level, (value, old) => {
  console.log("level", value, old);
  if (value > 10) level.value = value - 10;
});
const text = ref("");
watch(text, (value) => {
  console.log("text", value);
  text.value = value.trim();
});

export function case_in_range(): void {
  level.value = 7;
}

export function case_corrected_three_times(): void {
  level.value = 35;
}

export function case_state(): i32 {
  return level.value;
}

export function case_normalised(): void {
  text.value = " hi ";
}

export function case_already_normal(): string {
  text.value = "hi";
  return text.value;
}
