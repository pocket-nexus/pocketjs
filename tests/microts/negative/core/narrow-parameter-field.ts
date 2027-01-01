// The parameter has fewer properties than the argument, and the callee writes it.
import type { i32 } from "@pocketjs/framework/solid/std";

interface Named {
  name: string;
}

interface Sprite extends Named {
  frame: i32;
}

const rename = (thing: Named, name: string): void => {
  thing.name = name;
};

export function case_wider_argument(): Sprite {
  const sprite: Sprite = { name: "a", frame: 0 };
  rename(sprite, "b"); // @error MT7032
  return sprite;
}
