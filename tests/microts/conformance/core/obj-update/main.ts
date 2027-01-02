import type { f64, i32 } from "@pocketjs/framework/solid/std";

interface Body {
  position: { x: f64; y: f64 };
  velocity: { x: f64; y: f64 };
  trail: i32[];
}

interface World {
  bodies: Body[];
  tick: i32;
}

const makeBody = (x: f64, vx: f64): Body => ({ position: { x, y: 0 }, velocity: { x: vx, y: 1 }, trail: [] });

export let world: World = { bodies: [makeBody(0, 1), makeBody(10, -0.5)], tick: 0 };
export const probes = ["world"];

export function case_field(): i32 {
  world.tick += 1;
  return world.tick;
}

export function case_nested_path(): f64 {
  world.bodies[0]!.position.x = 2.5;
  world.bodies[1]!.velocity.y *= 4;
  return world.bodies[0]!.position.x;
}

export function case_array_inside_object(): i32 {
  world.bodies[1]!.trail.push(7);
  world.bodies[1]!.trail.push(8);
  return world.bodies[1]!.trail.length;
}

export function case_indexed_loop(): void {
  for (let i: i32 = 0; i < world.bodies.length; i++) {
    world.bodies[i]!.position.x += world.bodies[i]!.velocity.x;
    world.bodies[i]!.trail.push(world.tick);
  }
}

export function case_replace_nested_object(): void {
  world.bodies[0]!.velocity = { x: 0, y: 0 };
}

export function case_replace_everything(): i32 {
  world = { bodies: [], tick: 100 };
  return world.bodies.length;
}

export function case_local_object(): Body {
  const body = makeBody(1, 1);
  body.position.y = 9;
  body.velocity = { x: body.position.x + 1, y: body.position.y };
  body.trail.push(1);
  body.trail[0]! += 4;
  return body;
}

export function case_const_binding_is_mutable_inside(): i32 {
  const counter: { value: i32 } = { value: 0 };
  for (let i: i32 = 0; i < 4; i++) counter.value += i;
  return counter.value;
}
