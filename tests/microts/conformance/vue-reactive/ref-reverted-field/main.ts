// A field of a reactive object does not keep the value its dependents saw last: a write that is taken
// back runs the effects that read the field. The root of a ref differs, see `ref-reverted-write`.
import { ref, watch, watchEffect } from "vue";
import type { i32 } from "@pocketjs/framework/vue-vapor/std";

interface Point {
  x: i32;
  y: i32;
}

const point = ref<Point>({ x: 0, y: 0 });

watchEffect(() => console.log("effect", point.value.x));
watch(
  () => point.value.x,
  (value, old) => console.log("watch", value, old),
);

export function case_not_read_between(): void {
  point.value.x = 1;
  point.value.x = 0;
}

export function case_same_value(): void {
  point.value.x = 0;
}

export function case_later_change(): void {
  point.value.x = 2;
}
