// The time of the frontend grows with the size of a program.

import { expect, test } from "bun:test";
import { monomorphise } from "../../../microts/compiler/analysis/instantiate.ts";
import { accepted, lowerSource } from "./lower/kit.ts";

const COUNT = 4_000;
const lines = (count: number, line: (i: number) => string, separator = "\n"): string => Array.from({ length: count }, (_, i) => line(i)).join(separator);

/** Four generic functions, each used with 1,000 types, and the types. */
const declarations = `
  ${lines(4, (i) => `function id${i}<T>(x: T): T { return x; }`)}
  ${lines(COUNT, (i) => `interface I${i} { a${i}: i32 }`)}
`;
const use = (i: number): string => `id${i % 4}<I${i}>({ a${i}: ${i} }).a${i}`;

/** The instances of the four functions. */
function instances(source: string): number {
  const lowered = lowerSource(source);
  const { origins, program } = monomorphise(accepted(lowered), lowered.types, lowered.session.diagnostics);
  expect(lowered.session.diagnostics.errorCount).toBe(0);
  return [...program.defs].filter(({ id, kind }) => kind === "fn" && origins.get(id).typeArgs.length > 0).length;
}

test("4,000 generic calls in 400 functions", () => {
  const source = `${declarations}
    ${lines(400, (f) => `export function use${f}(): i32 { return ${lines(10, (i) => use(f * 10 + i), " + ")}; }`)}
  `;
  expect(instances(source)).toBe(COUNT);
}, 4_000);

// The checker of TypeScript walks the operators around a name to find its scope, so its time for
// one expression is quadratic in the number of terms. The frontend asks once for each name.
test("2,000 generic calls in one expression", () => {
  const count = COUNT / 2;
  expect(instances(`${declarations} export function use(): i32 { return ${lines(count, use, " + ")}; }`)).toBe(count);
}, 5_000);
