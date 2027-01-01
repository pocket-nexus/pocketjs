// After a write in place the old and the new value of a deep watcher are one object: both show the new
// state. After a replacement the old value is the object before it.
import { ref, watch } from "vue";
import type { i32 } from "@pocketjs/framework/vue-vapor/std";

interface Point {
  x: i32;
  y: i32;
}

const point = ref<Point>({ x: 0, y: 0 });
const list = ref<i32[]>([1]);
watch(point, (value, old) => console.log("point", value.x, old.x), { deep: true });
watch(list, (value, old) => console.log("list", value.length, old.length), { deep: true });

export function case_in_place(): void {
  point.value.x = 1;
  list.value.push(2);
}

export function case_replace(): void {
  point.value = { ...point.value, x: 2 };
  list.value = [...list.value, 3];
}
