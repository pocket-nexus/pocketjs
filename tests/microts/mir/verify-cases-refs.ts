// Cases of the rules about reference bindings, moves and the statements that bind or
// order parts of a value.

import { base, type FnBuilder, op, proj, rv } from "../../../microts/compiler/mir/builder.ts";
import type { MatchPattern, MirPhase, Operand, Place } from "../../../microts/compiler/mir/nodes.ts";
import type { MirLocalId, TyId } from "../../../microts/compiler/support/ids.ts";
import { type Case, type Kit, must } from "./verify-kit.ts";

const nothing = () => {};

export const REFERENCE_CASES: readonly Case[] = [
  refCase("a ref local that holds a value", 'the local _1 with the binding "ref" is declared without a reference', (f, xs, k) => {
    f.let(k.t.i32, rv.use(f.i32(1)), "", { binding: "ref" });
    f.eval(rv.use(f.read(xs)));
  }),
  refCase("a mut local without a value", 'with the binding "mut" is declared without a reference', (f, _xs, k) => void f.let(k.t.i32, null, "", { binding: "mut" })),
  refCase("a mut local of a shared reference", 'with a reference for the binding "ref"', (f, xs) => {
    const place = f.local(xs);
    f.let(place.ty, rv.ref(place, false), "", { binding: "mut" });
  }),
  refCase("a value local of a reference", 'the local _1 with the binding "value"', (f, xs) => {
    const place = f.local(xs);
    f.let(place.ty, rv.ref(place));
  }),
  refCase("a reference stored in a place", "a reference is stored in a place", (f, xs) => f.assign(f.local(xs), rv.ref(f.local(xs)))),
  refCase("a reference that gets its place later before the phase owned", "the reference local _1 is declared without a place in the phase built", (f, xs) => {
    const later = f.let(f.fn.locals.get(xs).ty, null, "later", { binding: "ref" });
    f.assign(f.local(later), rv.ref(f.local(xs)));
  }),
  {
    rule: "ref-binding",
    name: "an exclusive reference for a local that gets its place later",
    says: 'the local _1 with the binding "ref" is bound to an exclusive reference',
    build: (k) =>
      owned(k, (f, xs) => {
        const later = f.let(f.fn.locals.get(xs).ty, null, "later", { binding: "ref" });
        f.assign(f.local(later), rv.ref(f.local(xs), true));
      }),
  },
  {
    rule: "ref-bound-once",
    name: "a second binding on one path",
    says: "the reference local _1 names a place already on some path to this binding",
    build: (k) =>
      owned(k, (f, xs) => {
        const later = f.let(f.fn.locals.get(xs).ty, null, "later", { binding: "ref" });
        f.if_(f.bool(true), () => f.assign(f.local(later), rv.ref(f.local(xs))));
        f.assign(f.local(later), rv.ref(f.local(xs)));
      }),
  },
  {
    rule: "uninitialized-local",
    name: "a reference that one path does not bind",
    says: "the local _1 has no value on some path to this use",
    build: (k) =>
      owned(k, (f, xs) => {
        const later = f.let(f.fn.locals.get(xs).ty, null, "later", { binding: "ref" });
        f.if_(f.bool(true), () => f.assign(f.local(later), rv.ref(f.local(xs))));
        f.eval(rv.rt("seq.length", [op.borrow(f.local(later))], k.t.i32));
      }),
  },
  refCase("a reference nothing holds", "a reference is made and not bound", (f, xs) => f.eval(rv.ref(f.local(xs)))),
  refCase("a loop index that is a reference", 'the index _2 has the binding "ref"', (f, xs, k) =>
    f.forEach({ item: "x", source: f.read(xs), index: { name: "i", ty: k.t.usize } }, (_x, i) => void (f.fn.locals.get(must(i ?? undefined)).binding = "ref")),
  ),
  refCase("a range variable that is a reference", 'the variable _1 has the binding "ref"', (f) =>
    f.forRange({ name: "i", from: f.i32(0), to: f.i32(1) }, (i) => void (f.fn.locals.get(i).binding = "ref")),
  ),
  {
    rule: "ref-binding",
    name: "a value local that receives the reference a call returns",
    says: 'the local _1 with the binding "value" is declared with a reference',
    build: (k) => returned(k, "value"),
  },
  {
    rule: "ref-binding",
    name: "a mut local that receives the reference a call returns",
    says: 'the local _1 with the binding "mut" is declared with a reference for the binding "ref"',
    build: (k) => returned(k, "mut"),
  },
  {
    rule: "mut-argument",
    name: "a constant for a mut parameter",
    says: '"g" writes its operand 0, which is a constant',
    build: (k) => passed(k, "built", (f) => f.i32(1)),
  },
  {
    rule: "mut-argument",
    name: "a copy for a mut parameter after ownership",
    says: '"g" writes its operand 0, which has the mode copy',
    build: (k) => passed(k, "owned", (_f, place) => op.copy(place)),
  },
  {
    rule: "mut-argument",
    name: "a constant an operation writes",
    says: '"text.append" writes its operand 0, which is a constant',
    build: (k) => k.body((f) => f.eval(rv.rt("text.append", [f.str("a")], k.t.unit))),
  },
  {
    rule: "mut-argument",
    name: "a borrowed array an operation writes",
    says: '"seq.clear" writes its operand 0, which has the mode borrow',
    build: (k) => owned(k, (f, xs) => f.eval(rv.rt("seq.clear", [op.borrow(f.local(xs))], k.t.unit))),
  },
  {
    rule: "mut-argument",
    name: "a constant for a mut parameter of an awaited predicate",
    says: '"g" writes its operand 0, which is a constant',
    build: (k) => {
      const g = k.fn({ name: "g", params: [{ name: "x", ty: k.t.i32, binding: "mut" }], ret: k.t.bool }, (f) => f.ret(f.bool(true)));
      return k.body((f) => f.eval(rv.await({ kind: "all", members: [{ kind: "until", fn: g, args: [f.i32(1)] }] })), { async: true });
    },
  },
  {
    rule: "ret-ref",
    name: "a returned reference before ownership",
    says: "a function returns a reference in the phase repr-selected",
    build: (k) => returning(k, "ref", "repr-selected"),
  },
  {
    rule: "ret-ref",
    name: "a reference into a parameter that holds a value",
    says: 'into the parameter _0 with the binding "value"',
    build: (k) => returning(k, "value", "owned"),
  },
  {
    rule: "ret-ref",
    name: "a reference into a local",
    says: "points into the local _0, which is not a parameter",
    build: (k) => {
      const fn = k.b.fns.get(k.fn({ name: "f" }, (f) => void f.let(k.t.i32, rv.use(f.i32(1)))));
      fn.retRef = { kind: "param", local: [...fn.locals.ids()][0] ?? must(undefined) };
      return k.finish("owned");
    },
  },
  {
    rule: "ret-ref",
    name: "a reference into a capability the function does not list",
    says: 'into the capability "main", which the function does not list',
    build: (k) => {
      k.fn({ name: "f", retRef: { kind: "cap", cap: k.capOf(k.module()) } });
      return k.finish("owned");
    },
  },
  {
    rule: "move-source",
    name: "a move out of a reference",
    says: "a move out of the reference _0",
    build: (k) => k.body((f, text) => f.eval(rv.use(op.move(f.local(must(text))))), { params: [{ ty: k.t.str, binding: "mut" }], phase: "owned" }),
  },
  {
    rule: "move-source",
    name: "a move out of a capability",
    says: "a move out of a cap",
    options: { capabilities: false },
    build: (k) => {
      const main = k.module();
      const c = k.plain(main, "c", k.t.str);
      return k.body((f) => f.eval(rv.use(op.move(f.stored(c, f.singleton(main))))), { phase: "owned" });
    },
  },
  {
    rule: "take-default",
    name: "a take of a closure set",
    says: "a take leaves the default of S, which has none",
    build: (k) => emptied(k, k.t.sum(k.b.addSum("S", "closure-set", []))),
  },
  { rule: "take-default", name: "a take of a task", says: "which has none", build: (k) => emptied(k, k.t.task(k.t.i32)) },
  {
    rule: "value-type",
    name: "a replacement of another type",
    says: "a value of the type str replaces one of the type i32",
    build: (k) => k.body((f, x) => f.eval(rv.replace(f.local(must(x)), f.str("a"))), { params: [{ ty: k.t.i32, mutable: true }] }),
  },
  writeCase("a take of an immutable local", "value", "the local _0 is not mutable", (f, xs) => f.eval(rv.take(f.local(xs)))),
  writeCase("a replace of an immutable local", "value", "the local _0 is not mutable", (f, xs, k) =>
    f.eval(rv.replace(f.local(xs), f.read(f.let(k.t.array(k.t.i32), rv.array(k.t.i32, []))))),
  ),
  writeCase("a mutable reference to an immutable local", "value", "the local _0 is not mutable", (f, xs) => void f.letRef("mut", f.local(xs))),
  writeCase("a sort of an immutable local", "value", "the local _0 is not mutable", (f, xs, k) =>
    f.sortBy({ target: f.local(xs), result: { ty: k.t.i32 } }, (_a, _b, order) => f.assign(f.local(order), rv.use(f.i32(0)))),
  ),
  writeCase("an assignment to a ref local", "ref", "the local _0 is a shared reference", (f, xs, k) => f.assign(f.local(xs), rv.array(k.t.i32, []))),
  writeCase("an assignment below a ref local", "ref", "the local _0 is a shared reference", (f, xs) => f.assign(f.local(xs, proj.index(f.i32(0))), rv.use(f.i32(1)))),
  writeCase("an operation that writes through a ref local", "ref", "the local _0 is a shared reference", (f, xs, k) => f.eval(rv.rt("seq.clear", [f.read(xs)], k.t.unit))),
  writeCase("a ref local as the argument of a mut parameter", "ref", "the local _0 is a shared reference", (f, xs, k) => {
    const g = k.fn({ name: "g", params: [{ name: "x", ty: k.t.array(k.t.i32), binding: "mut" }] });
    f.eval(rv.call(g, [f.read(xs)]));
  }),
  {
    rule: "range-variable",
    name: "an assignment to the variable of a range",
    says: "the body of a range loop writes its variable _0",
    build: (k) =>
      k.body((f) =>
        f.forRange({ name: "i", from: f.i32(0), to: f.i32(3) }, (i) => {
          f.fn.locals.get(i).mutable = true;
          f.assign(f.local(i), rv.use(f.i32(1)));
        }),
      ),
  },
  placeCase("a member of a sum", '"variant" does not apply', (k) => k.t.sum(k.b.addSum("S", "closure-set", [{ name: "a", fields: [] }])), () => [proj.variant("a")]),
  placeCase("a field of a variant of an option", '"variantField" does not apply', (k) => k.t.option(k.t.i32), () => [proj.variantField("some", "x")]),
  placeCase("a field of a missing variant", 'has no variant "b"', sumWithField, () => [proj.variantField("b", "by")]),
  placeCase("a missing field of a variant", 'has no field "to"', sumWithField, () => [proj.variantField("a", "to")]),
  placeCase("an index that is an element itself", "an index inside a place is a constant or an unprojected local", (k) => k.t.array(k.t.i32), (f, xs) => [
    proj.index(f.read(xs, proj.index(f.i32(0)))),
  ]),
  {
    rule: "place-type",
    name: "a place at a bare capability",
    says: "a place cannot end at a capability",
    options: { capabilities: false },
    build: (k) => {
      const cap = k.capOf(k.module());
      return k.body((f) => f.eval(rv.use(op.read({ base: base.cap(cap), proj: [], ty: k.t.i32 }))), { phase: "reactive-lowered" });
    },
  },
];

