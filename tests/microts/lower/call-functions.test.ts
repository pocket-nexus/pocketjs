// Calls of functions, methods and place functions, with their arguments. Lowers one
// program per group.

import { expect, test } from "bun:test";
import { agree, type Call } from "./intrinsic-kit.ts";
import { expectMir } from "./kit.ts";

test("parameters: defaults, omitted ones, and one the callee assigns", () => {
  agree(
    `
    const log: string[] = [];
    const t = (name: string, v: i32): i32 => { log.push(name); return v; };
    const scale = (v: i32, by: i32 = 2, plus: i32 = by + 1): i32 => v * by + plus;
    const maybe = (v: i32, extra?: i32): i32 => (extra === undefined ? v : v + extra);
    const counted = (v: i32 = t("default", 5)): i32 => v;
    const down = (n: i32): i32 => { let steps: i32 = 0; while (n > 0) { n -= 2; steps++; } return steps; };
    export function defaults(n: i32): i32[] { return [scale(n), scale(n, 3), scale(n, 3, 0), scale(n, undefined, 1)]; }
    export function omitted(n: i32): i32[] { return [maybe(n), maybe(n, 1), maybe(n, undefined)]; }
    export function lazily(): string { const a = counted(1); const b = counted(); return \`\${a}\${b}\${log.join()}\`; }
    export function assigned(n: i32): i32[] { const steps = down(n); return [n, steps]; }
    `,
    [["defaults", "4"], ["omitted", "4"], ["lazily"], ["assigned", "5"]],
  );
});

test("recursion, mutual recursion and a recursion over a tree", () => {
  agree(
    `
    interface Tree { v: i32; kids: Tree[] }
    function fib(n: i32): i32 { return n < 2 ? n : fib(n - 1) + fib(n - 2); }
    function even(n: i32): boolean { return n === 0 ? true : odd(n - 1); }
    function odd(n: i32): boolean { return n === 0 ? false : even(n - 1); }
    function total(t: Tree): i32 { let s = t.v; for (const kid of t.kids) s += total(kid); return s; }
    function double(t: Tree): void { t.v *= 2; for (const kid of t.kids) double(kid); }
    export function numbers(n: i32): i32[] { return [fib(n), even(n) ? 1 : 0]; }
    export function tree(t: Tree): i32[] { const before = total(t); double(t); return [before, total(t)]; }
    `,
    [
      ["numbers", "7"],
      ["numbers", "10"],
      ["tree", "{v:1,kids:[{v:2,kids:[]},{v:3,kids:[{v:4,kids:[]}]}]}"],
    ],
  );
});

test("methods: the receiver is the first argument, and a place where the method writes it", () => {
  const { text } = agree(
    `
    class Counter {
      n: i32;
      readonly seen: i32[] = [];
      constructor(n: i32) { this.n = n; }
      add(by: i32): this { this.n += by; this.seen.push(by); return this; }
      twice(): i32 { return this.n * 2; }
      get size(): i32 { return this.seen.length; }
      set value(v: i32) { this.n = v; }
      static of(n: i32): Counter { return new Counter(n); }
    }
    class Board { readonly cells: Counter[] = [new Counter(1), new Counter(2)]; at(i: i32): Counter { return this.cells[i]!; } }
    const shared = new Counter(100);
    export function direct(n: i32): i32[] { const c = new Counter(n); c.add(1); c.add(2); return [c.twice(), c.size, ...c.seen]; }
    export function fluent(n: i32): i32[] { const c = Counter.of(n); c.add(1).add(2).add(3); return [c.n, c.size]; }
    export function module(): i32[] { shared.add(1).add(5); return [shared.n, shared.size]; }
    export function inside(): i32[] { const b = new Board(); b.at(1).add(5); b.cells[0]!.add(7).add(1); const c = b.at(0); c.value = 3; return b.cells.map((cell) => cell.n); }
    export function fresh(): i32 { return new Counter(1).add(4).twice(); }
    `,
    [["direct", "1"], ["fluent", "1"], ["module"], ["inside"], ["fresh"]],
  );
  expectMir(
    text,
    `
    // A fluent method returns no value: the chain goes on with the place of the receiver.
    // CHECK-LABEL: fn @fluent(
    // CHECK: eval call @Counter.add(read [[C:_[0-9]+]], 1i32)
    // CHECK-NEXT: eval call @Counter.add(read [[C]], 2i32)
    // CHECK-NEXT: eval call @Counter.add(read [[C]], 3i32)
    // CHECK-LABEL: fn @Counter.twice(_0:this: Counter) -> i32
    `,
  );
  expect(text).toContain("fn @Counter.add(_0:this: &mut Counter, _1:by: i32) -> unit");
});

