// The constraint of a type parameter has a wider type than the field of the argument, and the function writes the field.
import type { i32 } from "@pocketjs/framework/solid/std";

interface Named {
  name: string | undefined;
}

interface User {
  name: string;
  age: i32;
}

const clear = <T extends Named>(value: T): void => {
  value.name = undefined; // @error MT7041
};

export function case_clear(): string {
  const user: User = { name: "ada", age: 3 };
  clear(user);
  return user.name;
}
