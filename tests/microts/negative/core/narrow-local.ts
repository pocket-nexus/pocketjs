// A local of a type with fewer properties names the object and is written.
import type { i32 } from "@pocketjs/framework/solid/std";

interface Named {
  name: string;
}

interface Sprite extends Named {
  frame: i32;
}


export function case_written_through_the_local(): Sprite {
  const sprite: Sprite = { name: "a", frame: 0 };
  const named: Named = sprite;
  named.name = "b"; // @error MT7032
  return sprite;
}
