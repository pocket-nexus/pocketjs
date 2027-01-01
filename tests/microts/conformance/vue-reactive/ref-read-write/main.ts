// A write to a ref is visible to the next read of the same function.
import { ref } from "vue";
import type { i32 } from "@pocketjs/framework/vue-vapor/std";

const count = ref<i32>(3);
const name = ref("ada");

export function case_initial(): i32 {
  return count.value;
}

export function case_write_then_read(): i32[] {
  const before = count.value;
  count.value = 10;
  return [before, count.value];
}

export function case_compound_assignment(): i32 {
  count.value += 5;
  count.value++;
  count.value *= 2;
  return count.value;
}

export function case_local_is_a_copy(): i32[] {
  const copy = count.value;
  count.value = 0;
  return [copy, count.value];
}

export function case_string(): string {
  name.value = name.value + "!";
  name.value += "?";
  return name.value;
}
