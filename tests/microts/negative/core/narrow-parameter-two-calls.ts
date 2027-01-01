// The function that takes the wider object passes it on to the one that writes.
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

const mark = (thing: Named): void => {
  rename(thing, `${thing.name}!`);
};

export function case_written_by_the_inner_function(): Sprite {
  const sprite: Sprite = { name: "a", frame: 0 };
  mark(sprite); // @error MT7032
  return sprite;
}