test("a function that returns a part of its argument: its index, and the place at the call", () => {
  const { text } = agree(
    `
    type Side = "left" | "right";
    interface P { x: i32; list: i32[] }
    interface O { ps: P[]; main: P; sides: Record<Side, P> }
    const at = (ps: P[], i: i32): P => ps[i]!;
    const find = (ps: P[], x: i32): P | undefined => { for (const p of ps) if (p.x === x) return p; return undefined; };
    const main = (o: O): P => o.main;
    const side = (o: O, s: Side): P => o.sides[s];
    const cell = (o: O, i: i32): i32[] => at(o.ps, i).list;
    const either = (o: O, i: i32): P | undefined => (i < 0 ? undefined : o.ps[i]);
    export function write(o: O, i: i32): O { at(o.ps, i).x = 10; main(o).x += i; side(o, i === 0 ? "left" : "right").x = 5; cell(o, i).push(i); return o; }
    export function optional(o: O, i: i32): O { const p = either(o, i); if (p !== undefined) p.x = 77; const q = find(o.ps, 2); q?.list.push(4); return o; }
    export function value(o: O, i: i32): P { const copy = { ...at(o.ps, i) }; o.ps[i]!.x = 50; return copy; }
    export function read(o: O, i: i32): i32 { return at(o.ps, i).x + main(o).x + (find(o.ps, i)?.x ?? 1000); }
    `,
    ["write", "optional", "value", "read"].flatMap((fn) =>
      ["0", "1"].map((i): Call => [fn, "{ps:[{x:1,list:[]},{x:2,list:[9]}],main:{x:3,list:[]},sides:{left:{x:4,list:[]},right:{x:6,list:[]}}}", i]),
    ),
  );
  expectMir(
    text,
    `
    // CHECK-LABEL: fn @write.value(
    // CHECK: [[I:_[0-9]+]]: i32 = call @at(read _0.ps, read _1)
    // CHECK-NEXT: [[P:_[0-9]+]]:target: &mut P = ref mut _0.ps[read [[I]]]
    // CHECK-NEXT: [[P]].x = 10i32
    // A place without an index needs nothing from the call.
    // CHECK: eval call @main(read _0)
    // CHECK-NEXT: ref mut _0.main
    `,
  );
});

test("module state that functions write, and a place below it that a function returns", () => {
  agree(
    `
    interface Item { id: i32; done: boolean }
    interface Store { items: Item[]; next: i32 }
    const store: Store = { items: [], next: 1 };
    let total: i32 = 0;
    const add = (): Item => { const item: Item = { id: store.next, done: false }; store.next += 1; total += item.id; store.items.push(item); return store.items[store.items.length - 1]!; };
    const get = (id: i32): Item | undefined => store.items.find((item) => item.id === id);
    export function run(): Store { add(); add().done = true; add(); const third = get(3); if (third) third.done = true; const none = get(9); if (none) none.id = 0; return store; }
    export function sum(): i32 { return total; }
    `,
    [["run"], ["sum"]],
  );
});

test("a generic function has one form per type", () => {
  const { text } = agree(
    `
    function last<T>(xs: T[]): T | undefined { return xs[xs.length - 1]; }
    function pair<A, B>(a: A, b: B): [A, B] { return [a, b]; }
    export function ints(xs: i32[]): i32 | undefined { return last(xs); }
    export function texts(xs: string[]): string | undefined { return last(xs); }
    export function pairs(a: i32, b: string): [string, [i32, string]] { return pair(b, pair(a, b)); }
    `,
    [
      ["ints", "[1,2]"],
      ["ints", "[]"],
      ["texts", '["a"]'],
      ["pairs", "1", '"b"'],
    ],
  );
  expect(text).toContain('fn @"last<i32>"(');
  expect(text).toContain('fn @"last<string>"(');
});
