// The object is written by its own name while a local of a type with fewer properties names it.
import type { i32 } from "@pocketjs/framework/solid/std";

interface Named {
  name: string;
}

interface Sprite extends Named {
  frame: i32;
}


export function case_written_through_the_source(): string {
  const sprite: Sprite = { name: "a", frame: 0 };
  const named: Named = sprite;
  sprite.name = "b"; // @error MT7032
  return named.name;
}
