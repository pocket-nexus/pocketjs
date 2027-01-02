// The object that is written is chosen at run time. Every write has one place as its target. Each
// function named after a file `negative/core/target-<name>.ts` is its legal form.
import type { i32 } from "@pocketjs/framework/solid/std";

interface Box {
  count: i32;
  log: string[];
}

const box = (count: i32): Box => ({ count, log: [] });

const bump = (target: Box): void => {
  target.count += 1;
};

export function case_conditional_argument(): i32[] {
  const a = box(1);
  const b = box(2);
  const run = (first: boolean): void => {
    if (first) bump(a);
    else bump(b);
  };
  run(false);
  run(false);
  run(true);
  return [a.count, b.count];
}

export function case_conditional_receiver(): i32[] {
  const lists: { left: i32[]; right: i32[] } = { left: [], right: [] };
  for (const value of [1, 2, 3]) {
    if (value === 2) lists.left.push(value);
    else lists.right.push(value);
  }
  return [lists.left.length, ...lists.right];
}

// The index is chosen, and the target is one element.
export function case_conditional_assignment(): i32[] {
  const boxes: Box[] = [box(1), box(2)];
  const set = (first: boolean, count: i32): void => {
    boxes[first ? 0 : 1]!.count = count;
  };
  set(false, 20);
  set(true, 10);
  return boxes.map(({ count }) => count);
}

export function case_nullish_argument(): i32[] {
  const state: { selected?: Box; fallback: Box } = { fallback: box(0) };
  const run = (): void => {
    if (state.selected !== undefined) bump(state.selected);
    else bump(state.fallback);
  };
  run();
  state.selected = box(5);
  run();
  run();
  return [state.fallback.count, state.selected.count];
}

export function case_nullish_receiver(): i32[] {
  const groups: i32[][] = [[], []];
  const other: i32[] = [];
  const add = (group: i32, value: i32): void => {
    const values = groups[group];
    if (values !== undefined) values.push(value);
    else other.push(value);
  };
  add(0, 1);
  add(7, 2);
  add(1, 3);
  return [groups[0]!.length, groups[1]!.length, ...other];
}

export function case_or_assignment(): i32[] {
  const state: { selected?: Box; fallback: Box } = { selected: box(1), fallback: box(2) };
  const set = (count: i32): void => {
    const target = state.selected;
    if (target) target.count = count;
    else state.fallback.count = count;
  };
  set(30);
  state.selected = undefined;
  set(40);
  return [state.fallback.count];
}

class Lamp {
  level: i32 = 0;

  raise(amount: i32): void {
    this.level += amount;
  }
}

export function case_or_receiver(): i32[] {
  const room: { lamp?: Lamp; ceiling: Lamp } = { ceiling: new Lamp() };
  const raise = (amount: i32): void => {
    if (room.lamp) room.lamp.raise(amount);
    else room.ceiling.raise(amount);
  };
  raise(1);
  room.lamp = new Lamp();
  raise(2);
  return [room.ceiling.level, room.lamp.level];
}

// Both results of the condition are new arrays, so the write has one target.
export function case_fresh_operands(): i32[][] {
  const reversed = (long: boolean): i32[] => (long ? [1, 2, 3] : [4, 5]).reverse();
  return [reversed(true), reversed(false)];
}

const larger = (a: Box, b: Box): Box => (a.count > b.count ? a : b);

// Neither of the two objects is used after the write.
export function case_returned_choice(): i32 {
  const a = box(1);
  const b = box(2);
  return (larger(a, b).count += 10);
}
