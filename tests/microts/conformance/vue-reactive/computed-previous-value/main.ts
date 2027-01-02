// The getter receives the previous value. It is absent at the first computation.
import { computed, ref } from "vue";
import type { i32 } from "@pocketjs/framework/vue-vapor/std";

const level = ref<i32>(3);
const highest = computed<i32>((previous) => Math.max(previous ?? 0, level.value));
// Returning the previous value keeps the dependents idle.
const settled = computed<i32>((previous) => (level.value < 10 ? level.value : (previous ?? -1)));

export function case_first(): i32[] {
  return [highest.value, settled.value];
}

export function case_lower(): i32[] {
  level.value = 1;
  return [highest.value, settled.value];
}

export function case_higher(): i32[] {
  level.value = 12;
  return [highest.value, settled.value];
}

// The previous value is that of the last computation. The value 50 was not computed.
export function case_unread_write(): i32[] {
  level.value = 50;
  level.value = 2;
  return [highest.value, settled.value];
}
