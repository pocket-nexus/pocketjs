// Variables that name a part of another object: a write through one name is visible through
// every other. Lowers one program per group.

import { expect, test } from "bun:test";
import { agree, type Call } from "./intrinsic-kit.ts";
import { expectMir } from "./kit.ts";

test("a write through an alias is visible in the object, and the other way round", () => {
  const { text } = agree(
    `
    interface P { x: i32; y: i32 }
    interface U { at: P; path: P[]; grid: i32[][] }
    export function through(u: U): U { const p = u.at; p.x = 9; return u; }
    export function around(u: U): i32 { const p = u.at; u.at.x = 9; return p.x; }
    export function element(u: U, i: i32): U { const p = u.path[i]!; i = 0; p.x += 10; p.y = p.x; return u; }
    export function nested(u: U, i: i32): U { const path = u.path; const last = path[path.length - 1]!; last.y = i; const row = u.grid[i]!; row.push(5); row[0] = -1; return u; }
    export function read(u: U): i32 { const p = u.at; return p.x + p.y; }
    export function swap(u: U): U { const { x, y } = u.at; u.at.x = y; u.at.y = x; return u; }
    `,
    ["through", "around", "read", "swap"]
      .map((fn): Call => [fn, "{at:{x:1,y:2},path:[],grid:[]}"])
      .concat(["element", "nested"].flatMap((fn) => ["0", "1"].map((i): Call => [fn, "{at:{x:1,y:2},path:[{x:1,y:1},{x:2,y:2}],grid:[[1],[2,3]]}", i]))),
  );
  expectMir(
    text,
    `
    // CHECK-LABEL: fn @through.value(
    // CHECK: let _1:p: &mut P = ref mut _0.at
    // CHECK-NEXT: _1.x = 9i32
    // The index keeps the value it had at the declaration.
    // CHECK-LABEL: fn @element.value(
    // CHECK: let [[I:_[0-9]+]]{{.*}} = read _1
    // CHECK: ref mut _0.path[read [[I]]]
    `,
  );
  expect(text).not.toContain("clone");
});

test("an element that can be absent is a name once it is known to be there", () => {
  const { text } = agree(
    `
    interface P { x: i32; tag?: string }
    interface O { best?: P; list: P[] }
    export function element(ps: P[], i: i32): P[] { const p = ps[i]; if (p !== undefined) { p.x = 9; p.tag = "t"; } return ps; }
    export function early(ps: P[], i: i32): P[] { const p = ps[i]; if (!p) return []; p.x += 1; ps[i]!.x *= 2; return ps; }
    export function property(o: O): O { const b = o.best; if (b) b.x = 3; return o; }
    export function chain(o: O, i: i32): O { const p = o.list[i]; p?.x; if (p?.tag !== undefined) p.tag = "was"; return o; }
    export function value(ps: P[], i: i32): P | undefined { const p = ps[i]; if (p !== undefined) p.x = 9; return p; }
    export function isThere(ps: P[], i: i32): boolean { const p = ps[i]; return p !== undefined; }
    `,
    [
      ...["element", "early", "value", "isThere"].flatMap((fn) => ["0", "1", "2", "-1"].map((i): Call => [fn, "[{x:1},{x:2}]", i])),
      ["property", "{list:[]}"],
      ["property", "{best:{x:1},list:[]}"],
      ["chain", '{list:[{x:1,tag:"a"},{x:2}]}', "0"],
      ["chain", '{list:[{x:1,tag:"a"},{x:2}]}', "1"],
      ["chain", '{list:[{x:1,tag:"a"},{x:2}]}', "5"],
    ],
  );
  expectMir(
    text,
    `
    // The index is tested once, where the variable is declared.
    // CHECK-LABEL: fn @element.value(
    // CHECK: [[P:_[0-9]+]]{{.*}} = lt read
    // CHECK: if read
    // CHECK: _0[read {{_[0-9]+}}].x = 9i32
    `,
  );
});

