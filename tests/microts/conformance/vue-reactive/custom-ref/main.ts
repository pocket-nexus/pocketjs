// A `customRef` decides when a read is a dependency and when a write notifies.
import { customRef, watchEffect } from "vue";
import type { i32 } from "@pocketjs/framework/vue-vapor/std";

function useEven(initial: i32) {
  let stored = initial;
  return customRef<i32>((track, trigger) => ({
    get() {
      track();
      return stored;
    },
    set(value) {
      if (value % 2 !== 0) return;
      stored = value;
      trigger();
    },
  }));
}

const even = useEven(0);
watchEffect(() => console.log("even", even.value));

export function case_ignored(): i32 {
  even.value = 3;
  return even.value;
}

export function case_stored(): i32 {
  even.value = 4;
  return even.value;
}

// The setter does not compare: an equal value notifies.
export function case_equal_value(): void {
  even.value = 4;
}
