import type { i32 } from "@pocketjs/framework/solid/std";

/** The entry has another class of this name. */
export class Point {
  constructor(public x: i32, public z: i32) {}
}

export default class {
  level: i32 = 3;
  up(): void { this.level += 1; }
}
