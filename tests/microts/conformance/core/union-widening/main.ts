// A value of a union of some members is used where a union of more members is expected.
import type { f64, i32 } from "@pocketjs/framework/solid/std";

interface Circle { kind: "circle"; r: f64 }
interface Square { kind: "square"; side: f64; tag: string }
interface Line { kind: "line"; to: i32[] }

type Solid = Circle | Square;
type Shape = Solid | Line;

const area = (s: Shape): f64 => (s.kind === "circle" ? 3 * s.r * s.r : s.kind === "square" ? s.side * s.side : -1);
const solid = (round: boolean): Solid => (round ? { kind: "circle", r: 2 } : { kind: "square", side: 3, tag: "q" });

export function case_argument(): f64[] {
  return [area(solid(true)), area(solid(false))];
}

export function case_local(): Shape[] {
  const a: Shape = solid(true);
  const b: Shape = solid(false);
  return [a, b];
}

export function case_returned(): Shape {
  const wide = (s: Solid): Shape => s;
  return wide(solid(false));
}

export function case_field(): { at: Shape } {
  return { at: solid(false) };
}

export function case_array_item(): Shape[] {
  const line: Shape = { kind: "line", to: [1, 2] };
  return [line, solid(true)];
}

export function case_array(): f64 {
  const solids: Solid[] = [solid(true), solid(false)];
  const shapes: readonly Shape[] = solids;
  let t: f64 = 0;
  for (const s of shapes) t += area(s);
  return t;
}

export function case_option(): string {
  const pick = (n: i32): Solid | undefined => (n > 0 ? solid(true) : undefined);
  const show = (s: Shape | undefined): string => (s === undefined ? "none" : s.kind);
  return show(pick(1)) + show(pick(0));
}

export function case_assigned(): f64 {
  let s: Shape = { kind: "line", to: [] };
  s = solid(false);
  return area(s);
}

export function case_narrowed(): f64[] {
  const size = (s: Shape): f64 => {
    if (s.kind === "line") return -1;
    const inner: Solid = s;
    return area(inner);
  };
  return [size({ kind: "line", to: [1] }), size({ kind: "circle", r: 1 }), size({ kind: "square", side: 2, tag: "" })];
}

export function case_coalesced(): Shape {
  const pick = (n: i32): Solid | undefined => (n > 0 ? solid(true) : undefined);
  const line: Line = { kind: "line", to: [4] };
  return pick(0) ?? line;
}

export function case_conditional(): string[] {
  const choose = (n: i32): Shape => (n > 0 ? solid(true) : { kind: "line", to: [n] });
  return [choose(1).kind, choose(0).kind];
}

export function case_part_of_another_union(): f64[] {
  const f = (s: Shape): Circle | Square | { kind: "dot" } => {
    if (s.kind === "line") return { kind: "dot" };
    return s;
  };
  return [f({ kind: "line", to: [] }), f(solid(true))].map((s) => (s.kind === "circle" ? s.r : -1));
}
