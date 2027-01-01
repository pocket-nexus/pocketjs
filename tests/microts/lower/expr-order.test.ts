// The order of evaluation: every operand that has an effect writes its name to a log, and
// an operand that is read before another one changes it keeps the value it had. Lowers one
// program per group.

import { expect, test } from "bun:test";
import { agree } from "./intrinsic-kit.ts";
import { expectMir } from "./kit.ts";

const LOG = `
  const log: string[] = [];
  const t = (name: string, v: i32): i32 => { log.push(name); return v; };
  const take = (): string => { const all = log.join(""); log.splice(0); return all; };
`;

test("operands, arguments, elements and parts of a template run from left to right", () => {
  agree(
    `${LOG}
    const sum = (a: i32, b: i32, c: i32): i32 => a * 100 + b * 10 + c;
    export function binary(): string { const r = t("a", 1) + t("b", 2) * t("c", 3) - t("d", 4); return \`\${r}\${take()}\`; }
    export function compare(): string { const r = t("a", 1) < t("b", 2) && t("c", 3) === t("d", 3); return \`\${r}\${take()}\`; }
    export function args(): string { const r = sum(t("a", 1), t("b", 2), t("c", 3)); return \`\${r}\${take()}\`; }
    export function array(): string { const r = [t("a", 1), t("b", 2), t("c", 3)]; return \`\${r.length}\${take()}\`; }
    export function tuple(): string { const r: [i32, boolean] = [t("a", 1), t("b", 2) > 1]; return \`\${r[0]}\${take()}\`; }
    export function template(): string { const r = \`\${t("a", 1)}-\${t("b", 2)}\`; return r + take(); }
    `,
    [["binary"], ["compare"], ["args"], ["array"], ["tuple"], ["template"]],
  );
});

test("a variable keeps the value it had when it was read", () => {
  const { text } = agree(
    `
    const pair = (a: i32, b: i32): i32 => a * 10 + b;
    export function binary(n: i32): i32 { let x = n; return x + (x = 5) + x; }
    export function post(n: i32): i32 { let x = n; return x++ * 100 + x++ * 10 + x; }
    export function pre(n: i32): i32 { let x = n; return ++x * 100 + --x * 10 + x; }
    export function args(n: i32): i32 { let x = n; return pair(x, (x += 1)); }
    export function literal(n: i32): i32[] { let x = n; return [x, (x = x * 2), x]; }
    export function text(s: string): string { let x = s; return \`\${x}\${(x = "new")}\${x}\`; }
    export function field(n: i32): i32 { const o = { v: n }; return o.v + (o.v = 7) + o.v; }
    export function bump(): i32 { let x: i32 = 1; const more = (): i32 => { x += 1; return x; }; return x * 100 + more() * 10 + x; }
    export function still(n: i32): i32 { const x = n; let y: i32 = 0; return x + (y = 3) + y; }
    `,
    [["binary", "1"], ["post", "1"], ["pre", "1"], ["args", "1"], ["literal", "3"], ["text", '"old"'], ["field", "1"], ["bump"], ["still", "4"]],
  );
  expectMir(
    text,
    `
    // The first read is before the assignment.
    // CHECK-LABEL: fn @binary(
    // CHECK: let [[OLD:_[0-9]+]]: i32 = read [[X:_[0-9]+]]
    // CHECK-NEXT: [[X]] = 5i32
    // CHECK-NEXT: add read [[OLD]], read [[X]]
    // Nothing writes x, so it is used in place.
    // CHECK-LABEL: fn @still(
    // CHECK: [[Y:_[0-9]+]] = 3i32
    // CHECK-NEXT: add read {{_[0-9]+}}, read [[Y]]
    `,
  );
});

test("an object that is replaced during the expression is the old one where it was named before", () => {
  agree(
    `
    interface O { a: i32[]; n: i32 }
    const size = (xs: i32[], n: i32): i32 => xs.length * 10 + n;
    export function argument(): i32 { let xs: i32[] = [1, 2, 3]; return size(xs, (xs = [], 1)); }
    export function element(): i32[][] { let xs: i32[] = [1, 2, 3]; return [xs, (xs = [5])]; }
    export function property(): O { let xs: i32[] = [1, 2, 3]; return { a: xs, n: (xs = [5]).length }; }
    export function indexed(): i32[] { let xs: i32[] = [1, 2, 3]; const r = xs[(xs = [7], 0)]!; return [r, xs.length]; }
    export function stored(): i32[] { let xs: i32[] = [1, 2, 3]; xs[0] = (xs = [7], 9); return xs; }
    `,
    [["argument"], ["element"], ["property"], ["indexed"], ["stored"]],
  );
});

