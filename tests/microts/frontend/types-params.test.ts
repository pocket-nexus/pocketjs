// `T` without `undefined`, which a type parameter cannot express.
import { expect, test } from "bun:test";
import ts from "typescript";
import { type DefId, idOf } from "../../../microts/compiler/support/ids.ts";
import { printTy } from "../../../microts/compiler/types/print.ts";
import { typesFixture } from "./types-fixture.ts";

const f = typesFixture(`
  interface Row { id: i32 }
  function generic<T, O extends i32 | undefined, U extends T, E extends {}, N extends string | null, R extends Row, V extends E>(
    xs: T[], maybeT: T | undefined, maybeE: E | undefined, maybeR: R | undefined, o: O,
    nonNullT: NonNullable<T>, emptyT: T & {}, nonNullO: NonNullable<O>, nonNullU: NonNullable<U>, listT: NonNullable<T>[], listN: NonNullable<N>[],
    nonNullE: NonNullable<E>, emptyR: R & {}, nonNullN: NonNullable<N>, nonNullV: NonNullable<V>, plainT: T, orT: T | undefined,
  ) {
    if (maybeT !== undefined) { const comparedT = maybeT; }
    if (maybeE !== undefined) { const comparedE = maybeE; }
    if (maybeR !== undefined) { const comparedR = maybeR; }
    if (o !== undefined) { const comparedO = o; }
    const assertedT = xs[0]!;
  }
`);
const declaration = f.node("generic");
const parameters = ts.isFunctionDeclaration(declaration) ? (declaration.typeParameters ?? []) : [];
const scope = new Map(
  parameters.flatMap((parameter, i) => {
    const symbol = f.checker.getSymbolAtLocation(parameter.name);
    return symbol === undefined ? [] : [[symbol, idOf<DefId>(i)] as const];
  }),
);
const show = (name: string): string => {
  const node = f.node(name);
  const ty = f.lowering.withTypeParams(scope, () => f.lowering.lower(f.checker.getTypeAtLocation(node), node));
  return printTy(f.types, ty, { paramName: (def) => parameters[def]?.name.text ?? "?" });
};

test.each(["nonNullT", "emptyT", "nonNullO", "nonNullU", "nonNullN", "comparedT", "comparedO", "assertedT"])("%s is rejected", (name) => {
  expect(show(name)).toBe("<error>");
  expect(f.diagnostics().map((text) => text.slice(0, 6))).toEqual(["MT1045"]);
  expect(f.session.diagnostics.all().at(-1)?.help).toMatch(/^constrain the parameter, as in `[TOUN] extends \{\}`$/);
});

test("the message names the parameter and the absent value", () => {
  show("listN");
  expect(f.session.diagnostics.all().at(-1)?.message).toBe("`NonNullable<N>` is `N` without `null`, and `N` can be a type that contains `null`");
  show("listT");
  expect(f.session.diagnostics.all().at(-1)?.message).toBe(
    "`NonNullable<T>` is `T` without `undefined`, and `T` can be a type that contains `undefined`",
  );
  f.diagnostics();
});

test.each([
  ["nonNullE", "E"],
  ["emptyR", "R"],

  ["nonNullV", "V"],
  ["comparedE", "E"],
  ["comparedR", "R"],
  ["plainT", "T"],
  ["orT", "T | undefined"],
])("%s is the parameter", (name, printed) => {
  expect(show(name)).toBe(printed);
  expect(f.diagnostics()).toEqual([]);
});
