// The wider object is in a field of the argument.
import type { i32 } from "@pocketjs/framework/solid/std";

interface Named {
  name: string;
}

interface Sprite extends Named {
  frame: i32;
}

const rename = (owner: { pet: Named }): void => {
  owner.pet.name = "b";
};

export function case_wider_field(): i32 {
  const owner: { pet: Sprite } = { pet: { name: "a", frame: 3 } };
  rename(owner); // @error MT7032
  return owner.pet.frame;
}
