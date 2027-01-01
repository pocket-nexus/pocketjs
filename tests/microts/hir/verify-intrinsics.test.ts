// The types of the intrinsics: a use of every operation is valid, and a wrong type of the
// result or of any argument is reported.

import { expect, test } from "bun:test";
import { INTRINSICS, intrinsicInfo, type IntrinsicId, isIntrinsicId } from "../../../microts/compiler/hir/intrinsics.ts";
import type { HirExpr } from "../../../microts/compiler/hir/nodes.ts";
import type { HirRule } from "../../../microts/compiler/hir/verify.ts";
import type { TyId } from "../../../microts/compiler/support/ids.ts";
import { field, object } from "../types/helpers.ts";
import { type FnKit, type Kit, SPAN } from "./kit.ts";
import { brokenRules, inFn } from "./verify-kit.ts";

interface Use {
  readonly args: readonly HirExpr[];
  readonly ty: TyId;
}
type Build = (k: Kit, f: FnKit) => Use;

// Arguments

const ints = (k: Kit): TyId => k.t.array(k.t.i32);
/** A variable with an array of `i32`, or of another element type. */
const xs = (k: Kit, f: FnKit, elem: TyId = k.t.i32): HirExpr => k.local(f.const("xs", k.array(elem)));
const text = (k: Kit): HirExpr => k.str("a");
const f64 = (k: Kit): HirExpr => k.b.float(1, k.t.f64, SPAN);
const fn = (k: Kit, f: FnKit, ret: HirExpr, ...params: TyId[]): HirExpr => f.arrow("callback", params.map((ty, i) => [`p${i}`, ty]), ret.ty, () => ret);
const yes = (k: Kit): HirExpr => k.b.bool(true, SPAN);
const predicate = (k: Kit, f: FnKit): HirExpr => fn(k, f, yes(k), k.t.i32);

// Groups of operations of one form

const unary = (arg: (k: Kit) => HirExpr, ty: (k: Kit) => TyId): Build => (k) => ({ args: [arg(k)], ty: ty(k) });
/** Arguments and result of one type. */
const same = (count: number, value: (k: Kit) => HirExpr): Build => (k) => ({ args: Array.from({ length: count }, () => value(k)), ty: value(k).ty });
const i32 = (k: Kit): TyId => k.t.i32;
const str = (k: Kit): TyId => k.t.str;
const bool = (k: Kit): TyId => k.t.bool;
/** `text.op(other, from)`. */
const search = (ty: (k: Kit) => TyId): Build => (k) => ({ args: [text(k), text(k), k.i32(0)], ty: ty(k) });
const range = (k: Kit): Use => ({ args: [text(k), k.i32(0), k.i32(1)], ty: k.t.str });
const pad = (k: Kit): Use => ({ args: [text(k), k.i32(4), text(k)], ty: k.t.str });
const replace = same(3, text);
/** `xs.op(predicate)`. */
const testing = (ty: (k: Kit) => TyId): Build => (k, f) => ({ args: [xs(k, f), predicate(k, f)], ty: ty(k) });
const found = (k: Kit): TyId => k.t.option(k.t.i32);
const reduce = (k: Kit, f: FnKit): Use => ({ args: [xs(k, f), fn(k, f, text(k), k.t.str, k.t.i32, k.t.i32, ints(k)), text(k)], ty: k.t.str });
const removed = (k: Kit, f: FnKit): Use => ({ args: [xs(k, f)], ty: found(k) });
const added = (k: Kit, f: FnKit): Use => ({ args: [xs(k, f), k.i32(1)], ty: k.t.i32 });
const numbers = (k: Kit, count: number): HirExpr[] => Array.from({ length: count }, () => k.i32(0));

