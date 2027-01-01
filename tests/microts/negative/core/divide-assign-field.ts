// The integer is a field of a parameter.
import type { i32 } from "@pocketjs/framework/solid/std";

const halve = (box: { width: i32 }): void => {
  box.width /= 2; // @error MT2003
};

export function case_field(): i32 {
  const box: { width: i32 } = { width: 8 };
  halve(box);
  return box.width;
}