export const STATEMENT_CASES: readonly Case[] = [
  {
    rule: "match-exhaustive",
    name: "one of two cases",
    says: "do not cover every value of i32?",
    build: (k) => k.body((f, x) => f.match(f.local(must(x)), [{ pattern: { kind: "some" }, body: nothing }], { exhaustive: true }), { params: [k.t.option(k.t.i32)] }),
  },
  {
    rule: "missing-return",
    name: "a function that ends after a match that covers every value and is not marked",
    says: "the end of a function that returns i32 is reachable",
    build: (k) =>
      k.body((f, x) => f.match(f.local(must(x)), (["some", "none"] as const).map((kind) => ({ pattern: { kind }, body: () => f.ret(f.i32(1)) }))), {
        params: [k.t.option(k.t.i32)],
        ret: k.t.i32,
      }),
  },
  bindCase("a payload of another type", "the local _1 has the type str, the part it binds i32", (k) => k.t.option(k.t.i32), { kind: "some" }, null, (k) => k.t.str),
  bindCase("a payload of the absent case", "binds a payload, which the pattern does not have", (k) => k.t.option(k.t.i32), { kind: "none" }, null, (k) => k.t.i32),
  bindCase("a field of a present option", 'binds the field "x", which', (k) => k.t.option(k.t.i32), { kind: "some" }, "x", (k) => k.t.i32),
  bindCase("a whole variant of a sum", "binds a payload, which", sumWithField, { kind: "variant", name: "a" }, null, (k) => k.t.i32),
  bindCase("a field the variant does not have", 'binds the field "to", which', sumWithField, { kind: "variant", name: "a" }, "to", (k) => k.t.i32),
  {
    rule: "local-declaration",
    name: "a local that a let and a bind declare",
    says: "is declared 2 times",
    build: (k) =>
      owned(k, (f) => {
        const ty = k.t.option(k.t.i32);
        const some = f.let(ty, rv.use(op.none(ty)));
        const x = f.let(k.t.i32, null);
        f.push({ kind: "unwrap", place: f.local(some), pattern: { kind: "some" }, binds: [{ field: null, local: x }], trap: "assert-present", span: f.span });
      }),
  },
  {
    rule: "local-scope",
    name: "a bound local in another arm",
    says: "the local _1 is used outside the scope",
    build: (k) =>
      k.body(
        (f, x) => {
          let bound: MirLocalId | undefined;
          f.match(f.local(must(x)), [
            { pattern: { kind: "some" }, binds: [{ name: "y" }], body: (y) => void (bound = y) },
            { pattern: { kind: "none" }, body: () => f.eval(rv.use(op.copy(f.local(must(bound))))) },
          ]);
        },
        { params: [k.t.option(k.t.i32)], phase: "owned" },
      ),
  },
  {
    rule: "unwrap-pattern",
    name: "an unwrap of the absent case",
    says: 'an unwrap with the pattern "none"',
    build: (k) => unwrapped(k, { kind: "none" }),
  },
  { rule: "match-pattern", name: "an unwrap of a variant of an option", says: "a variant pattern does not fit", build: (k) => unwrapped(k, { kind: "variant", name: "a" }) },
  sortCase("sort-type", "a sort of a fixed array", "neither an array nor a capacity buffer", (f, _xs, k) => {
    const ty = k.t.fixed(k.t.i32, 2);
    const pair = f.let(ty, rv.fixed(ty, [f.i32(2), f.i32(1)]), "", { mutable: true });
    f.sortBy({ target: f.local(pair), result: { ty: k.t.i32 } }, (_a, _b, order) => zero(f, order));
  }),
  sortCase("sort-type", "elements that the sort gives out", 'the element _1 has the binding "value"', (f, xs, k) =>
    f.sortBy({ target: f.local(xs), result: { ty: k.t.i32 } }, (a, _b, order) => {
      f.fn.locals.get(a).binding = "value";
      zero(f, order);
    }),
  ),
  sortCase("sort-type", "an element of another type", "the element _2 has the type str, not i32", (f, xs, k) =>
    f.sortBy({ target: f.local(xs), result: { ty: k.t.i32 } }, (_a, b, order) => {
      f.fn.locals.get(b).ty = k.t.str;
      zero(f, order);
    }),
  ),
  sortCase("sort-type", "a result that is a bool", "the result of a comparison has the type bool", (f, xs, k) =>
    f.sortBy({ target: f.local(xs), result: { ty: k.t.i32 } }, (_a, _b, order) => {
      f.fn.locals.get(order).ty = k.t.bool;
      f.assign(f.local(order), rv.use(f.bool(true)));
    }),
  ),
  sortCase("sort-target", "a comparison that reads the array", "the body of a sort reaches the array that is sorted", (f, xs, k) =>
    f.sortBy({ target: f.local(xs), result: { ty: k.t.i32 } }, (_a, _b, order) => f.assign(f.local(order), rv.use(f.read(xs, proj.index(f.i32(0)))))),
  ),
  sortCase("sort-result", "a comparison without a result", "ends without a result on some path", (f, xs, k) => f.sortBy({ target: f.local(xs), result: { ty: k.t.i32 } }, nothing)),
  sortCase("sort-result", "a comparison that returns from the function", "a return leaves the body of a sort", (f, xs, k) =>
    f.sortBy({ target: f.local(xs), result: { ty: k.t.i32 } }, () => f.ret()),
  ),
  sortCase("sort-result", "a comparison that leaves a loop around the sort", "a break leaves the body of a sort", (f, xs, k) =>
    f.loop((label) => f.sortBy({ target: f.local(xs), result: { ty: k.t.i32 } }, () => f.break_(label))),
  ),
  trapCase("a throw without a message", 'the reason "throw" has no message', (f) => f.push({ kind: "trap", reason: "throw", message: null, span: f.span })),
  trapCase("a message of another reason", 'the reason "unreachable" has a message', (f) => f.push({ kind: "trap", reason: "unreachable", message: f.str("a"), span: f.span })),
  trapCase("a message that is a number", "the message of a trap has the type i32", (f) => f.trap("throw", f.i32(1))),
  {
    rule: "trap-message",
    name: "an unwrap that throws",
    says: "an unwrap has no message for a throw",
    build: (k) => unwrapped(k, { kind: "some" }, "throw"),
  },
];

