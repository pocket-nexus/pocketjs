// `null` is stored, returned, compared and narrowed.
import type { f64, i32 } from "@pocketjs/framework/solid/std";

interface Node {
  readonly value: i32;
  readonly next: Node | null;
}

const half = (n: i32): i32 | null => (n % 2 === 0 ? n >> 1 : null);

export function case_returned(): (i32 | null)[] {
  return [half(8), half(7)];
}

export function case_alone(): null[] {
  const nothing = null;
  const typed: null = nothing;
  return [nothing, typed, null];
}

const ignore = (_: null): null => null;

export function case_parameter_of_type_null(): (null | i32)[] {
  return [ignore(null), 3];
}

export function case_narrow_by_if(): string[] {
  const show = (n: i32): string => {
    const result = half(n);
    if (result !== null) return `half is ${result + 1}`;
    return "odd";
  };
  return [show(10), show(3)];
}

export function case_narrow_by_early_return(): i32[] {
  const quarter = (n: i32): i32 => {
    const first = half(n);
    if (first === null) return -1;
    const second = half(first);
    if (null === second) return -2;
    return second;
  };
  return [quarter(12), quarter(6), quarter(5)];
}

export function case_narrow_by_truth(): string[] {
  const show = (text: string | null): string => (text ? text.toUpperCase() : "empty");
  return [show("a"), show(""), show(null)];
}

export function case_narrow_by_and(): boolean[] {
  const large = (value: i32 | null): boolean => value !== null && value > 10;
  return [large(null), large(5), large(50)];
}

export function case_narrow_by_loose_equality(): i32[] {
  const double = (value: i32 | null): i32 => (value == null ? 0 : value * 2);
  const triple = (value: i32 | null): i32 => (value != undefined ? value * 3 : 0);
  return [double(null), double(21), triple(null), triple(2)];
}

export function case_narrow_by_typeof(): string[] {
  const show = (value: f64 | null): string => (typeof value === "number" ? `${value * 2}` : "none");
  return [show(1.5), show(null)];
}

export function case_non_null_assertion(): i32 {
  const value = half(30)!;
  return value + 1;
}

export function case_local_variable(): (string | null)[] {
  let name: string | null = null;
  const before = name;
  name = "set";
  const after: string | null = name;
  name = null;
  return [before, after, name];
}

export function case_assigned_in_loop(): i32[] {
  let best: i32 | null = null;
  const seen: i32[] = [];
  for (const value of [3, 9, 4, 12]) {
    if (best === null || value > best) best = value;
    seen.push(best);
  }
  return seen;
}

export function case_compare_with_value(): boolean[] {
  const four = half(8);
  const none = half(1);
  return [four === 4, four === 5, none === 4, none !== 4];
}

export function case_compare_options(): boolean[] {
  return [half(8) === half(8), half(8) === half(10), half(1) === half(3), half(8) === half(3)];
}

export function case_linked_list(): i32[] {
  const list: Node = { value: 1, next: { value: 2, next: { value: 3, next: null } } };
  const values: i32[] = [];
  let sum: i32 = 0;
  const visit = (node: Node | null): void => {
    if (node === null) return;
    values.push(node.value);
    sum += node.value;
    visit(node.next);
  };
  visit(list);
  return [...values, sum];
}

let current: string | null = null;

export let selected: i32 | null = null;

export function case_module_variable(): (string | null)[] {
  const before = current;
  current = "on";
  selected = 7;
  return [before, current];
}

export function case_module_variable_cleared(): string | null {
  const before = current;
  current = null;
  selected = null;
  return before;
}

export function case_elements(): (i32 | null)[] {
  const row: (i32 | null)[] = [1, null, 3];
  row.push(null);
  row[0] = null;
  row[1] = 2;
  return [...row, row.indexOf(null), row.filter((value) => value !== null).length];
}

export function case_tuple(): [i32, null, string | null] {
  const pair: [i32, null, string | null] = [1, null, null];
  return pair;
}

