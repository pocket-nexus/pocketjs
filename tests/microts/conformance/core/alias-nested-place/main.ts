// A local that names a field or an element below another object names the same object.
import type { i32 } from "@pocketjs/framework/solid/std";

interface Point {
  x: i32;
  y: i32;
}

interface Unit {
  name: string;
  position: Point;
  path: Point[];
}

interface World {
  units: Unit[];
  camera: { target: Point; zoom: i32 };
}

const world = (): World => ({
  units: [
    { name: "a", position: { x: 1, y: 1 }, path: [{ x: 5, y: 5 }] },
    { name: "b", position: { x: 2, y: 2 }, path: [] },
  ],
  camera: { target: { x: 0, y: 0 }, zoom: 1 },
});

export function case_field_of_field(): World["camera"] {
  const state = world();
  const target = state.camera.target;
  target.x = 7;
  target.y -= 2;
  return state.camera;
}

export function case_field_of_element(): Point[] {
  const state = world();
  const position = state.units[1]!.position;
  position.x *= 10;
  return state.units.map((unit) => unit.position);
}

export function case_array_field(): i32[] {
  const state = world();
  const path = state.units[0]!.path;
  path.push({ x: 6, y: 6 });
  path[0]!.y = 50;
  return state.units[0]!.path.map((point) => point.x + point.y);
}

export function case_alias_of_an_alias(): Unit {
  const state = world();
  const unit = state.units[0]!;
  const first = unit.path[0]!;
  first.x = 100;
  unit.name = "renamed";
  return state.units[0]!;
}

export function case_read_through_both_names(): i32[] {
  const state = world();
  const target = state.camera.target;
  const before = state.camera.target.x;
  target.x = 3;
  const between = state.camera.target.x;
  state.camera.target.x = 4;
  return [before, between, target.x];
}

export function case_variable_index(): i32 {
  const state = world();
  let sum: i32 = 0;
  for (let i: i32 = 0; i < state.units.length; i++) {
    const unit = state.units[i]!;
    unit.position.x += i;
    sum = sum * 10 + state.units[i]!.position.x;
  }
  return sum;
}

export function case_index_changes_after_the_alias(): Unit[] {
  const state = world();
  let index: i32 = 0;
  const unit = state.units[index]!;
  index = 1;
  unit.name = `first ${index}`;
  return state.units;
}

export function case_second_name_of_a_local(): i32[] {
  const values: i32[] = [1];
  const same = values;
  same.push(2);
  same[0] = 9;
  return values;
}