/** A program in the phase "owned" with a mutable array of `i32`. */
export function owned(k: Kit, fill: (f: FnBuilder, xs: MirLocalId) => void) {
  return k.body((f, xs) => fill(f, must(xs)), { params: [{ ty: k.t.array(k.t.i32), mutable: true }], phase: "owned" });
}

/** A call of `g`, whose parameter is `mut`, with an argument made from a mutable local. */
export function passed(k: Kit, phase: MirPhase, argument: (f: FnBuilder, place: Place) => Operand) {
  const g = k.fn({ name: "g", params: [{ name: "x", ty: k.t.i32, binding: "mut" }] });
  return k.body((f, x) => f.eval(rv.call(g, [argument(f, f.local(must(x)))])), { params: [{ ty: k.t.i32, mutable: true }], phase });
}

/** The function `f` returns its parameter by reference. */
export function returning(k: Kit, binding: "value" | "ref", phase: MirPhase) {
  k.fn({ name: "f", params: [{ name: "x", ty: k.t.i32, binding }], ret: k.t.i32, retRef: { kind: "param", index: 0 } }, (f) => f.trap("unreachable"));
  return k.finish(phase);
}

/** A local that receives the reference `first` returns. */
export function returned(k: Kit, binding: "value" | "ref" | "mut") {
  const ty = k.t.array(k.t.i32);
  const first = k.fn({ name: "first", params: [{ name: "xs", ty, binding: "ref" }], ret: k.t.i32, retRef: { kind: "param", index: 0 } }, (f, xs) =>
    f.ret(op.borrow(f.local(must(xs), proj.index(f.i32(0))))),
  );
  return k.body((f, xs) => void f.let(k.t.i32, rv.call(first, [op.borrow(f.local(must(xs)))]), "", { binding }), { params: [ty], phase: "owned" });
}

