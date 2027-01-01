// A name keeps its object after the variable, field or element it was read from holds another one.
import type { i32 } from "@pocketjs/framework/solid/std";

interface Point {
  x: i32;
  y: i32;
}

interface Unit {
  name: string;
  at: Point;
  spare?: Point;
}

const units = (): Unit[] => [
  { name: "a", at: { x: 1, y: 1 } },
  { name: "b", at: { x: 2, y: 2 } },
];

export function case_variable(): i32[] {
  let current: Point = { x: 1, y: 2 };
  const next: Point = { x: 10, y: 20 };
  const old = current;
  current = next;
  return [old.x, current.x];
}

export function case_variable_then_writes(): Point[] {
  let current: Point = { x: 1, y: 2 };
  const old = current;
  current = { x: 10, y: 20 };
  old.x = 5;
  current.y = 6;
  return [old, current];
}

export function case_variable_read_before_it_is_replaced(): i32[] {
  let current: Point = { x: 1, y: 2 };
  const old = current;
  current = { x: current.x + 1, y: current.y + 1 };
  return [old.x, old.y, current.x, current.y];
}

export function case_field(): Point[] {
  const unit = units()[0]!;
  const at = unit.at;
  unit.at = { x: 0, y: 0 };
  at.x = 9;
  unit.at.y = 4;
  return [at, unit.at];
}

export function case_field_of_a_replaced_object(): i32[] {
  let unit: Unit = { name: "old", at: { x: 1, y: 1 } };
  const at = unit.at;
  unit = { name: "new", at: { x: 0, y: 0 } };
  at.x = 3;
  unit.at.y = 7;
  return [at.x, at.y, unit.at.x, unit.at.y];
}

const spareOf = (unit: Unit): i32 => unit.spare?.x ?? -1;

export function case_optional_field(): i32[] {
  const unit: Unit = { name: "a", at: { x: 1, y: 1 }, spare: { x: 5, y: 5 } };
  const held = unit.spare;
  unit.spare = undefined;
  if (held !== undefined) held.x += 1;
  return [held?.x ?? 0, spareOf(unit)];
}

export function case_element(): Unit[] {
  const list = units();
  const first = list[0]!;
  list[0] = { name: "c", at: { x: 3, y: 3 } };
  first.at.x = 9;
  list[0]!.at.y = 8;
  return [first, ...list];
}

export function case_element_by_variable(): string {
  const list = units();
  let index: i32 = 1;
  const second = list[index]!;
  list[index] = { name: "c", at: { x: 3, y: 3 } };
  index = 0;
  second.name += "!";
  return `${second.name} ${list[1]!.name} ${list[index]!.name}`;
}

export function case_spliced_element(): Unit[] {
  const list = units();
  const first = list[0]!;
  list.splice(0, 1);
  first.name = "gone";
  return [first, ...list];
}

export function case_shifted_element(): Unit[] {
  const list = units();
  const first = list[0]!;
  list.shift();
  first.name = "gone";
  return [first, ...list];
}

export function case_popped_element(): Unit[] {
  const list = units();
  const last = list[list.length - 1]!;
  list.pop();
  last.name = "gone";
  list[0]!.name = "only";
  return [last, ...list];
}

export function case_previous_row_of_a_loop(): i32[][] {
  const steps: i32[][] = [];
  let row: i32[] = [1];
  for (let i: i32 = 0; i < 3; i++) {
    const previous = row;
    row = [1, ...previous];
    row.push(i);
    steps.push([previous.length, row.length]);
  }
  steps.push(row);
  return steps;
}

export let board: Point = { x: 1, y: 1 };
export const probes = ["board"];

export function case_module_variable(): i32[] {
  const before = board;
  board = { x: 2, y: 3 };
  before.x += 40;
  return [before.x, before.y, board.x, board.y];
}

// Each shift lowers the index of the element, and the second one removes it.
export function case_second_element_after_two_shifts(): Unit[] {
  const list = units();
  list.push({ name: "c", at: { x: 3, y: 3 } });
  const second = list[1]!;
  list.shift();
  list.shift();
  second.name = "gone";
  list[0]!.at.y = 30;
  return [second, ...list];
}

// The element has the index 1 after unshift.
export function case_element_after_unshift_and_splice(): Unit[] {
  const list = units();
  const first = list[0]!;
  list.unshift({ name: "c", at: { x: 3, y: 3 } });
  list.splice(1, 1);
  first.name = "gone";
  list[0]!.name = "front";
  return [first, ...list];
}

export function case_queue_is_emptied_by_shift(): Unit[] {
  const queue = units();
  const done: Unit[] = [];
  while (queue.length > 0) {
    const unit = queue[0]!;
    queue.shift();
    unit.at.x += (done.length + 1) * 10;
    done.push(unit);
  }
  return done;
}
