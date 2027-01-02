// The member that names a text type is not optional, so no text has the type.
import type { i32 } from "@pocketjs/framework/solid/std";

type Name = string & { readonly __brand: "Name" };

interface User {
  name?: Name;
  age: i32;
}

export function case_age(): i32 {
  const user: User = { age: 3 }; // @error MT1034
  return user.age;
}
