// Positions that are integers in fields, module-level variables and shared variables: which
// reads give one position, and what ends that. Each program takes an element out, replaces an
// element, and writes what it took: it is accepted when the two are one element, and when
// they are two in every execution. The programs of one test are the functions of one module.

import { expect, test } from "bun:test";
import { analyse } from "./alias-kit.ts";

const TYPES = `interface P { n: i32 } interface At { h: i32 } interface R { xs: P[]; h: i32; n: i32; in: At }
const made = (): R => ({ xs: [{ n: 1 }, { n: 2 }, { n: 3 }], h: 1, n: 2, in: { h: 1 } });
const set = (r: R, h: i32): void => { r.h = h; }; const look = (r: R): i32 => r.h + r.n; const free = (r: R): void => { r.n = 0; r.in.h = 0; };
let at: i32 = 1; const move = (): void => { at = 2; };
`;

/** The bodies that are accepted. */
function accepted(bodies: readonly string[]): readonly string[] {
  const first = TYPES.split("\n").length;
  const functions = bodies.map((body, i) => `export function f${i}(b: boolean, k: i32): i32 { const r = made(); const q = r.in; let i: i32 = k; const rs = [made(), made()]; ${body} return r.xs.length + r.xs[0]!.n + i + q.h + rs[0]!.xs[0]!.n; }`);
  const { aliases } = analyse(TYPES + functions.join("\n"));
  const lines = new Set(aliases.diagnostics.map(({ primary }) => aliases.lowered.session.sources.lineColumn(primary).line));
  return bodies.filter((_, i) => !lines.has(first + i));
}

/** An element is named at the first position, and the one at the second position is replaced. */
function taken([first, second, between = ""]: readonly [first: string, second: string, between?: string]): string {
  return `const v = r.xs[${first}]!; ${between} r.xs[${second}] = { n: 9 }; v.n = 5;`;
}

function expectAccepted(all: readonly string[], expected: readonly string[]): void {
  expect(accepted(all)).toEqual(expected);
}

test("two reads of one slot give one position", () => {
  const one = ([["r.h", "r.h"], ["r.h - 1", "r.h - 1"], ["r.h + 1", "1 + r.h"], ["r.in.h", "r.in.h"], ["r.in.h", "q.h"], ["at", "at"], ["at + 1", "at + 1"]] as const).map(taken);
  const other = ([["r.h", "r.n"], ["r.h", "r.in.h"], ["r.h", "at"], ["r.h", "1"], ["r.h + 1", "r.n - 1"]] as const).map(taken);
  expectAccepted([...one, ...other], one);
});

test("the slot of a position does not depend on a position", () => {
  const named = "const e = rs[k]!; const v = e.xs[e.h]!; e.xs[e.h] = { n: 9 }; v.n = 5;";
  expectAccepted(["const v = rs[k]!.xs[rs[k]!.h]!; rs[k]!.xs[rs[k]!.h] = { n: 9 }; v.n = 5;", named], [named]);
});

test("a write that can reach the slot ends it", () => {
  const changes = ["r.h = 2;", "r.h = k;", "r.h = r.n - 1;", "r.h *= 2;", "if (b) r.h = 0;", "set(r, 2);", "if (b) set(r, 2);", "const s = r; s.h = 2;", "while (r.h < 2) { r.h++; }", "const f = (): void => { r.h = 2; }; f();", "[1].forEach((x) => { r.h = x; });"];
  const inner = ["r.in = { h: 2 };", "q.h = 2;", "free(r);"];
  const shared = ["at = 2;", "move();", "if (b) at++;"];
  expectAccepted([...changes.map((change) => taken(["r.h", "r.h", change])), ...inner.map((change) => taken(["r.in.h", "r.in.h", change])), ...shared.map((change) => taken(["at", "at", change]))], []);
});

test("other writes and calls do not", () => {
  const all = ["r.n = 5;", "r.in.h = 0;", "look(r);", "free(r);", "at = 2;", "move();", "i++;", "r.xs.push({ n: 4 });", "if (b) r.n = 0; else free(r);", "set(rs[0]!, 2);", "while (i < 9) { i++; }"].map((change) => taken(["r.h", "r.h", change]));
  expectAccepted(all, all);
});

test("the number a slot gets is the position of later reads", () => {
  const all = ([["r.h", "r.h - 1", "r.h++;"], ["r.h - 1", "r.h", "r.h -= 1;"], ["r.h", "r.h + 2", "r.h = r.h - 2;"], ["r.h", "r.h", "r.h = r.h;"], ["r.h", "r.n", "r.n = r.h;"], ["2", "r.h", "r.h = 2;"], ["i", "r.h", "r.h = i;"], ["r.h", "i", "i = r.h;"], ["at", "at + 1", "at--;"]] as const).map(taken);
  expectAccepted(all, all);
});

test("the number stays when the variable it came from changes", () => {
  const same = [taken(["i", "r.h", "r.h = i; i = 0;"]), `r.h = i; ${taken(["r.h", "r.h", "i = 0;"])}`, `r.h = i; i++; ${taken(["r.h", "i - 1"])}`];
  // Both come from `i`, which has another value at the second position.
  expectAccepted([...same, `r.h = i; i = 0; ${taken(["r.h", "i"])}`], same);
});

test("the number belongs to one record, also when the position of the record changes", () => {
  const body = (change: string): string => `const a = rs[i]!; const h = a.h; ${change} const c = rs[i]!; ${taken(["h", "c.h"])}`;
  expectAccepted(["", "i = 1;", "i++;", "rs.reverse();", "rs.unshift(made());"].map(body), [body("")]);
});

test("the help at a computed position says how to make it known", () => {
  const { aliases } = analyse(`${TYPES}export function main(r: R): i32 { const v = r.xs[(r.h + 1) % r.n]!; r.xs[(r.h + 1) % r.n] = { n: 9 }; v.n = 5; return r.xs[0]!.n; }`);
  expect(aliases.diagnostics.map(({ code, help }) => [code, help])).toEqual([["MT7030", expect.stringContaining("bind the position to a `const`")]]);
});

test("the number of a slot is known until those of many others have been found", () => {
  const between = (count: number): readonly string[] => {
    const fields = Array.from({ length: count }, (_, i) => `f${i}`);
    const type = `interface P { n: i32 } interface W { xs: P[]; h: i32; ${fields.map((name) => `${name}: i32`).join("; ")} }`;
    return analyse(`${type} export function main(w: W): i32 { const v = w.xs[w.h]!; ${fields.map((name) => `w.${name} = 1;`).join(" ")} w.xs[w.h] = { n: 9 }; v.n = 5; return w.xs.length; }`).errors;
  };
  expect(between(40)).toEqual([]);
  expect(between(80)).toHaveLength(1);
  expect(between(80)[0]).toStartWith("MT7030");
});

test("thousands of fields that are written once", () => {
  const fields = Array.from({ length: 3000 }, (_, i) => `f${i}`);
  const main = `export function main(): i32 { const w: W = { ${fields.map((name) => `${name}: 0`).join(", ")} }; ${fields.map((name) => `w.${name} += 1;`).join(" ")} return w.f0; }`;
  expect(analyse(`interface W { ${fields.map((name) => `${name}: i32`).join("; ")} } ${main}`).errors).toEqual([]);
}, 5_000);
