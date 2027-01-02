// The order in which an assignment evaluates the parts of its target, the old value and
// the new one.
import type { f64, i32 } from "@pocketjs/framework/solid/std";

interface Item {
  n: i32;
  x: f64;
  text: string;
  maybe?: i32;
  next?: Item;
}

let trace = "";

function at(name: string, value: i32): i32 {
  trace += name;
  return value;
}

function real(name: string, value: f64): f64 {
  trace += name;
  return value;
}

function taken(): string {
  const all = trace;
  trace = "";
  return all;
}

const items: Item[] = [
  { n: 1, x: 1.5, text: "a" },
  { n: 2, x: 2.5, text: "b", maybe: 7 },
];

function item(name: string, index: i32): Item {
  trace += name;
  return items[index]!;
}

export function case_element_of_element(): string {
  const grid: i32[][] = [[1, 2], [3, 4]];
  grid[at("a", 1)]![at("b", 0)] = at("c", 9);
  grid[at("d", 0)]![at("e", 1)]! += at("f", 5);
  return `${taken()} ${grid.map((row) => row.join()).join("|")}`;
}

export function case_property_of_a_call(): string {
  item("a", 0).n = at("b", 4);
  item("c", 1).n += at("d", 3);
  item("e", 1).x **= real("f", 2);
  item("g", 0).text += at("h", 6);
  return `${taken()} ${items[0]!.n} ${items[1]!.n} ${items[1]!.x} ${items[0]!.text}`;
}

export function case_logical_targets_once(): string {
  item("a", 0).maybe ??= at("b", 1);
  item("c", 0).maybe ??= at("d", 2);
  item("e", 1).n ||= at("f", 3);
  item("g", 1).n &&= at("h", 8);
  const used = (item("i", 0).text &&= "used");
  const kept = (item("j", 1).text ||= "kept");
  return `${taken()} ${items[0]!.maybe} ${items[1]!.n} ${used} ${kept}`;
}

export function case_value_changes_the_target(): i32[] {
  let total: i32 = 1;
  const add = (): i32 => {
    total += 10;
    return 1;
  };
  const doubled = total + add();
  total = 1;
  const list: i32[] = [1, 2, 3];
  const shrink = (): i32 => {
    list.length = 0;
    return 5;
  };
  list.push(shrink(), 6);
  return [doubled, total, ...list];
}

export function case_target_object_is_found_first(): f64[] {
  let box = { x: 3 as f64 };
  const first = box;
  box.x **= ((box = { x: 100 }), 2);
  return [first.x, box.x];
}

export function case_updates(): string {
  const list: i32[] = [5, 6];
  const before = list[at("a", 0)]!++;
  const after = --list[at("b", 1)]!;
  const both = item("c", 0).n++ + ++item("d", 0).n;
  return `${taken()} ${before} ${after} ${list.join()} ${both}`;
}

export function case_chained(): string {
  let a: i32 = 0;
  const list: i32[] = [0, 0];
  const last = (a = list[at("a", 1)] = at("b", 4));
  return `${taken()} ${a} ${list.join()} ${last}`;
}

export function case_length(): i32[] {
  const list: i32[] = [1, 2, 3];
  const length = (list.length = 0);
  list.push(8);
  return [length, ...list];
}
