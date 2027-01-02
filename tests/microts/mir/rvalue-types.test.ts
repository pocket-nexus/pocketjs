// The type of every kind of rvalue, against types written by hand. The tables have one
// entry per kind, so a new kind does not compile without one.

import { describe, expect, test } from "bun:test";
import { type FnBuilder, op, proj, rv } from "../../../microts/compiler/mir/builder.ts";
import type { AggregateKind, MirBinaryOp, MirStmt, MirUnaryOp, MirWait, Rvalue } from "../../../microts/compiler/mir/nodes.ts";
import { VerifyContext } from "../../../microts/compiler/mir/verify-report.ts";
import { RvalueTyping } from "../../../microts/compiler/mir/verify-rvalue.ts";
import type { MirLocalId, TyId, UnitId } from "../../../microts/compiler/support/ids.ts";
import { field, variant } from "../types/helpers.ts";
import { Kit, must } from "./verify-kit.ts";

/** What the rows use: one local per type, made on demand, and a unit with the cell `n: i32`. */
interface World {
  readonly k: Kit;
  readonly f: FnBuilder;
  readonly unit: UnitId;
  of(ty: TyId): MirLocalId;
}

type Row = (w: World) => readonly [value: Rvalue, expected: TyId | null];

function world(): World {
  const k = new Kit();
  const unit = k.component("main");
  const id = k.b.declareFn({ name: "f", role: "function", ret: k.t.unit });
  k.b.fns.get(id).body = { stmts: [] };
  const f = k.b.fnBuilder(id);
  const locals = new Map<TyId, MirLocalId>();
  const of = (ty: TyId) => {
    const known = locals.get(ty);
    if (known !== undefined) return known;
    const binding = k.t.get(ty).kind === "unitdata" ? "mut" : "value";
    const made = f.newLocal(`v${ty}`, ty, { binding });
    locals.set(ty, made);
    return made;
  };
  return { k, f, unit, of };
}

function check(name: string, row: Row): void {
  test(name, () => {
    const w = world();
    const [value, expected] = row(w);
    const cx = new VerifyContext(w.k.finish(), w.k.t);
    const stmt: MirStmt = { kind: "eval", value, span: w.f.span };
    const found = new RvalueTyping(cx, w.f.fn, stmt).typeOf(value);
    expect(cx.issues).toEqual([]);
    expect(found).toBe(expected);
  });
}

const read = (w: World, ty: TyId) => w.f.read(w.of(ty));

const AGGREGATES: Readonly<Record<AggregateKind["kind"], Row>> = {
  struct: (w) => {
    const point = pointOf(w);
    return [rv.struct(point, [["x", w.f.i32(1)]]), point];
  },
  union: (w) => {
    const [a, b] = [variant(w.k.t, "a", field("x", w.k.t.i32)), variant(w.k.t, "b", field("x", w.k.t.i32))] as const;
    const member = w.k.b.addStructOf(a.shape, "A");
    w.k.b.addStructOf(b.shape, "B");
    const union = w.k.b.addUnion({ def: w.k.t.internUnion("kind", [a, b]), name: "U", variantNames: ["A", "B"] });
    return [rv.union(union, "A", read(w, member)), union];
  },
  sum: (w) => {
    const sum = w.k.t.sum(w.k.b.addSum("S", "closure-set", [{ name: "add", fields: [{ name: "by", ty: w.k.t.i32, boxed: false }] }]));
    return [rv.sum(sum, "add", [["by", w.f.i32(1)]]), sum];
  },
  tuple: (w) => {
    const pair = w.k.t.tuple([w.k.t.i32, w.k.t.str]);
    return [rv.tuple(pair, [w.f.i32(1), w.f.str("a")]), pair];
  },
  fixed: (w) => {
    const two = w.k.t.fixed(w.k.t.i32, 2);
    return [rv.fixed(two, [w.f.i32(1), w.f.i32(2)]), two];
  },
  some: (w) => [rv.some(w.k.t.option(w.k.t.i32), w.f.i32(1)), w.k.t.option(w.k.t.i32)],
  newtype: (w) => {
    const px = w.k.b.addNewtype({ def: w.k.t.internNewtype("Px", w.k.t.i32, "px"), name: "Px" });
    return [rv.newtype(px, w.f.i32(1)), px];
  },
};

