// The call at the end of one iteration assigns the field that the next iteration reads.
import type { i32 } from "@pocketjs/framework/solid/std";

type Shape = { kind: "circle"; r: i32 } | { kind: "square"; side: i32 };

interface Canvas {
  shape: Shape;
}

function swap(canvas: Canvas): void {
  canvas.shape = { kind: "square", side: 2 };
}

export function case_later_iteration(): i32 {
  const canvas: Canvas = { shape: { kind: "circle", r: 1 } };
  let sum: i32 = 0;
  if (canvas.shape.kind === "circle") {
    for (let i = 0; i < 3; i++) {
      sum += canvas.shape.r; // @error MT7033
      swap(canvas);
    }
  }
  return sum;
}
