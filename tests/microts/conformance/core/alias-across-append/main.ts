// An element keeps its place when the array grows. A local that names it is written after the
// append, and the write is in the array.
import type { i32 } from "@pocketjs/framework/solid/std";

interface Point {
  x: i32;
  y: i32;
}

interface Unit {
  name: string;
  at: Point;
}

const unit = (name: string, x: i32): Unit => ({ name, at: { x, y: 0 } });
const units = (): Unit[] => [unit("a", 1), unit("b", 2)];
const text = (list: readonly Unit[]): string => list.map(({ name, at }) => `${name}${at.x}`).join(" ");

export function case_appended_array(): string {
  const list = units();
  const first = list[0]!;
  first.name = "first";
  list.push(unit("c", 3));
  list[0]!.at.x = 7;
  return text(list);
}

export function case_push(): string {
  const list = units();
  const first = list[0]!;
  list.push(unit("c", 3));
  first.name = "first";
  first.at.x += 10;
  return text(list);
}

export function case_push_several(): string {
  const list = units();
  const second = list[1]!;
  const length: i32 = list.push(unit("c", 3), unit("d", 4));
  second.at.x = length;
  return text(list);
}

export function case_write_at_the_length(): string {
  const list = units();
  const first = list[0]!;
  list[list.length] = unit("c", 3);
  first.at.x = 50;
  list[3] = unit("d", 4);
  first.name += "!";
  return text(list);
}

export function case_read_by_both_names(): i32[] {
  const list = units();
  const second = list[1]!;
  second.at.x = 20;
  list.push(unit("c", 3));
  const before = list[1]!.at.x;
  list[1]!.at.x += 1;
  const between = second.at.x;
  second.at.x += 1;
  return [before, between, list[1]!.at.x];
}

// The array outgrows its storage several times.
export function case_many_appends(): i32[] {
  const list: Unit[] = [unit("a", 0)];
  const first = list[0]!;
  for (let i: i32 = 1; i < 40; i++) {
    list.push(unit("n", i));
    first.at.x += i;
  }
  return [list.length, list[0]!.at.x, list[39]!.at.x];
}

export function case_field_of_an_element(): i32[] {
  const list = units();
  const at = list[1]!.at;
  list.push(unit("c", 3));
  at.y = 8;
  return list.map((one) => one.at.y);
}

export function case_found_element(): string {
  const list = units();
  const found = list.find((one) => one.name === "b");
  list.push(unit("c", 3));
  if (found !== undefined) found.at.x = 99;
  return text(list);
}

export function case_last_element(): string {
  const list = units();
  const last = list[list.length - 1]!;
  list.push(unit("c", 3));
  last.name = "was last";
  return text(list);
}

export function case_pushed_value_reads_the_name(): string {
  const list = units();
  const first = list[0]!;
  list.push({ name: `${first.name}2`, at: { x: first.at.x + 100, y: 0 } });
  first.name = "one";
  return text(list);
}

export function case_two_names(): string {
  const list = units();
  const first = list[0]!;
  const second = list[1]!;
  list.push(unit("c", 3));
  first.at.x = second.at.x * 10;
  second.at.x = first.at.x * 10;
  return text(list);
}

export function case_row_of_a_grid(): i32[][] {
  const grid: i32[][] = [[1], [2]];
  const row = grid[0]!;
  grid.push([3]);
  row.push(10);
  grid[grid.length] = [4];
  row[0] = 9;
  return grid;
}

export function case_variable_of_a_loop(): string {
  const list = units();
  for (const one of list) {
    if (list.length < 4) list.push(unit(`${one.name}+`, one.at.x));
    one.at.x *= 10;
  }
  return text(list);
}

export function case_array_in_a_field(): string {
  const world: { list: Unit[]; count: i32 } = { list: units(), count: 0 };
  const first = world.list[0]!;
  world.list.push(unit("c", 3));
  world.count = world.list.length;
  first.at.x = world.count;
  return text(world.list);
}

export function case_appended_by_a_function(): string {
  const add = (list: Unit[], name: string): void => {
    list.push(unit(name, list.length));
  };
  const list = units();
  const first = list[0]!;
  add(list, "c");
  add(list, "d");
  first.at.x = 40;
  return text(list);
}

const at = (list: Unit[], index: i32): Unit => list[index]!;

export function case_result_of_a_function(): string {
  const list = units();
  const second = at(list, 1);
  list.push(unit("c", 3));
  second.at.x = -1;
  return text(list);
}

class World {
  list: Unit[] = [];

  spawn(name: string): Unit {
    this.list.push(unit(name, 0));
    return this.list[this.list.length - 1]!;
  }
}

export function case_results_of_a_method_that_appends(): string {
  const world = new World();
  const a = world.spawn("a");
  const b = world.spawn("b");
  a.at.x = 1;
  const c = world.spawn("c");
  b.at.x = a.at.x + 1;
  c.at.x = b.at.x + 1;
  a.name = "A";
  return text(world.list);
}

const shared: Unit[] = [unit("m", 1)];

export function case_module_array(): string {
  const first = shared[0]!;
  shared.push(unit("n", 2));
  first.at.x = 70;
  return text(shared);
}
