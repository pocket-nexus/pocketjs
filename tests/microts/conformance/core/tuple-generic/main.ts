// The element types of a tuple parameter are type parameters, and the argument is a tuple literal.
import type { f64, i32 } from "@pocketjs/framework/solid/std";

function second<A, B>(pair: [A, B]): B {
  return pair[1];
}

function inner<A, B>(holder: { pair: [A, B]; n: i32 }): B {
  return holder.pair[1];
}

function count<A, B>(pairs: [A, B][]): i32 {
  return pairs.length;
}

function last<A>(pair: [A, A]): A {
  return pair[1];
}

export function case_two_types(): string {
  return second([1, "z"]);
}

export function case_one_type(): i32 {
  return last([1, 2]);
}

export function case_in_a_field(): string {
  return inner({ pair: [1, "z"], n: 1 });
}

export function case_in_an_array(): i32 {
  return count([[1, "z"], [2, "y"]]);
}

export function case_literal_beside_float(): [f64, f64] {
  const x: f64 = 0.5;
  return [last([x, 1]), last([1, x])];
}

export function case_object(): i32 {
  return second([1, { n: 2 as i32 }]).n;
}
