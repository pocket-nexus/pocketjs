// `equals` compares the parts of two values of any type.
import { type f64, type i32, equals } from "@pocketjs/framework/solid/std";

type Shape = { kind: "none" } | { kind: "dot"; at: [i32, i32] } | { kind: "poly"; points: { x: f64; y: f64 }[]; name?: string };

interface Tree { v: i32; kids: Tree[]; up: Tree | null }

const dot = (x: i32): Shape => ({ kind: "dot", at: [x, 1] });
const poly = (name?: string): Shape => (name === undefined ? { kind: "poly", points: [{ x: 0.5, y: 1 }] } : { kind: "poly", points: [{ x: 0.5, y: 1 }], name });
const tree = (v: i32, ...kids: Tree[]): Tree => ({ v, kids, up: null });

export function case_union(): boolean[] {
  const none: Shape = { kind: "none" };
  return [equals(none, none), equals(dot(1), none), equals(dot(1), dot(1)), equals(dot(1), dot(2)), equals(poly(), poly()), equals(poly("a"), poly()), equals(poly("a"), poly("a"))];
}

export function case_recursive(): boolean[] {
  return [equals(tree(1, tree(2)), tree(1, tree(2))), equals(tree(1, tree(2)), tree(1, tree(3))), equals(tree(1), tree(1, tree(1)))];
}

export function case_options(): boolean[] {
  const xs: (i32 | undefined)[] = [1, undefined];
  const ys: (i32 | undefined)[] = [1, 2];
  return [equals(xs, [1, undefined]), equals(xs, ys), equals(ys, ys)];
}

export function case_nested_arrays(): boolean[] {
  const a: string[][] = [["a"], []];
  return [equals(a, [["a"], []]), equals(a, [["a"]]), equals(a, [["b"], []])];
}

export function case_scalars(): boolean[] {
  return [equals("a", "a"), equals(1.5, 1.5), equals(true as boolean, false)];
}

export function case_array_of_unions(): boolean[] {
  const a = [dot(1), poly()];
  const b = [dot(1), poly()];
  const same = equals(a, b);
  b.pop();
  return [same, equals(a, b)];
}
