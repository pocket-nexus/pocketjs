// A method keeps its argument in the instance, and another method writes what the instance keeps.
import type { i32 } from "@pocketjs/framework/solid/std";

interface Point {
  x: i32;
  y: i32;
}

class Scene {
  points: Point[] = [];

  add(point: Point): void {
    this.points.push(point);
  }

  step(): void {
    for (const point of this.points) point.x += 1;
  }
}

export function case_read_by_the_name_of_the_caller(): i32 {
  const scene = new Scene();
  const point: Point = { x: 1, y: 1 };
  scene.add(point);
  scene.step(); // @error MT7030
  return point.x;
}
