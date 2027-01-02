// A chain of many objects is built in a loop and released. No walk over it uses the stack
// for each object.
import type { i32 } from "@pocketjs/framework/solid/std";

interface Node {
  v: i32;
  next: Node | null;
}

function chain(length: i32): Node | null {
  let head: Node | null = null;
  for (let i: i32 = 0; i < length; i++) head = { v: i, next: head };
  return head;
}

export function case_local(): i32 {
  const head = chain(200000);
  return head === null ? 0 : head.v;
}

let kept: Node | null = null;

export function case_module_level(): i32 {
  for (let i: i32 = 0; i < 200000; i++) kept = { v: i, next: kept };
  const last = kept === null ? 0 : kept.v;
  kept = null;
  return last;
}

// The state still holds the chain when the program ends.
export function case_kept_to_the_end(): i32 {
  kept = chain(200000);
  return kept === null ? 0 : kept.v;
}

export function case_replaced_tail(): i32 {
  const head: Node = { v: -1, next: chain(200000) };
  const before = head.next === null ? 0 : head.next.v;
  head.next = { v: 5, next: null };
  return before + head.next.v;
}

type List = { kind: "cons"; head: i32; tail: List } | { kind: "nil" };

export function case_union(): i32 {
  let list: List = { kind: "nil" };
  for (let i: i32 = 0; i < 200000; i++) list = { kind: "cons", head: i, tail: list };
  return list.kind === "cons" ? list.head : -1;
}

interface Edge {
  weight: i32;
  to: Place | null;
}

interface Place {
  name: string;
  out: Edge | null;
}

// Two types hold each other.
export function case_two_types(): string {
  let place: Place = { name: "end", out: null };
  for (let i: i32 = 0; i < 100000; i++) place = { name: `p${i}`, out: { weight: i, to: place } };
  return place.name;
}

interface Row {
  id: i32;
  first: Cell | null;
  below: Row | null;
}

interface Cell {
  text: string;
  right: Cell | null;
  inside: Row | null;
}

// The chain goes through each of the links in turn.
export function case_links_in_turn(): i32 {
  let row: Row = { id: -1, first: null, below: null };
  for (let i: i32 = 0; i < 60000; i++) {
    if (i % 3 === 0) row = { id: i, first: null, below: row };
    else row = { id: i, first: { text: "c", right: { text: "d", right: null, inside: row }, inside: null }, below: null };
  }
  return row.id;
}

type Expr = { kind: "num"; value: i32 } | { kind: "neg"; of: Expr } | { kind: "run"; body: Stmt };
type Stmt = { kind: "give"; value: Expr } | { kind: "both"; a: Stmt; b: Stmt };

// An expression without a place for an expression, and a statement without one for a statement.
export function case_unions_in_turn(): string {
  let expr: Expr = { kind: "num", value: 1 };
  for (let i: i32 = 0; i < 60000; i++) expr = { kind: "run", body: { kind: "give", value: expr } };
  const both: Stmt = { kind: "both", a: { kind: "give", value: expr }, b: { kind: "give", value: { kind: "neg", of: { kind: "num", value: 2 } } } };
  return both.b.kind;
}

// The values of the chain are found in its order.
export function case_walked(): i32 {
  let sum: i32 = 0;
  for (let at = chain(20000); at !== null; at = at.next) sum = (sum * 3 + at.v) % 1009;
  return sum;
}
