// An exception in a computation leaves through the read.
import { computed, ref } from "vue";
import type { i32 } from "@pocketjs/framework/vue-vapor/std";

const divisor = ref<i32>(2);
function divide(a: i32, b: i32): i32 {
  if (b === 0) throw new Error("division by zero");
  return Math.floor(a / b);
}
const quotient = computed(() => divide(10, divisor.value));

export function case_read(): i32 {
  return quotient.value;
}

// A write that is not followed by a read computes nothing, so it does not trap.
export function case_unread(): void {
  divisor.value = 0;
  divisor.value = 5;
}

export function case_trap_read(): i32 {
  divisor.value = 0;
  return quotient.value;
}