const USES: Readonly<Record<IntrinsicId, Build>> = {
  "num.cast": unary((k) => k.i32(1), (k) => k.t.f32),
  "num.truncToInt": unary((k) => k.f32(1), i32),
  "num.floorToInt": unary((k) => k.f32(1), i32),
  "num.ceilToInt": unary(f64, i32),
  "num.roundToInt": unary(f64, i32),
  "num.idiv": same(2, (k) => k.i32(1)),
  "num.imod": same(2, (k) => k.i32(1)),
  "num.min": same(2, (k) => k.f32(1)),
  "num.max": same(2, (k) => k.i32(1)),
  "num.abs": same(1, (k) => k.i32(1)),
  "num.clamp": same(3, (k) => k.i32(1)),
  "num.sign": same(1, (k) => k.f32(1)),
  "num.isNaN": unary((k) => k.f32(1), bool),
  "num.isFinite": unary((k) => k.f32(1), bool),
  "num.isInteger": unary((k) => k.i32(1), bool),
  "num.toFixed": (k) => ({ args: [k.f32(1), k.i32(2)], ty: k.t.str }),
  "num.parseInt": (k) => ({ args: [text(k), k.i32(16)], ty: k.t.f64 }),
  "num.parseFloat": unary(text, (k) => k.t.f64),
  "num.fromString": unary(text, (k) => k.t.f32),
  "num.toStringRadix": (k) => ({ args: [k.i32(1), k.i32(16)], ty: k.t.str }),

  "math.floor": same(1, f64),
  "math.ceil": same(1, f64),
  "math.round": same(1, f64),
  "math.trunc": same(1, f64),
  "math.sqrt": same(1, f64),
  "math.cbrt": same(1, f64),
  "math.sin": same(1, f64),
  "math.cos": same(1, f64),
  "math.tan": same(1, f64),
  "math.asin": same(1, f64),
  "math.acos": same(1, f64),
  "math.atan": same(1, f64),
  "math.atan2": same(2, f64),
  "math.exp": same(1, f64),
  "math.log": same(1, f64),
  "math.log2": same(1, f64),
  "math.log10": same(1, f64),
  "math.pow": same(2, (k) => k.f32(2)),
  "math.hypot": same(2, (k) => k.f32(2)),
  "math.imul": same(2, (k) => k.i32(2)),

  "str.codePointCount": unary(text, i32),
  "str.length": unary(text, i32),
  "str.at": (k) => ({ args: [text(k), k.i32(0)], ty: k.t.option(k.t.str) }),
  "str.charAt": (k) => ({ args: [text(k), k.i32(0)], ty: k.t.str }),
  "str.charCodeAt": (k) => ({ args: [text(k), k.i32(0)], ty: k.t.i32 }),
  "str.codePointAt": (k) => ({ args: [text(k), k.i32(0)], ty: found(k) }),
  "str.slice": range,
  "str.substring": range,
  "str.indexOf": search(i32),
  "str.lastIndexOf": search(i32),
  "str.includes": search(bool),
  "str.startsWith": search(bool),
  "str.endsWith": search(bool),
  "str.toUpperCase": same(1, text),
  "str.toLowerCase": same(1, text),
  "str.trim": same(1, text),
  "str.trimStart": same(1, text),
  "str.trimEnd": same(1, text),
  "str.padStart": pad,
  "str.padEnd": pad,
  "str.repeat": (k) => ({ args: [text(k), k.i32(2)], ty: k.t.str }),
  "str.split": (k) => ({ args: [text(k), text(k)], ty: k.t.array(k.t.str) }),
  "str.replace": replace,
  "str.replaceAll": replace,
  "str.codePoints": unary(text, ints),
  "str.fromCodePoint": unary((k) => k.i32(97), str),
  "str.fromCharCode": unary((k) => k.i32(97), str),
  "str.chars": unary(text, (k) => k.t.array(k.t.str)),

  "arr.length": (k, f) => ({ args: [xs(k, f)], ty: k.t.i32 }),
  "arr.at": (k, f) => ({ args: [xs(k, f), k.i32(0)], ty: found(k) }),
  "arr.includes": (k, f) => ({ args: [xs(k, f), k.i32(1)], ty: k.t.bool }),
  "arr.indexOf": added,
  "arr.lastIndexOf": added,
  "arr.slice": (k, f) => ({ args: [xs(k, f), ...numbers(k, 2)], ty: ints(k) }),
  "arr.concat": (k, f) => ({ args: [xs(k, f), xs(k, f)], ty: ints(k) }),
  "arr.join": (k, f) => ({ args: [xs(k, f), text(k)], ty: k.t.str }),
  "arr.toReversed": (k, f) => ({ args: [xs(k, f)], ty: ints(k) }),
  "arr.toSorted": (k, f) => ({ args: [xs(k, f), fn(k, f, k.i32(0), k.t.i32, k.t.i32)], ty: ints(k) }),
  "arr.with": (k, f) => ({ args: [xs(k, f), ...numbers(k, 2)], ty: ints(k) }),
  "arr.flat": (k, f) => ({ args: [xs(k, f, ints(k))], ty: ints(k) }),
  "arr.map": (k, f) => ({ args: [xs(k, f), fn(k, f, text(k), k.t.i32, k.t.i32)], ty: k.t.array(k.t.str) }),
  "arr.filter": testing(ints),
  "arr.find": testing(found),
  "arr.findIndex": testing(i32),
  "arr.findLast": testing(found),
  "arr.findLastIndex": testing(i32),
  "arr.some": testing(bool),
  "arr.every": testing(bool),
  "arr.forEach": (k, f) => ({ args: [xs(k, f), fn(k, f, k.b.unitLit(SPAN))], ty: k.t.unit }),
  "arr.reduce": reduce,
  "arr.reduceRight": reduce,
  "arr.generate": (k, f) => ({ args: [k.i32(3), fn(k, f, text(k), k.t.unit, k.t.i32)], ty: k.t.array(k.t.str) }),
  "arr.flatMap": (k, f) => ({ args: [xs(k, f), fn(k, f, k.array(k.t.str), k.t.i32)], ty: k.t.array(k.t.str) }),
  "arr.filled": (k) => ({ args: [k.i32(3), text(k)], ty: k.t.array(k.t.str) }),
  "arr.filledShared": (k) => ({ args: [k.i32(3), text(k)], ty: k.t.array(k.t.str) }),

  "arr.push": added,
  "arr.pop": removed,
  "arr.shift": removed,
  "arr.unshift": added,
  "arr.insert": (k, f) => ({ args: [xs(k, f), ...numbers(k, 2)], ty: k.t.unit }),
  "arr.removeAt": (k, f) => ({ args: [xs(k, f), k.i32(0)], ty: found(k) }),
  "arr.removeRange": (k, f) => ({ args: [xs(k, f), ...numbers(k, 2)], ty: ints(k) }),
  "arr.splice": (k, f) => ({ args: [xs(k, f), ...numbers(k, 2), xs(k, f)], ty: ints(k) }),
  "arr.clear": (k, f) => ({ args: [xs(k, f)], ty: k.t.unit }),
  "arr.truncate": (k, f) => ({ args: [xs(k, f), k.i32(1)], ty: k.t.unit }),
  "arr.reverse": (k, f) => ({ args: [xs(k, f)], ty: k.t.unit }),
  "arr.sort": (k, f) => ({ args: [xs(k, f), fn(k, f, k.f32(0), k.t.i32, k.t.i32)], ty: k.t.unit }),
  "arr.fillRange": (k, f) => ({ args: [xs(k, f), ...numbers(k, 3)], ty: k.t.unit }),
  "arr.fillRangeShared": (k, f) => ({ args: [xs(k, f), ...numbers(k, 3)], ty: k.t.unit }),
  "arr.copyRange": (k, f) => ({ args: [xs(k, f), k.i32(0), xs(k, f), ...numbers(k, 3)], ty: k.t.unit }),
  "arr.fillRect": (k, f) => ({ args: [xs(k, f), ...numbers(k, 5)], ty: k.t.unit }),
  "arr.copyRect": (k, f) => ({ args: [xs(k, f), ...numbers(k, 2), xs(k, f), ...numbers(k, 5)], ty: k.t.unit }),

  "val.copy": (k, f) => ({ args: [xs(k, f)], ty: ints(k) }),
  "val.equals": (k, f) => ({ args: [xs(k, f), xs(k, f)], ty: k.t.bool }),
  "val.capacity": (k, f) => ({ args: [k.local(f.const("xs", k.b.coerce("plain-to-cap", k.array(k.t.i32), k.t.cap(ints(k), 4))))], ty: k.t.i32 }),
  "val.embedBytes": (k) => ({ args: [text(k)], ty: k.t.array(k.t.u8) }),

  "host.log": (k) => ({ args: [text(k), k.i32(1)], ty: k.t.unit }),
  "host.random": (k) => ({ args: [], ty: k.t.f64 }),
  "host.now": (k) => ({ args: [], ty: k.t.f64 }),
};