test("the target of an assignment is evaluated once, before the value", () => {
  const { text } = agree(
    `${LOG}
    interface P { x: i32 }
    export function element(): string { const xs: i32[] = [1, 2, 3]; xs[t("i", 1)] = t("v", 9); return \`\${xs.join()}\${take()}\`; }
    export function compound(): string { const xs: i32[] = [1, 2, 3]; xs[t("i", 1)]! += t("v", 9); return \`\${xs.join()}\${take()}\`; }
    export function property(): string { const ps: P[] = [{ x: 1 }, { x: 2 }]; ps[t("i", 1)]!.x *= t("v", 4); return \`\${ps[1]!.x}\${take()}\`; }
    export function increment(): string { const xs: i32[] = [1, 2, 3]; const r = xs[t("i", 2)]!++; return \`\${r}\${xs.join()}\${take()}\`; }
    export function moving(): string { const xs: i32[] = [0, 0, 0]; let i: i32 = 0; xs[i++] = i; xs[i++] = i * 10; xs[i] = i++; return xs.join(); }
    export function old(): i32 { let x: i32 = 1; x += (x = 5, 1); return x; }
    export function oldElement(): i32[] { const xs: i32[] = [1, 2]; xs[0]! += (xs[0] = 10, 1); return xs; }
    export function oldText(): string { let s = "a"; s += (s = "b", "c"); return s; }
    export function chained(): i32[] { let a: i32 = 0; let b: i32 = 0; a = b = 4; return [a, b]; }
    `,
    [["element"], ["compound"], ["property"], ["increment"], ["moving"], ["old"], ["oldElement"], ["oldText"], ["chained"]],
  );
  expectMir(
    text,
    `
    // CHECK-LABEL: fn @compound(
    // CHECK: [[I:_[0-9]+]]{{.*}} = call @t("i", 1i32)
    // CHECK-NOT: call @t("i"
    // CHECK: [[V:_[0-9]+]]{{.*}} = call @t("v", 9i32)
    // CHECK: add read {{.*}}[read [[I]]], read [[V]]
    `,
  );
});

test("the logical assignments evaluate the value only when they assign", () => {
  agree(
    `${LOG}
    interface O { n?: i32; s: string; b: boolean; xs?: i32[] }
    const text = (name: string): string => { log.push(name); return name; };
    export function coalesce(n: i32 | undefined): string { let x = n; x ??= t("v", 7); return \`\${x}\${take()}\`; }
    export function property(o: O): string { o.n ??= t("v", 7); return \`\${o.n}\${take()}\`; }
    export function list(o: O): string { (o.xs ??= []).push(t("v", 1)); return \`\${o.xs.join()}\${take()}\`; }
    export function or(s: string): string { let x = s; x ||= text("v"); return \`\${x} \${take()}\`; }
    export function and(b: boolean): string { let x = b; x &&= t("v", 0) > 0; return \`\${x} \${take()}\`; }
    export function value(n: i32 | undefined): string { let x = n; const r = (x ??= t("v", 7)) + 1; return \`\${r}\${take()}\`; }
    `,
    [
      ["coalesce", "undefined"],
      ["coalesce", "0"],
      ["property", '{s:"",b:true}'],
      ["property", '{s:"",b:true,n:3}'],
      ["list", '{s:"",b:true}'],
      ["list", '{s:"",b:true,xs:[5]}'],
      ["or", '""'],
      ["or", '"set"'],
      ["and", "true"],
      ["and", "false"],
      ["value", "undefined"],
      ["value", "1"],
    ],
  );
});

test("a throw and a failed assertion stop the program with a reason", () => {
  const { call } = agree(
    `
    export function stop(n: i32): i32 { if (n > 2) throw new RangeError(\`too large: \${n}\`); return n; }
    export function order(xs: i32[]): i32 { return xs[0]! + xs[5]!; }
    export function absent(n: i32 | undefined): i32 { if (n === undefined) throw new TypeError("none"); return n; }
    `,
    [
      ["stop", "1"],
      ["stop", "3"],
      ["absent", "undefined"],
      ["absent", "4"],
    ],
  );
  expect(() => call("stop", "3")).toThrow("too large: 3");
  expect(() => call("order", "[1]")).toThrow("absent");
});
