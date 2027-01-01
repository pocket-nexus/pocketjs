// The nominal types: names, layouts, boxes and the lowering of function types.
// Each test lowers a TypeScript program; one TypeScript check takes a part of a second.

import { describe, expect, test } from "bun:test";
import type { SumDef } from "../../../microts/compiler/mir/nodes.ts";
import { printTy } from "../../../microts/compiler/types/print.ts";
import { lowerToMir, prepare } from "../../../microts/compiler/lower/program.ts";
import { analyse, compileCase } from "./kit.ts";

interface Layouts {
  /** "Name { field: type, … }" per struct; a boxed field has a "*" before its type. */
  readonly structs: readonly string[];
  readonly enums: readonly string[];
  readonly unions: readonly string[];
  readonly newtypes: readonly string[];
  readonly sums: readonly SumDef[];
}

/** The tables before the first body, with the boxes decided. */
function layouts(source: string): Layouts {
  const { b, tys, types } = prepare(analyse(source));
  tys.finish();
  const nominal = b.types;
  const show = ({ name, ty, boxed }: { readonly name: string; readonly ty: Parameters<typeof printTy>[1]; readonly boxed: boolean }) => {
    const { kind } = types.get(ty);
    return `${name}: ${boxed ? "*" : ""}${kind}`;
  };
  const list = (name: string, items: readonly string[]) => `${name} { ${items.join(", ")} }`;
  return {
    structs: [...nominal.structs.values()].map(({ name, fields }) => list(name, fields.map(show))),
    enums: [...nominal.enums.values()].map(({ name, variantNames }) => list(name, variantNames)),
    unions: [...nominal.unions.values()].map(({ name, variantNames }) => list(name, variantNames)),
    newtypes: [...nominal.newtypes.values()].map(({ name }) => name),
    sums: [...nominal.sums],
  };
}

const variants = ({ variants: all }: SumDef) => all.map(({ name, fields }) => `${name}(${fields.map((field) => `${field.boxed ? "*" : ""}${field.name}`).join(", ")})`);

describe("names", () => {
  test("a declared name is kept, and an anonymous shape is named by its location", () => {
    const { structs } = layouts(`
      interface Point { x: i32; y: i32 }
      export let origin: Point = { x: 0, y: 0 };
      export let window = { width: 1 as i32, corner: { dx: 2 as i32 } };
      export function size(box: { w: i32 }): i32 { return box.w; }
    `);
    expect(structs).toEqual([
      "Point { x: int, y: int }",
      "Window { width: int, corner: object }",
      "WindowCorner { dx: int }",
      "SizeBox { w: int }",
    ]);
  });

  test("a declared name wins over a derived one, and a second type of one name gets a number", () => {
    const { structs } = layouts(`
      export let point = { a: 1 as i32 };
      interface Point { x: i32 }
      export let other: Point = { x: 0 };
      function local(): i32 { type Point = { z: f32 }; const p: Point = { z: 1 }; return 0; }
      export const n: i32 = local();
    `);
    expect(structs).toEqual(["Point { x: int }", "Point2 { z: float }", "Point3 { a: int }"]);
  });

  test("an enum has one name per variant, whatever text the variant is", () => {
    const { enums } = layouts(`
      type Mode = "idle" | "run now" | "";
      type Level = 0 | 1 | -2;
      export let mode: Mode = "idle";
      export let level: Level = 1;
    `);
    expect(enums).toEqual(["Mode { idle, run now, empty }", "Level { n0, n1, neg2 }"]);
  });

  test("a union has a struct per member and a variant per tag", () => {
    const { unions, structs } = layouts(`
      type Shape = { kind: "circle"; r: f32 } | { kind: "box"; w: f32; h: f32 };
      export function area(s: Shape): f32 { return 1; }
    `);
    expect(unions).toEqual(["Shape { circle, box }"]);
    expect(structs).toEqual(["ShapeCircle { kind: enum, r: float }", "ShapeBox { kind: enum, w: float, h: float }"]);
  });

  test("a newtype and the types inside arrays, options and tuples are found", () => {
    const { structs, newtypes } = layouts(`
      interface Cell { v: i32 }
      interface Row { cells: Cell[]; note?: { text: string }; pair: [Px, { k: i32 }] }
      export function first(rows: Row[] | undefined): i32 { return 1; }
    `);
    expect(structs).toEqual(["Row { cells: array, note: option, pair: tuple }", "Cell { v: int }", "RowNote { text: str }", "RowPair1 { k: int }"]);
    expect(newtypes).toEqual(["Px"]);
  });

  test("two runs give one result", () => {
    const source = `export let a = { x: 1 as i32, f: { y: 1 as i32 } }; export let b = { z: [{ q: "s" }] };`;
    expect(layouts(source)).toEqual(layouts(source));
  });
});

