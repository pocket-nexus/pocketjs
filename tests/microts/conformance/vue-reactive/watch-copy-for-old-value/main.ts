// A source function that copies the array or the object gives the callback both states after a write in
// place.
import { ref, watch } from "vue";
import type { i32 } from "@pocketjs/framework/vue-vapor/std";

interface Point {
  x: i32;
  y: i32;
}

const list = ref<i32[]>([1, 2]);
const point = ref<Point>({ x: 0, y: 0 });
watch(
  () => [...list.value],
  (value, old) => console.log("list", value.join(), "was", old.join()),
);
watch(
  () => ({ ...point.value }),
  (value, old) => console.log("point", value.x, "was", old.x),
);

export function case_append(): void {
  list.value.push(3);
}

export function case_write_an_element(): void {
  list.value[0] = 9;
}

export function case_write_a_field(): void {
  point.value.x = 4;
}

// The copy read every field.
export function case_write_another_field(): void {
  point.value.y = 1;
}
