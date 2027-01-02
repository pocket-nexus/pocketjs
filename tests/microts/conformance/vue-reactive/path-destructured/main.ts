// Destructuring reads the named fields, and a spread reads all fields.
import { ref, watchEffect } from "vue";
import type { i32 } from "@pocketjs/framework/vue-vapor/std";

interface Rect {
  x: i32;
  y: i32;
  width: i32;
}

const rect = ref<Rect>({ x: 1, y: 2, width: 3 });
watchEffect(() => {
  const { x, width } = rect.value;
  console.log("right", x + width);
});
watchEffect(() => {
  const copy = { ...rect.value, x: 0 };
  console.log("copy", copy.y, copy.width);
});

export function case_y(): void {
  rect.value.y = 20;
}

// The copy overwrites `x` and has read it before.
export function case_x(): void {
  rect.value.x = 10;
}