export function emptied(k: Kit, ty: TyId) {
  return k.body((f, x) => f.eval(rv.take(f.local(must(x)))), { params: [{ ty, mutable: true }] });
}

export function unwrapped(k: Kit, pattern: MatchPattern, trap: "assert-present" | "throw" = "assert-present") {
  return k.body((f, x) => f.push({ kind: "unwrap", place: f.local(must(x)), pattern, binds: [], trap, span: f.span }), { params: [k.t.option(k.t.i32)], phase: "owned" });
}

export function sumWithField(k: Kit): TyId {
  return k.t.sum(k.b.addSum("S", "closure-set", [{ name: "a", fields: [{ name: "by", ty: k.t.i32, boxed: false }] }]));
}

export function zero(f: FnBuilder, local: MirLocalId): void {
  f.assign(f.local(local), rv.use(f.i32(0)));
}

function refCase(name: string, says: string, fill: (f: FnBuilder, xs: MirLocalId, k: Kit) => void): Case {
  return { rule: "ref-binding", name, says, build: (k) => k.body((f, xs) => fill(f, must(xs), k), { params: [{ ty: k.t.array(k.t.i32), mutable: true }] }) };
}

function writeCase(name: string, binding: "value" | "ref", says: string, fill: (f: FnBuilder, xs: MirLocalId, k: Kit) => void): Case {
  return { rule: "not-writable", name, says, build: (k) => k.body((f, xs) => fill(f, must(xs), k), { params: [{ ty: k.t.array(k.t.i32), binding }] }) };
}

