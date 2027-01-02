// A member of a union is a class, and the value is an instance of another class with the same discriminant.
import type { i32 } from "@pocketjs/framework/solid/std";

class Square {
  readonly kind = "square";
  constructor(public side: i32) {}

  area(): i32 {
    return this.side * this.side;
  }
}

class Tile {
  readonly kind = "square";
  constructor(public side: i32) {}

  area(): i32 {
    return this.side * this.side + 1;
  }
}

class Line {
  readonly kind = "line";
  constructor(public length: i32) {}
}

export function case_member(): i32 {
  const shape: Square | Line = new Tile(2); // @error MT2016 "a value of class Tile is stored at type Square"
  return shape.area();
}