const taskOf = (w: World, ty: TyId) => read(w, w.k.t.task(ty));

/** The results of `join` and `any` have no rule yet: null. */
const WAITS: Readonly<Record<MirWait["kind"], (w: World) => readonly [MirWait, TyId | null]>> = {
  frames: (w) => [{ kind: "frames", count: w.f.i32(1) }, w.k.t.unit],
  after: (w) => [{ kind: "after", ms: op.float(1, w.k.t.f64) }, w.k.t.unit],
  until: (w) => {
    const fn = w.k.fn({ name: "g", params: [{ name: "x", ty: w.k.t.i32 }], ret: w.k.t.bool }, (f) => f.ret(f.bool(true)));
    return [{ kind: "until", fn, args: [w.f.i32(1)] }, w.k.t.unit];
  },
  task: (w) => [{ kind: "task", task: taskOf(w, w.k.t.str) }, w.k.t.str],
  join: (w) => [{ kind: "join", task: taskOf(w, w.k.t.str) }, null],
  all: (w) => [
    { kind: "all", members: [{ kind: "task", task: taskOf(w, w.k.t.str) }, { kind: "flush" }, { kind: "all", members: [] }] },
    w.k.t.tuple([w.k.t.str, w.k.t.unit, w.k.t.tuple([])]),
  ],
  any: () => [{ kind: "any", members: [{ kind: "flush" }] }, null],
  flush: (w) => [{ kind: "flush" }, w.k.t.unit],
  animation: (w) => [{ kind: "animation", animation: taskOf(w, w.k.t.bool) }, w.k.t.bool],
  request: (w) => [{ kind: "request", request: taskOf(w, w.k.t.array(w.k.t.u8)) }, w.k.t.array(w.k.t.u8)],
};

const RVALUES: Readonly<Record<Exclude<Rvalue["kind"], "aggregate" | "await">, readonly Row[]>> = {
  use: [
    (w) => [rv.use(w.f.i32(1)), w.k.t.i32],
    (w) => [rv.use(read(w, w.k.t.unitref(w.unit))), w.k.t.unitref(w.unit)],
    (w) => [rv.use(read(w, w.k.t.instance())), w.k.t.instance()],
    (w) => [rv.use(op.read(w.f.local(w.of(w.k.t.tuple([w.k.t.i32, w.k.t.str])), proj.tupleField(1)))), w.k.t.str],
  ],
  unary: [(w) => [rv.unary("not", w.f.bool(true)), w.k.t.bool]],
  binary: [(w) => [rv.binary("add", w.f.i32(1), w.f.i32(1)), w.k.t.i32]],
  cast: [(w) => [rv.cast(w.f.i32(1), w.k.t.f32), w.k.t.f32]],
  array: [(w) => [rv.array(w.k.t.str, [w.f.str("a")]), w.k.t.array(w.k.t.str)]],
  call: [
    (w) => [rv.call(w.k.fn({ name: "g", ret: w.k.t.i32 }, (f) => f.ret(f.i32(1)))), w.k.t.i32],
    (w) => {
      const g = w.k.task({ name: "g", ret: w.k.t.i32 }, (f) => f.ret(f.i32(1)));
      const { params, locals } = w.k.b.fns.get(g);
      const self = locals.get(must(params[0])).ty;
      return [rv.call(g, [op.singleton(self)]), w.k.t.task(w.k.t.i32)];
    },
  ],
  rt: [(w) => [rv.rt("seq.length", [read(w, w.k.t.array(w.k.t.str))], w.k.t.i32), w.k.t.i32]],
  ref: [
    (w) => [rv.ref(w.f.local(w.of(w.k.t.str))), w.k.t.str],
    (w) => [rv.ref(w.f.instance(w.unit, read(w, w.k.t.unitref(w.unit))), true), w.k.t.unitdata(w.unit)],
    (w) => {
      const cell = w.k.plain(w.unit, "n", w.k.t.i32);
      return [rv.ref(w.f.local(w.of(w.k.t.unitdata(w.unit)), proj.cell(cell)), true), w.k.t.i32];
    },
  ],
  take: [(w) => [rv.take(w.f.local(w.of(w.k.t.array(w.k.t.i32)))), w.k.t.array(w.k.t.i32)]],
  replace: [(w) => [rv.replace(w.f.local(w.of(w.k.t.str)), w.f.str("a")), w.k.t.str]],
  clone: [(w) => [rv.clone(op.borrow(w.f.local(w.of(w.k.t.str))), "borrowed-source"), w.k.t.str]],
};

