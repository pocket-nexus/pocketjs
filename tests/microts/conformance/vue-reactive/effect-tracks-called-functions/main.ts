// An effect depends on what the functions it calls read.
import { ref, watchEffect } from "vue";
import type { i32 } from "@pocketjs/framework/vue-vapor/std";

const width = ref<i32>(2);
const height = ref<i32>(3);
const unit = ref("px");
const unused = ref<i32>(0);

const area = (): i32 => width.value * height.value;
function describe(read: () => i32): string {
  return `${read()}${unit.value}`;
}
watchEffect(() => console.log("area", describe(area)));
watchEffect(() => {
  const parts = [width, height].map((side) => side.value);
  console.log("sides", parts.join());
});

export function case_read_by_a_callback(): void {
  height.value = 5;
}

export function case_read_by_a_helper(): void {
  unit.value = "em";
}

export function case_not_read(): i32 {
  unused.value += 1;
  return unused.value;
}
