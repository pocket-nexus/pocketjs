// Unions and type parameters made smaller by a test.
import type { f64, i32 } from "@pocketjs/framework/solid/std";

type Shape = { kind: "dot" } | { kind: "box"; w: f64; h: f64 } | { kind: "disc"; r: f64 };

const shapes: Shape[] = [{ kind: "dot" }, { kind: "box", w: 2, h: 3 }, { kind: "disc", r: 4 }];

function height(shape: Shape | undefined): f64 {
  if (shape?.kind !== "box") return -1;
  return shape?.h ?? 0;
}

export function case_union_behind_a_question_mark(): string {
  const box = shapes.find((shape): shape is Extract<Shape, { kind: "box" }> => shape.kind === "box");
  const disc = shapes.find((shape) => shape.kind === "disc");
  const radius = disc?.kind === "disc" ? disc?.r : 0;
  return `${box?.h} ${radius} ${height(shapes[1])} ${height(shapes[0])} ${height(undefined)}`;
}

function firstOr<T extends {}>(xs: readonly T[], other: T): T {
  const x = xs[0];
  if (x === undefined) return other;
  const found = x;
  return found;
}

function best<T extends { score: f64 }>(xs: readonly T[]) {
  let top = xs[0];
  if (top === undefined) return undefined;
  for (const x of xs) if (x.score > top.score) top = x;
  const held = top;
  return held;
}

export function case_type_parameter_that_is_present(): string {
  const n: i32 = firstOr([3, 4], 0);
  return `${n + 1} ${firstOr([], "none")} ${best([{ score: 1, name: "a" }, { score: 2, name: "b" }])?.name}`;
}