describe("the type of an rvalue", () => {
  for (const [kind, rows] of Object.entries(RVALUES)) for (const [i, row] of rows.entries()) check(`${kind} ${i}`, row);
  for (const [kind, row] of Object.entries(AGGREGATES)) check(`aggregate ${kind}`, row);
  for (const [kind, row] of Object.entries(WAITS)) {
    check(`await ${kind}`, (w) => {
      const [wait, expected] = row(w);
      return [rv.await(wait), expected];
    });
  }
});

type Operands = "bool" | "i32" | "u32" | "f64" | "str" | "enum";
const OPERANDS: readonly Operands[] = ["bool", "i32", "u32", "f64", "str", "enum"];
const INTEGERS: readonly Operands[] = ["i32", "u32"];
const NUMBERS: readonly Operands[] = [...INTEGERS, "f64"];
const COMPARED: readonly Operands[] = [...NUMBERS, "bool", "enum"];

const UNARY: Readonly<Record<MirUnaryOp, readonly Operands[]>> = { not: ["bool"], neg: NUMBERS, bitNot: INTEGERS };
const BINARY: Readonly<Record<MirBinaryOp, readonly [takes: readonly Operands[], result: "operand" | "bool"]>> = {
  add: [NUMBERS, "operand"],
  sub: [NUMBERS, "operand"],
  mul: [NUMBERS, "operand"],
  div: [["f64"], "operand"],
  rem: [["f64"], "operand"],
  bitAnd: [INTEGERS, "operand"],
  bitOr: [INTEGERS, "operand"],
  bitXor: [INTEGERS, "operand"],
  shl: [INTEGERS, "operand"],
  shr: [INTEGERS, "operand"],
  ushr: [INTEGERS, "operand"],
  eq: [COMPARED, "bool"],
  ne: [COMPARED, "bool"],
  lt: [COMPARED, "bool"],
  le: [COMPARED, "bool"],
  gt: [COMPARED, "bool"],
  ge: [COMPARED, "bool"],
};

describe("the operand types of operators", () => {
  const typing = (value: (w: World, ty: TyId) => Rvalue, name: Operands) => {
    const w = world();
    const ty = name === "enum" ? w.k.b.addEnum({ def: w.k.t.internEnum(["a", "b"], "E"), name: "E", variantNames: ["A", "B"] }) : w.k.t[name];
    const made = value(w, ty);
    const cx = new VerifyContext(w.k.finish(), w.k.t);
    const found = new RvalueTyping(cx, w.f.fn, { kind: "eval", value: made, span: w.f.span }).typeOf(made);
    return { found, ty, bool: w.k.t.bool, rules: cx.issues.map(({ rule }) => rule) };
  };

  test.each(Object.entries(UNARY))("%s", (operator, takes) => {
    for (const name of OPERANDS) {
      const { found, ty, rules } = typing((w, ty) => rv.unary(operator as MirUnaryOp, read(w, ty)), name);
      expect([name, found, rules]).toEqual(takes.includes(name) ? [name, ty, []] : [name, null, ["operator-type"]]);
    }
  });

  test.each(Object.entries(BINARY))("%s", (operator, [takes, result]) => {
    for (const name of OPERANDS) {
      const { found, ty, bool, rules } = typing((w, ty) => rv.binary(operator as MirBinaryOp, read(w, ty), read(w, ty)), name);
      expect([name, found, rules]).toEqual(takes.includes(name) ? [name, result === "bool" ? bool : ty, []] : [name, null, ["operator-type"]]);
    }
  });
});

function pointOf(w: World): TyId {
  return w.k.b.addStructOf(w.k.t.internShape([field("x", w.k.t.i32)]), "Point");
}
