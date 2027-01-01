// `toRefs` lets a reactive object be destructured without losing the connection.
import { reactive, toRefs, watchEffect } from "vue";
import type { i32 } from "@pocketjs/framework/vue-vapor/std";

interface Position {
  x: i32;
  y: i32;
  label: string;
}

function usePosition() {
  const state = reactive<Position>({ x: 0, y: 0, label: "start" });
  const move = (dx: i32, dy: i32): void => {
    state.x += dx;
    state.y += dy;
  };
  return { ...toRefs(state), move };
}

const { x, y, label, move } = usePosition();
watchEffect(() => console.log("x", x.value));
watchEffect(() => console.log("label", label.value));

export function case_write_the_object(): i32[] {
  move(1, 2);
  return [x.value, y.value];
}

export function case_write_a_ref(): i32[] {
  x.value = 10;
  move(1, 0);
  return [x.value, y.value];
}

export function case_y_is_not_read(): void {
  y.value = 9;
}
