// A getter reads a variable of the module, and a call assigns the variable after the test.
import type { i32 } from "@pocketjs/framework/solid/std";

let selected: i32 | undefined = 2;

class View {
  get row(): i32 | undefined {
    return selected;
  }
}

const clear = (): void => {
  selected = undefined;
};

export function case_row(): i32 {
  const view = new View();
  if (view.row === undefined) return 0;
  clear();
  return view.row; // @error MT7033
}
