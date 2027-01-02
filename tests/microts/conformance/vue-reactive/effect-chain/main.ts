// An effect writes the source of another. Both run in the flush of the same frame.
import { ref, watchEffect } from "vue";
import type { i32 } from "@pocketjs/framework/vue-vapor/std";

const source = ref<i32>(1);
const middle = ref<i32>(0);
const end = ref<i32>(0);

// The effects are created against the direction of the data.
watchEffect(() => console.log("end", end.value));
watchEffect(() => {
  end.value = middle.value + 1;
  console.log("middle", middle.value);
});
watchEffect(() => {
  middle.value = source.value * 10;
  console.log("source", source.value);
});

export function case_write(): i32[] {
  source.value = 2;
  return [source.value, middle.value, end.value];
}

export function case_state_after_the_flush(): i32[] {
  return [source.value, middle.value, end.value];
}

// The first effect of the chain writes an equal value, and the chain ends there.
export function case_write_of_an_equal_result(): void {
  middle.value = 30;
  source.value = 3;
}
