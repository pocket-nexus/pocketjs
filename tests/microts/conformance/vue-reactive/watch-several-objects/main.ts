// Among several sources a reactive object is watched deeply, and a ref of an object is not.
import { reactive, ref, watch } from "vue";
import type { i32 } from "@pocketjs/framework/vue-vapor/std";

interface State {
  count: i32;
}

interface Point {
  x: i32;
}

const state = reactive<State>({ count: 0 });
const point = ref<Point>({ x: 0 });
watch([state, point], ([s, p], [oldS, oldP]) => console.log("watch", s.count, p.x, oldS.count, oldP.x));

export function case_reactive_field(): void {
  state.count = 1;
}

export function case_field_of_the_ref(): i32 {
  point.value.x = 1;
  return point.value.x;
}

export function case_replace_the_ref(): void {
  point.value = { x: 2 };
}
