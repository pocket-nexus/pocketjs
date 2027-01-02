// The elements of the array parameter have fewer properties than those of the argument.
import type { i32 } from "@pocketjs/framework/solid/std";

interface Named {
  name: string;
}

interface Sprite extends Named {
  frame: i32;
}

function clearNames(things: Named[]): void {
  for (const thing of things) thing.name = "";
}

export function case_array_of_wider_objects(): Sprite[] {
  const sprites: Sprite[] = [{ name: "a", frame: 0 }];
  clearNames(sprites); // @error MT7032
  return sprites;
}
