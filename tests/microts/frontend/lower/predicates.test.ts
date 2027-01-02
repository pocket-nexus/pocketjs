// What a narrowing by a type predicate rests on. "flow": the body of the predicate tests what its type
// states, so the narrowing needs no test of its own. "claim": it does not.
import { expect, test } from "bun:test";
import { accepted, lowerSource } from "./kit.ts";

const SHAPE = `type Shape = { kind: "circle"; r: i32 } | { kind: "square"; s: i32 } | { kind: "dot" };
type Circle = Extract<Shape, { kind: "circle" }>;
`;

/** The proofs of the narrowings of `main`, which narrows with the predicate `is`. */
function proofs(predicate: string, use = "return is(x) ? x.r : 0;"): readonly string[] {
  const lowered = lowerSource(`${SHAPE}${predicate}\nexport function main(x: Shape): i32 { ${use} }`);
  accepted(lowered);
  return [...lowered.def("main").matchAll(/narrow<\w+,(\w+)>/g)].map(([, proof]) => proof ?? "");
}

test("a predicate that tests the tag is a proof", () => {
  expect(proofs(`const is = (x: Shape): x is Circle => x.kind === "circle";`)).toEqual(["flow"]);
  expect(proofs(`function is(x: Shape): x is Circle { return x.kind !== "square" && x.kind !== "dot"; }`)).toEqual(["flow"]);
  expect(proofs(`const first = (x: Shape): x is Circle => x.kind === "circle"; const is = (x: Shape): x is Circle => first(x);`)).toEqual(["flow"]);
});

test("a predicate whose body does not exclude the other members is a claim", () => {
  expect(proofs(`const is = (x: Shape): x is Circle => true;`)).toEqual(["claim"]);
  expect(proofs(`const is = (x: Shape): x is Circle => x.kind !== "square";`)).toEqual(["claim"]);
});

// The checker takes "no" to mean that the value is none of the type, which a circle with r = 1 contradicts.
test("a predicate that also says no to values of its type is a claim", () => {
  expect(proofs(`const is = (x: Shape): x is Circle => x.kind === "circle" && x.r > 5;`)).toEqual(["claim"]);
});

test("an assertion function is a proof when it throws for the other members", () => {
  const use = "is(x); return x.r;";
  expect(proofs(`function is(x: Shape): asserts x is Circle { if (x.kind !== "circle") throw new Error("no"); }`, use)).toEqual(["flow"]);
  expect(proofs(`function is(x: Shape): asserts x is Circle {}`, use)).toEqual(["claim"]);
});

test("a test written in the function itself is a proof", () => {
  expect(proofs(`const is = 1;`, `return x.kind === "circle" ? x.r : 0;`)).toEqual(["flow"]);
});