test("the best element so far, in a variable that is assigned", () => {
  agree(
    `
    interface P { x: i32 }
    export function best(ps: P[]): i32[] { let best = ps[0]!; for (const p of ps) if (p.x > best.x) best = p; return [best.x]; }
    export function smallest(ps: P[]): P | undefined { let found: P | undefined; for (const p of ps) if (found === undefined || p.x < found.x) found = p; return found; }
    `,
    [
      ["best", "[{x:1},{x:5},{x:2}]"],
      ["smallest", "[{x:3},{x:1},{x:2}]"],
      ["smallest", "[]"],
    ],
  );
});

test("a mut argument: a local, a field, an element, module state and a new value", () => {
  const { text } = agree(
    `
    interface P { x: i32 }
    interface O { p: P; list: P[]; maybe?: P }
    const state: O = { p: { x: 1 }, list: [{ x: 2 }] };
    const bump = (p: P, by: i32): i32 => { p.x += by; return p.x; };
    const add = (ps: P[], x: i32): void => { ps.push({ x }); };
    export function local(x: i32): i32 { const p: P = { x }; bump(p, 1); bump(p, 1); return p.x; }
    export function field(o: O): O { bump(o.p, 5); add(o.list, 7); bump(o.list[0]!, 1); return o; }
    export function module(): O { bump(state.p, 10); bump(state.list[0]!, 10); add(state.list, 3); return state; }
    export function fresh(x: i32): i32 { return bump({ x }, 4); }
    export function present(o: O): O { if (o.maybe) bump(o.maybe, 2); return o; }
    export function order(ps: P[]): P[] { let i: i32 = 0; bump(ps[i]!, (i = 1)); bump(ps[i]!, 5); return ps; }
    `,
    [["local", "1"], ["field", "{p:{x:1},list:[]}".replace("[]", "[{x:0}]")], ["module"], ["fresh", "1"], ["present", "{p:{x:1},list:[]}"], ["present", "{p:{x:1},list:[],maybe:{x:5}}"], ["order", "[{x:0},{x:0}]"]],
  );
  expectMir(
    text,
    `
    // CHECK-LABEL: fn @module.value(
    // CHECK: call @bump(read cell(state @ singleton<Main>, raw).p, 10i32)
    // CHECK-LABEL: fn @fresh(
    // CHECK: let mut [[P:_[0-9]+]]: P = make struct P
    // CHECK: call @bump(read [[P]], 4i32)
    `,
  );
});

test("an optional argument the callee writes or fills", () => {
  agree(
    `
    interface P { x: i32 }
    const fillIn = (x: i32, into?: P): i32 => { into ??= { x: 100 }; into.x += x; return into.x; };
    const write = (p: P | undefined): boolean => { if (p === undefined) return false; p.x = 9; return true; };
    const collect = (x: i32, into: i32[] = []): i32[] => { into.push(x); return into; };
    export function given(): i32[] { const p: P = { x: 1 }; return [fillIn(2, p), p.x, fillIn(3)]; }
    export function element(ps: P[], i: i32): P[] { write(ps[i]); return ps; }
    export function field(o: { p?: P }): { p?: P } { write(o.p); return o; }
    export function unfilled(o: { p?: P }): boolean { fillIn(1, o.p); return o.p === undefined; }
    export function chained(): i32[] { return collect(3, collect(2, collect(1))); }
    export function kept(): i32[] { const own: i32[] = [0]; collect(1, own).push(7); return own; }
    export function copied(o: { xs?: i32[] }): i32[][] { const r = [...collect(1, o.xs)]; return [r, o.xs ?? [-1]]; }
    `,
    [
      ["given"],
      ["element", "[{x:1},{x:2}]", "1"],
      ["element", "[{x:1},{x:2}]", "2"],
      ["field", "{}"],
      ["field", "{p:{x:1}}"],
      ["unfilled", "{}"],
      ["unfilled", "{p:{x:1}}"],
      ["chained"],
      ["kept"],
      ["copied", "{}"],
      ["copied", "{xs:[5]}"],
    ],
  );
});

