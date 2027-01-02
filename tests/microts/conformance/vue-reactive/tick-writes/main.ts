// A write in a `nextTick` callback starts another flush in the same frame.
import { nextTick, ref, watch } from "vue";
import type { i32 } from "@pocketjs/framework/vue-vapor/std";

const count = ref<i32>(0);
export let seen: i32 = 0;
export const probes = ["seen"];
watch(count, (value, old) => {
  seen = value;
  console.log("watch", value, old);
});

export function case_write_in_a_tick(): void {
  count.value = 1;
  nextTick(() => {
    count.value = 2;
    count.value = 3;
    console.log("tick", seen);
  });
}

// The second callback was registered before the write of the first one, so it runs before the flush
// of that write.
export function case_two_ticks(): void {
  nextTick(() => {
    count.value = 4;
  });
  nextTick(() => console.log("second", seen));
}

// A callback registered after the write waits for the flush of that write.
export function case_tick_after_a_write_in_a_tick(): void {
  nextTick(() => {
    count.value = 5;
    nextTick(() => console.log("after the flush", seen));
  });
}
