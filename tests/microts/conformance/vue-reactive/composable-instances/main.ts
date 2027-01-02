// Each call of a composable has its own state and its own watchers.
import { computed, ref, watchEffect } from "vue";
import type { i32 } from "@pocketjs/framework/vue-vapor/std";

function useCounter(name: string, start: i32, step: i32 = 1) {
  const count = ref<i32>(start);
  const double = computed(() => count.value * 2);
  watchEffect(() => console.log(name, count.value));
  const increment = (): void => {
    count.value += step;
  };
  const reset = (): void => {
    count.value = start;
  };
  return { count, double, increment, reset };
}

const left = useCounter("left", 0);
const { count: right, double: rightDouble, increment: incrementRight } = useCounter("right", 100, 10);

export function case_first_instance(): i32[] {
  left.increment();
  left.increment();
  return [left.count.value, left.double.value, right.value];
}

export function case_second_instance(): i32[] {
  incrementRight();
  return [right.value, rightDouble.value, left.double.value];
}

export function case_write_the_returned_ref(): i32 {
  left.count.value = 50;
  return left.double.value;
}

export function case_reset(): i32 {
  left.reset();
  return left.count.value;
}
