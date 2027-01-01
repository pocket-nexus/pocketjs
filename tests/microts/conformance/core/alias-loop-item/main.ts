// The variable of `for…of` names the element: a write through it is a write to the array.
import type { i32 } from "@pocketjs/framework/solid/std";

interface Particle {
  x: i32;
  speed: i32;
  history: i32[];
}

const particles = (): Particle[] => [
  { x: 0, speed: 2, history: [] },
  { x: 10, speed: -1, history: [] },
];

export function case_update_fields(): Particle[] {
  const all = particles();
  for (let step: i32 = 0; step < 2; step++) {
    for (const particle of all) {
      particle.history.push(particle.x);
      particle.x += particle.speed;
    }
  }
  return all;
}

export function case_nested_arrays(): i32[][] {
  const grid: i32[][] = [[1, 2], [3], []];
  for (const row of grid) {
    for (let x: i32 = 0; x < row.length; x++) row[x]! *= 10;
    row.push(-1);
  }
  return grid;
}

export function case_three_levels(): i32[] {
  const layers: { rows: { cells: i32[] }[] }[] = [{ rows: [{ cells: [1] }, { cells: [2] }] }, { rows: [{ cells: [3] }] }];
  for (const layer of layers) for (const row of layer.rows) row.cells.push(row.cells[0]! * 2);
  return layers.flatMap((layer) => layer.rows.flatMap((row) => row.cells));
}

export function case_array_in_a_field(): { particles: Particle[]; moved: i32 } {
  const state: { particles: Particle[]; moved: i32 } = { particles: particles(), moved: 0 };
  for (const particle of state.particles) {
    particle.x = 0;
    state.moved += 1;
  }
  return state;
}

export function case_some_items(): Particle[] {
  const all = particles();
  for (const particle of all) {
    if (particle.speed > 0) continue;
    particle.speed = -particle.speed;
    break;
  }
  return all;
}

export function case_destructured_array_field(): Particle[] {
  const all = particles();
  for (const { history, speed } of all) history.push(speed);
  return all;
}

export function case_alias_inside_the_loop(): Particle[] {
  const all = particles();
  for (const particle of all) {
    const history = particle.history;
    history.push(1);
    history.push(history.length);
  }
  return all;
}

export function case_other_element_is_read(): Particle[] {
  const all = particles();
  for (const particle of all) particle.speed += all[0]!.x + all.length;
  return all;
}

// The array is read by index after the write through the loop variable.
export function case_read_back_in_the_same_round(): i32[] {
  const all = particles();
  const seen: i32[] = [];
  let index: i32 = 0;
  for (const particle of all) {
    particle.x += 5;
    seen.push(all[index]!.x);
    all[index]!.x += 100;
    seen.push(particle.x);
    index++;
  }
  return seen;
}
