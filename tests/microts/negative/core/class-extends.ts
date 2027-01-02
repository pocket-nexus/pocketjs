// A class extends another class of the application.
import type { i32 } from "@pocketjs/framework/solid/std";

class Animal {
  legs: i32 = 4;
}

class Bird extends Animal { // @error MT1037
  wings: i32 = 2;
}

export function case_legs(): i32 {
  return new Bird().legs;
}