describe("boxes", () => {
  test("the back edge of a recursive shape is boxed; an array needs no box", () => {
    const { structs } = layouts(`
      interface Tree { v: i32; kids: Tree[] }
      interface List { v: i32; next?: List }
      export function f(t: Tree, l: List): i32 { return 1; }
    `);
    expect(structs).toEqual(["Tree { v: int, kids: array }", "List { v: int, next: *option }"]);
  });

  test("a cycle of two shapes has one box", () => {
    const { structs } = layouts(`
      interface A { b?: B }
      interface B { a?: A; n: i32 }
      export function f(a: A): i32 { return 1; }
    `);
    expect(structs).toEqual(["A { b: *option }", "B { a: option, n: int }"]);
  });

  test("a recursion through the member of a union is boxed in the member", () => {
    const { structs } = layouts(`
      type Expr = { kind: "num"; v: f32 } | { kind: "neg"; of: Expr };
      export function f(e: Expr): i32 { return 1; }
    `);
    expect(structs).toEqual(["ExprNeg { kind: enum, of: *union }", "ExprNum { kind: enum, v: float }"]);
  });
});

describe("functions inside types", () => {
  test("a function becomes the sum of its class: one variant per member, its captures are the fields", () => {
    const { sums, structs } = layouts(`
      interface Job { run: () => i32 }
      function two(): i32 { return 2; }
      export function f(n: i32): i32 {
        const jobs: Job[] = [{ run: () => n }, { run: two }, { run: () => 3 }];
        return 1;
      }
    `);
    expect(structs).toEqual(["Job { run: sum }"]);
    expect(sums.map(({ name }) => name)).toEqual(["JobRunFn"]);
    expect(sums.map(variants)).toEqual([["lambda(n)", "two()", "lambda2()"]]);
  });

  test("the classes of two locations of one type are two sums", () => {
    const { sums } = layouts(`
      export function f(a: i32, b: i32): i32 {
        let p: () => i32 = () => a;
        let q: () => i32 = () => b;
        p = p; q = q;
        return 1;
      }
    `);
    expect(sums.map(({ name }) => name)).toEqual(["FPFn", "FQFn"]);
  });

  test("arrays, options and tuples have the sum inside", () => {
    const { b, tys, types, program } = prepare(
      analyse(`
        export function f(a: i32): i32 {
          let many: (() => i32)[] = [() => a];
          let maybe: (() => i32) | undefined = () => a;
          let pair: [i32, () => string] = [1, () => "x"];
          many = many; maybe = maybe; pair = pair;
          return 1;
        }
      `),
    );
    const kinds = [...program.locals.entries()].filter(([, { name }]) => name !== "a" && name !== "").map(([id, { name }]) => {
      const root = tys.local(id);
      return `${name}: ${[...types.reachable(root)].map((ty) => types.get(ty).kind).join(" ")}`;
    });
    expect(kinds).toEqual(["many: array sum", "maybe: option sum", "pair: tuple int sum"]);
    expect(b.types.sums.length).toBe(3);
  });

  test("a recursive shape with a function has an identity of its own, and its closure can hold the shape", () => {
    const { structs, sums } = layouts(`
      interface Node { v: i32; next?: Node; run: () => i32 }
      export function f(n: Node): i32 { return 1; }
      export function g(): i32 {
        const a: Node = { v: 1, run: () => 1 };
        const b: Node = { v: 2, next: a, run: () => a.v };
        return f(b);
      }
    `);
    expect(structs).toEqual(["Node { v: int, next: *option, run: sum }"]);
    expect(sums.map(variants)).toEqual([["lambda()", "lambda2(*a)"]]);
  });

  test("one interner takes the types of two lowerings", () => {
    const input = analyse(`
      interface Node { v: i32; next?: Node; run: () => i32 }
      export function f(): i32 { const a: Node = { v: 1, run: () => 1 }; return a.v; }
    `);
    const [first, second] = [lowerToMir(input), lowerToMir(input)];
    expect([...second.types.structs.values()]).toEqual([...first.types.structs.values()]);
  });
});

test("a struct is registered when a body is the first to use its type", () => {
  const { call, program } = compileCase(`
    interface P { x: i32 }
    function x(p: P): i32 { return p.x; }
    export function f(): i32 { return x({ x: 4 }); }
  `);
  expect(call("f")).toBe("4");
  expect([...program.types.structs.values()].map(({ name }) => name)).toEqual(["P"]);
});
