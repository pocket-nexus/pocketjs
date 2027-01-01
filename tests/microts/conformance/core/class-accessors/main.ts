import type { f64 } from "@pocketjs/framework/solid/std";

class Circle {
  constructor(public radius: f64) {}

  get diameter(): f64 {
    return this.radius * 2;
  }

  set diameter(value: f64) {
    this.radius = value / 2;
  }
}

export function case_getter(): f64 {
  return new Circle(2.5).diameter;
}

export function case_setter(): f64[] {
  const circle = new Circle(1);
  circle.diameter = 9;
  return [circle.radius, circle.diameter];
}

export function case_compound_through_accessors(): f64 {
  const circle = new Circle(1);
  circle.diameter += 3;
  return circle.radius;
}
