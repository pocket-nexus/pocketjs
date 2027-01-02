// The closure is assigned to a field of an argument, and the function goes on with the variable.
import type { i32 } from "@pocketjs/framework/solid/std";

interface Panel {
  title: string;
  read?: () => i32;
}

function connect(panel: Panel): void {
  let level: i32 = panel.title.length;
  panel.read = () => level;
  level *= 2; // @error MT7010
  panel.title = `${panel.title} ${level}`;
}

export function case_field_of_an_argument(): i32 {
  const panel: Panel = { title: "fuel" };
  connect(panel);
  return panel.read?.() ?? -1;
}