const use = (op: IntrinsicId, change: (use: Use, k: Kit, f: FnKit) => Use = (u) => u, build: Build = USES[op]) =>
  inFn((f, k) => {
    const { args, ty } = change(build(k, f), k, f);
    return k.b.expr("intrinsic", { op, typeArgs: [], args }, ty, SPAN);
  });

/** A variable whose type is that of no argument and no result. */
const node = (k: Kit, f: FnKit): HirExpr => k.local(f.const("node", k.b.expr("view.createNodeRef", {}, k.t.noderef, SPAN)));

for (const op of Object.keys(INTRINSICS).filter(isIntrinsicId)) {
  test(op, () => {
    expect(brokenRules(use(op))).toEqual([]);
    expect(brokenRules(use(op, (u, k) => ({ ...u, ty: k.t.noderef })))).toEqual(["intrinsic-type"]);
    const { callbacks } = intrinsicInfo(op);
    let count = 0;
    use(op, (u) => ((count = u.args.length), u));
    for (let at = 0; at < count; at++) {
      const broken = brokenRules(use(op, (u, k, f) => ({ ...u, args: u.args.map((arg, i) => (i === at ? node(k, f) : arg)) })));
      expect({ at, broken }).toEqual({ at, broken: [callbacks.includes(at) ? "intrinsic-callback" : "intrinsic-type"] });
    }
  });
}