test("a lambda that writes through a variable that names a part of an object", () => {
  const { text } = agree(
    `
    interface P { x: i32; next?: { v: i32 } }
    const twice = (f: () => void): void => { f(); f(); };
    export function plain(ps: P[]): P[] { const p = ps[1]!; twice(() => { p.x += 1; }); return ps; }
    export function optional(ps: P[], x: i32): P[] { const p = ps.find((q) => q.x === x); twice(() => { if (p !== undefined) p.x += 10; }); return ps; }
    export function inline(ps: P[]): P[] { const p = ps[1]!; [1, 2].forEach((k) => { p.x += k; if (p.next) p.next.v *= k + 1; }); return ps; }
    `,
    [
      ["plain", "[{x:1},{x:2}]"],
      ["optional", "[{x:1},{x:2}]", "2"],
      ["optional", "[{x:1},{x:2}]", "5"],
      ["inline", "[{x:1},{x:2,next:{v:3}}]"],
    ],
  );
  expect(text).not.toContain("clone");
});

test("a text that is added to itself or to an element beside it", () => {
  agree(
    `
    export function local(s: string): string { let t = s; t += t; t += t + "c"; return t; }
    export function property(s: string): string { const o = { s }; o.s += o.s; o.s += o.s.length; return o.s; }
    export function elements(ss: string[]): string[] { ss[0]! += ss[1]!; ss[1]! += ss[1]!; return ss; }
    `,
    [
      ["local", '"ab"'],
      ["property", '"ab"'],
      ["elements", '["a","b"]'],
    ],
  );
});

test("the result of a function that gives its optional parameter a value", () => {
  const program = `
    interface P { x: i32 }
    interface Box { p: P }
    function filled(p?: P): P { p ??= { x: 5 }; p.x += 1; return p; }
    function orNew(p?: P): P { p ??= { x: 5 }; return p; }
    function inner(b?: Box): P { b ??= { p: { x: 5 } }; return b.p; }
    function same(p: P | undefined): P | undefined { if (p !== undefined) p.x += 1; return p; }
    const ps: P[] = [{ x: 1 }, { x: 2 }];
  `;
  agree(
    `${program}
    export function read(xs: P[], i: i32): i32 { return filled(xs.at(i)).x + orNew(xs.at(i)).x; }
    export function part(bs: Box[], i: i32): i32 { return inner(bs.at(i)).x; }
    export function omitted(): i32 { const p = filled(); p.x += 1; const q = orNew(); q.x += p.x; return q.x; }
    export function given(xs: P[]): P[] { const p = filled(xs[0]!); p.x *= 10; return xs; }
    export function passed(xs: P[], x: i32): P[] { const p = same(xs.find((q) => q.x === x)); if (p !== undefined) p.x += 10; return xs; }
    `,
    [
      ["read", "[{x:1}]", "0"],
      ["read", "[{x:1}]", "4"],
      ["part", "[{p:{x:1}}]", "0"],
      ["part", "[]", "0"],
      ["omitted"],
      ["given", "[{x:1}]"],
      ["passed", "[{x:1},{x:2}]", "2"],
      ["passed", "[{x:1},{x:2}]", "3"],
    ],
  );
});

test("an optional parameter whose type has no value is always absent", () => {
  const { text } = agree(
    `
    interface None { v: never; n: i32 }
    function count(x?: None): i32 { if (x !== undefined) { x.n += 1; return x.n; } return 7; }
    function same(x?: None): None | undefined { if (x !== undefined) x.n = 1; return x; }
    export function f(): i32 { return count() + (same() === undefined ? 1 : 2); }
    `,
    [["f"]],
  );
  expectMir(text, "// CHECK: fn @count({{(mut )?}}_0:x: None?) -> i32");
});

test("a slot that gets the value it has, through a name of the object", () => {
  agree(
    `
    interface P { x: i32 }
    interface U { tags: P[] }
    function again(u: U): void { const tags = u.tags; tags[0] = u.tags[0]!; }
    export function f(us: U[]): U[] { for (const u of us) { u.tags[0] = u.tags[0]!; again(u); } return us; }
    `,
    [["f", "[{tags:[{x:1},{x:2}]}]"]],
  );
});