export function case_switch(): string[] {
  const name = (value: i32 | null): string => {
    switch (value) {
      case null:
        return "none";
      case 1:
        return "one";
      default:
        return `${value}`;
    }
  };
  return [name(null), name(1), name(2)];
}

interface Square {
  readonly kind: "square";
  readonly side: i32;
}
interface Circle {
  readonly kind: "circle";
  readonly radius: i32;
}

export function case_union_or_null(): i32[] {
  const size = (shape: Square | Circle | null): i32 => {
    if (!shape) return 0;
    return shape.kind === "square" ? shape.side : shape.radius * 2;
  };
  return [size(null), size({ kind: "square", side: 3 }), size({ kind: "circle", radius: 4 })];
}

export function case_literals_or_null(): ("a" | "b" | null)[] {
  const next = (value: "a" | "b" | null): "a" | "b" | null => (value === null ? "a" : value === "a" ? "b" : null);
  return [next(null), next("a"), next("b")];
}

export function case_function_or_null(): i32[] {
  const call = (fn: ((n: i32) => i32) | null): i32 => (fn === null ? -1 : fn(4));
  return [call(null), call((n) => n * n)];
}

interface Tree {
  left: Tree | null;
  right: Tree | null;
  readonly value: i32;
}

const insert = (tree: Tree | null, value: i32): Tree => {
  if (tree === null) return { value, left: null, right: null };
  if (value < tree.value) tree.left = insert(tree.left, value);
  else tree.right = insert(tree.right, value);
  return tree;
};

export function case_tree(): Tree | null {
  let root: Tree | null = null;
  for (const value of [5, 2, 8, 1]) root = insert(root, value);
  return root;
}

export function case_cursor(): i32[] {
  const list: Node = { value: 1, next: { value: 2, next: { value: 3, next: null } } };
  const values: i32[] = [];
  let at: Node | null = list;
  while (at !== null) {
    values.push(at.value);
    at = at.next;
  }
  return values;
}

export function case_inferred_results(): i32[] {
  const pick = (flag: boolean) => (flag ? 1 : null);
  const three = (n: i32) => {
    if (n === 0) return null;
    if (n === 1) return undefined;
    return n;
  };
  return [pick(true) ?? 9, pick(false) ?? 9, three(0) ?? 9, three(1) ?? 8, three(2) ?? 7];
}

export function case_mapped_to_null(): (i32 | null)[] {
  return [1, 2, 3].map((value) => (value === 2 ? null : value));
}

export function case_reduced_from_null(): (i32 | null)[] {
  const max = (values: i32[]): i32 | null => values.reduce<i32 | null>((best, value) => (best === null || value > best ? value : best), null);
  return [max([]), max([1, 4, 2])];
}

export function case_keyed(): (i32 | null)[] {
  const table: Record<"a" | "b", i32 | null> = { a: 1, b: null };
  const keys: ("a" | "b")[] = ["a", "b"];
  table.a = null;
  table.b = 2;
  return keys.map((key) => table[key]);
}

export function case_logical_values(): (string | null)[] {
  const or = (value: string | null): string | null => value || null;
  const and = (value: string | null): string | null => value && "yes";
  return [or(""), or("x"), and(null), and("x"), and("")];
}

export function case_logical_assignment(): (i32 | null)[] {
  let a: i32 | null = null;
  a ||= 3;
  let b: i32 | null = 0;
  b ||= 4;
  let c: i32 | null = 1;
  c &&= null;
  let d: i32 | null = null;
  d &&= 5;
  return [a, b, c, d];
}

class Cell {
  value: i32 | null = null;
  next: Cell | null = null;
  private last: string | null = null;

  get current(): i32 {
    return this.value ?? -1;
  }
  put(text: string | null): string | null {
    const before = this.last;
    this.last = text;
    return before;
  }
  depth(): i32 {
    return this.next === null ? 1 : 1 + this.next.depth();
  }
}

export function case_class_fields(): (string | null)[] {
  const cell = new Cell();
  const first = cell.current;
  cell.value = 3;
  cell.next = new Cell();
  return [`${first} ${cell.current} ${cell.depth()}`, cell.put("a"), cell.put(null), cell.put("b")];
}