/** A read of a place below a parameter that the builder would refuse to make. */
function placeCase(name: string, says: string, ty: (k: Kit) => TyId, steps: (f: FnBuilder, x: MirLocalId) => Place["proj"]): Case {
  return {
    rule: "place-type",
    name,
    says,
    build: (k) => k.body((f, x) => f.eval(rv.use(op.read({ base: base.local(must(x)), proj: steps(f, must(x)), ty: k.t.i32 }))), { params: [ty(k)] }),
  };
}

function bindCase(name: string, says: string, scrutinee: (k: Kit) => TyId, pattern: MatchPattern, field: string | null, ty: (k: Kit) => TyId): Case {
  return {
    rule: "match-bind",
    name,
    says,
    build: (k) =>
      k.body(
        (f, x) => {
          const local = f.newLocal("y", ty(k));
          f.push({ kind: "match", scrutinee: f.local(must(x)), arms: [{ pattern, binds: [{ field, local }], body: { stmts: [] } }], exhaustive: false, span: f.span });
        },
        { params: [scrutinee(k)], phase: "owned" },
      ),
  };
}

function sortCase(rule: "sort-type" | "sort-target" | "sort-result", name: string, says: string, fill: (f: FnBuilder, xs: MirLocalId, k: Kit) => void): Case {
  return { rule, name, says, build: (k) => k.body((f, xs) => fill(f, must(xs), k), { params: [{ ty: k.t.array(k.t.i32), mutable: true }] }) };
}

function trapCase(name: string, says: string, fill: (f: FnBuilder) => void): Case {
  return { rule: "trap-message", name, says, build: (k) => k.body(fill) };
}
