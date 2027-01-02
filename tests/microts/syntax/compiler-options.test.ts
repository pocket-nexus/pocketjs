// The options that decide the types of expressions do not depend on the application's tsconfig.
import { expect, test } from "bun:test";
import ts from "typescript";
import { printTy } from "../../../microts/compiler/types/print.ts";
import { typesFixture } from "../frontend/types-fixture.ts";

const SOURCE = `
  declare const xs: i32[]; declare const plain: number[]; declare const pair: [i32, string];
  const first = xs[0]; const number = plain[0]; const inside = pair[1];
  declare const maybe: string | undefined; const kept = maybe;
`;

test.each([
  ["no tsconfig below the root of the repository", undefined],
  ["the options turned off", `"noUncheckedIndexedAccess": false, "strict": false, "strictNullChecks": false`],
  ["strictNullChecks alone turned off", `"strictNullChecks": false`],
])("an indexed read is optional with %s", (_, options) => {
  const files: Record<string, string> =
    options === undefined ? {} : { "tsconfig.json": `{ "extends": "../../../../tsconfig.json", "compilerOptions": { ${options} } }` };
  const f = typesFixture(SOURCE, { files });
  const typeOf = (name: string): ts.Type => f.checker.getTypeAtLocation(f.node(name));
  const show = (name: string): string => printTy(f.types, f.lowering.lower(typeOf(name), f.node(name), { plainNumber: "inferred" }));

  const read = typeOf("number");
  expect(read.isUnion() && read.types.some((member) => (member.flags & ts.TypeFlags.Undefined) !== 0)).toBe(true);
  expect(f.lowering.lower(typeOf("first"), f.node("first"))).toBe(f.types.option(f.types.i32));
  expect(["number", "inside", "kept"].map(show)).toEqual(["f64 | undefined", "string", "string | undefined"]);
});