/** A use that differs from the valid one in what the table above leaves open. */
const variants: readonly (readonly [op: IntrinsicId, when: string, build: Build, rules: readonly HirRule[]])[] = [
  ["arr.push", "the length is not used", (k, f) => ({ args: [xs(k, f), k.i32(1)], ty: k.t.unit }), []],
  ["arr.pop", "the array is taken not to be empty", (k, f) => ({ args: [xs(k, f)], ty: k.t.i32 }), ["intrinsic-type"]],
  ["arr.at", "the element is taken to be present", (k, f) => ({ args: [xs(k, f), k.i32(0)], ty: k.t.i32 }), ["intrinsic-type"]],
  ["arr.map", "the callback takes the array too", (k, f) => ({ args: [xs(k, f), fn(k, f, text(k), k.t.i32, k.t.i32, ints(k))], ty: k.t.array(k.t.str) }), []],
  ["arr.map", "the callback takes another value than the element", (k, f) => ({ args: [xs(k, f), fn(k, f, text(k), k.t.str)], ty: k.t.array(k.t.str) }), ["intrinsic-type"]],
  ["arr.map", "the callback takes four values", (k, f) => ({ args: [xs(k, f), fn(k, f, text(k), k.t.i32, k.t.i32, ints(k), k.t.i32)], ty: k.t.array(k.t.str) }), ["intrinsic-type"]],
  ["arr.forEach", "the callback is async", (k, f) => ({ args: [xs(k, f), f.lambda("callback", { async: true }, () => {})], ty: k.t.unit }), ["intrinsic-type"]],
  ["arr.some", "the predicate returns a number", (k, f) => ({ args: [xs(k, f), fn(k, f, k.i32(1), k.t.i32)], ty: k.t.bool }), ["intrinsic-type"]],
  ["arr.reduce", "the callback returns another type than the initial value", (k, f) => ({ args: [xs(k, f), fn(k, f, k.i32(1), k.t.str, k.t.i32), text(k)], ty: k.t.str }), ["intrinsic-type"]],
  ["arr.indexOf", "the elements are objects", (k, f) => ({ args: [xs(k, f, object(k.t, [field("x", k.t.i32)])), k.object(object(k.t, [field("x", k.t.i32)]), { x: k.i32(1) })], ty: k.t.i32 }), ["intrinsic-type"]],
  ["arr.toSorted", "objects are ordered by their text", (k, f) => ({ args: [xs(k, f, object(k.t, [field("x", k.t.i32)]))], ty: k.t.array(object(k.t, [field("x", k.t.i32)])) }), ["intrinsic-type"]],
  ["arr.toSorted", "numbers are ordered by their text", (k, f) => ({ args: [xs(k, f)], ty: ints(k) }), []],
  ["num.min", "the operands have two number types", (k) => ({ args: [k.i32(1), k.f32(1)], ty: k.t.i32 }), ["intrinsic-type"]],
  ["val.embedBytes", "the path is computed", (k, f) => ({ args: [k.local(f.const("path", text(k)))], ty: k.t.array(k.t.u8) }), ["intrinsic-type"]],
];

for (const [op, when, build, rules] of variants) {
  test(`${op}: ${when}`, () => {
    expect<readonly string[]>(brokenRules(use(op, undefined, build))).toEqual(rules);
  });
}
