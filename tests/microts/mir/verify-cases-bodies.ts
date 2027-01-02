// Cases of the rules about the structure and the types of function bodies.

import { base, type FnBuilder, op, proj, rv } from "../../../microts/compiler/mir/builder.ts";
import type { MatchPattern, MirConst, MirWait, Operand } from "../../../microts/compiler/mir/nodes.ts";
import { idOf, type LabelId, type MirLocalId, type TyId } from "../../../microts/compiler/support/ids.ts";
import { field } from "../types/helpers.ts";
import { type Case, fnNamed, type Kit, must, params } from "./verify-kit.ts";

const nothing = () => {};
const int = (value: number): MirConst => ({ kind: "int", value: BigInt(value) });

export const STRUCTURE_CASES: readonly Case[] = [
  {
    rule: "local-declaration",
    name: "a local no statement declares",
    says: 'the local _0 ("x") is declared 0 times',
    build: (k) => k.body((f) => void f.newLocal("x", k.t.i32)),
  },
  {
    rule: "local-declaration",
    name: "a parameter declared again by a let",
    says: "is declared 2 times",
    build: (k) => k.body((f, p) => f.push({ kind: "let", local: must(p), value: null, span: f.span }), { params: [k.t.i32] }),
  },
  {
    rule: "local-scope",
    name: "a use before the declaration",
    says: "the local _0 is used outside the scope",
    build: (k) =>
      k.body((f) => {
        const x = f.newLocal("x", k.t.i32);
        f.eval(rv.use(f.read(x)));
        f.push({ kind: "let", local: x, value: rv.use(f.i32(1)), span: f.span });
      }),
  },
  {
    rule: "local-scope",
    name: "a use after the block of the declaration",
    says: "outside the scope",
    build: (k) =>
      k.body((f) => {
        let x = idOf<MirLocalId>(0);
        f.scope(() => (x = f.let(k.t.i32, rv.use(f.i32(1)))));
        f.eval(rv.use(f.read(x)));
      }),
  },
  {
    rule: "local-scope",
    name: "a use of a loop variable after the loop",
    says: "outside the scope",
    build: (k) =>
      k.body((f) => {
        let i = idOf<MirLocalId>(0);
        f.forRange({ name: "i", from: f.i32(0), to: f.i32(3) }, (local) => (i = local));
        f.eval(rv.use(f.read(i)));
      }),
  },
  {
    rule: "uninitialized-local",
    name: "a local assigned in one branch",
    says: "the local _1 has no value on some path",
    build: (k) =>
      k.body(
        (f, flag) => {
          const x = f.let(k.t.i32, null);
          f.if_(f.read(must(flag)), () => f.assign(f.local(x), rv.use(f.i32(1))));
          f.eval(rv.use(f.read(x)));
        },
        { params: [k.t.bool] },
      ),
  },
  {
    rule: "uninitialized-local",
    name: "a part of a local without a value",
    says: "has no value",
    build: (k) =>
      k.body((f) => {
        const pair = f.let(k.t.tuple([k.t.i32, k.t.str]), null, "", { mutable: true });
        f.assign(f.local(pair, proj.tupleField(0)), rv.use(f.i32(1)));
      }),
  },
  {
    rule: "label",
    name: "a break after the loop",
    says: "no enclosing statement has the label 0",
    build: (k) =>
      k.body((f) => {
        let out = idOf<LabelId>(0);
        f.loop((label) => {
          out = label;
          f.break_(label);
        });
        f.break_(out);
      }),
  },
  {
    rule: "label",
    name: "a continue of a block",
    says: "has no next turn",
    build: (k) => k.body((f) => f.block((label) => f.continue_(label))),
  },
  {
    rule: "label",
    name: "a number of labels that is not a count",
    says: "the number of labels is -1",
    build: (k) => {
      const program = k.body(() => {});
      fnNamed(program, "f").labelCount = -1;
      return program;
    },
  },
  {
    rule: "label",
    name: "a label on two statements",
    says: "the label 0 is declared twice",
    build: (k) => k.body((f) => f.block((label) => f.push({ kind: "block", label, body: { stmts: [] }, span: f.span }))),
  },
  matchCase("match-default", "an arm after the default", "an arm follows the default arm", (k) => k.t.i32, { kind: "default" }, { kind: "const", values: [int(1)] }),
  matchCase("match-default", "two defaults", "an arm follows the default arm", (k) => k.t.i32, { kind: "default" }, { kind: "default" }),
  matchCase("match-pattern", "a case of an option for an integer", 'the pattern "some" does not fit', (k) => k.t.i32, { kind: "some" }),
  matchCase("match-pattern", "a variant the sum does not have", 'has no variant "b"', sumOf("a"), { kind: "variant", name: "b" }),
  matchCase("match-pattern", "a variant of a string", "a variant pattern does not fit", (k) => k.t.str, { kind: "variant", name: "b" }),
  matchCase("match-pattern", "a constant of another kind", 'a constant of the kind "str" is not a value', (k) => k.t.i32, {
    kind: "const",
    values: [{ kind: "str", value: "a" }],
  }),
  matchCase("match-pattern", "a float constant", "a constant pattern does not fit", (k) => k.t.f64, { kind: "const", values: [{ kind: "float", value: 1 }] }),
  matchCase("match-pattern", "no constant", "has no constant", (k) => k.t.i32, { kind: "const", values: [] }),
  matchCase("match-duplicate", "a constant in two arms", "two patterns select one constant", (k) => k.t.i32,
    { kind: "const", values: [int(1), int(2)] },
    { kind: "const", values: [int(2)] },
  ),
  matchCase("match-duplicate", "a variant in two arms", 'select the variant "a"', sumOf("a"), { kind: "variant", name: "a" }, { kind: "variant", name: "a" }),
  matchCase("match-duplicate", "the absent case in two arms", 'select the case "none"', (k) => k.t.option(k.t.i32), { kind: "none" }, { kind: "none" }),
  {
    rule: "return-type",
    name: "a string from a function of an integer",
    says: "str is returned from a function that returns i32",
    build: (k) => k.body((f) => f.ret(f.str("a")), { ret: k.t.i32 }),
  },
  {
    rule: "return-type",
    name: "no value from a function of an integer",
    says: "unit is returned",
    build: (k) => k.body((f) => f.ret(), { ret: k.t.i32 }),
  },
  {
    rule: "missing-return",
    name: "a function that ends after a partial match",
    says: "the end of a function that returns i32 is reachable",
    build: (k) =>
      k.body((f, x) => f.match(f.local(must(x)), [{ pattern: { kind: "some" }, body: () => f.ret(f.i32(1)) }]), {
        params: [k.t.option(k.t.i32)],
        ret: k.t.i32,
      }),
  },
  {
    rule: "not-writable",
    name: "an assignment to an immutable parameter",
    says: "the local _0 is not mutable",
    build: (k) => k.body((f, x) => f.assign(f.local(must(x)), rv.use(f.i32(1))), { params: [k.t.i32] }),
  },
  {
    rule: "not-writable",
    name: "a second value for an immutable local in a loop",
    says: "the local _0 is not mutable",
    build: (k) =>
      k.body((f) => {
        const x = f.let(k.t.i32, null);
        f.loop(() => f.assign(f.local(x), rv.use(f.i32(1))));
      }),
  },
  {
    rule: "not-writable",
    name: "a runtime operation that writes an immutable local",
    says: "the local _0 is not mutable",
    build: (k) => k.body((f, xs) => f.eval(rv.rt("seq.clear", [f.read(must(xs))], k.t.unit)), { params: [k.t.array(k.t.i32)] }),
  },
  {
    rule: "not-writable",
    name: "a loop that writes the elements of an immutable local",
    says: "the local _0 is not mutable",
    build: (k) =>
      k.body((f, xs) => f.forEach({ item: "x", binding: "mut", source: f.read(must(xs)) }, nothing), { params: [k.t.array(k.t.i32)] }),
  },
  {
    rule: "not-writable",
    name: "an assignment to a static",
    says: "a static is not writable",
    build: (k) => {
      const table = k.b.addStatic({ name: "n", ty: k.t.i32, value: { kind: "const", value: { kind: "scalar", value: int(1) } } });
      return k.body((f) => f.assign(f.static(table), rv.use(f.i32(2))));
    },
  },
];

export const TYPING_CASES: readonly Case[] = [
  {
    rule: "place-type",
    name: "a place that carries another type",
    says: "a place of the type i32 carries the type str",
    build: (k) => k.body((f, x) => f.eval(rv.use(op.read({ ...f.local(must(x)), ty: k.t.str }))), { params: [k.t.i32] }),
  },
  {
    rule: "place-type",
    name: "a projection that does not apply",
    says: '"some" does not apply',
    build: (k) => k.body((f, x) => f.eval(rv.use(op.read({ base: base.local(must(x)), proj: [proj.some], ty: k.t.i32 }))), { params: [k.t.i32] }),
  },
  {
    rule: "place-type",
    name: "a cell reached through another unit",
    says: "the instance is not a reference of the cell's unit",
    options: { capabilities: false },
    build: (k) => {
      const c = k.plain(k.module("a"), "c", k.t.i32);
      const other = k.module("b");
      return k.body((f) => f.eval(rv.use(op.read({ base: base.cell(c, f.singleton(other), "raw"), proj: [], ty: k.t.i32 }))));
    },
  },
  constCase("an integer out of range", "the integer 300 is not a value of the type u8", (k) => op.int(300, k.t.u8)),
  constCase("a negative size", "the integer -1", (k) => op.int(-1, k.t.usize)),
  constCase("a string of an integer type", 'a constant of the kind "str"', (k) => op.constant({ kind: "str", value: "a" }, k.t.i32)),
  constCase("an absent value of a type that is not an option", 'of the kind "none"', (k) => op.none(k.t.i32)),
  constCase("a variant past the last", "the variant 2", (k) =>
    op.enumVariant(2, k.b.addEnum({ def: k.t.internEnum(["a", "b"]), name: "E", variantNames: ["A", "B"] })),
  ),
  constCase("the singleton of an arena unit", 'of the kind "singleton"', (k) => op.singleton(k.t.unitref(k.component("view")))),
  valueCase("operator-type", "operands of two types", '"add" has operands of the types i32 and f64', (f, k) => rv.binary("add", f.i32(1), op.float(1, k.t.f64))),
  valueCase("operator-type", "an integer division", '"div" does not take i32', (f) => rv.binary("div", f.i32(1), f.i32(2))),
  valueCase("operator-type", "a shift of a float", '"shl" does not take f32', (_f, k) => rv.binary("shl", op.float(1, k.t.f32), op.float(1, k.t.f32))),
  valueCase("operator-type", "a comparison of strings", '"eq" does not take str', (f) => rv.binary("eq", f.str("a"), f.str("b"))),
  valueCase("operator-type", "the negation of an integer", '"not" does not take i32', (f) => rv.unary("not", f.i32(1))),
  valueCase("operator-type", "the complement of a float", '"bitNot" does not take f64', (_f, k) => rv.unary("bitNot", op.float(1, k.t.f64))),
  valueCase("cast-type", "a bool to an integer", "there is no cast from bool to i32", (f, k) => rv.cast(f.bool(true), k.t.i32)),
  valueCase("cast-type", "an enum of strings to an integer", "there is no cast from E to i32", (_f, k) =>
    rv.cast(op.enumVariant(0, k.b.addEnum({ def: k.t.internEnum(["a"]), name: "E", variantNames: ["A"] })), k.t.i32),
  ),
  valueCase("aggregate-type", "a struct that lacks a field", "has 2 fields here, not 1", (f, k) => rv.struct(point(k), [["x", f.i32(1)]])),
  valueCase("aggregate-type", "a struct with a field of another name", 'the field "y" of P is missing', (f, k) =>
    rv.struct(point(k), [["x", f.i32(1)], ["z", f.i32(1)]]),
  ),
  valueCase("aggregate-type", "a field of another type", 'the field "y" of P has the type i32, not str', (f, k) =>
    rv.struct(point(k), [["x", f.i32(1)], ["y", f.str("a")]]),
  ),
  valueCase("aggregate-type", "a tuple of a fixed array type", 'of the kind "tuple" does not make [i32; 2]', (f, k) =>
    rv.tuple(k.t.fixed(k.t.i32, 2), [f.i32(1), f.i32(2)]),
  ),
  valueCase("aggregate-type", "a variant the sum does not have", 'S has no variant "b"', (_f, k) => rv.sum(sumOf("a")(k), "b")),
  valueCase("aggregate-type", "a present value of another type", "the field 0 of i32? has the type i32, not str", (f, k) => rv.some(k.t.option(k.t.i32), f.str("a"))),
  valueCase("aggregate-type", "a tuple with a named element", "the field 0 of (i32, str) has a name", (f, k) => ({
    kind: "aggregate",
    ty: k.t.tuple([k.t.i32, k.t.str]),
    how: { kind: "tuple" },
    fields: [{ name: "x", value: f.i32(1) }, { name: null, value: f.str("a") }],
  })),
  valueCase("array-type", "an item of another type", "the item 1 of an array of i32 has the type str", (f, k) => rv.array(k.t.i32, [f.i32(1), f.str("a")])),
  {
    rule: "call-type",
    name: "a call with too few arguments",
    says: '"g" has 1 parameters, not 0',
    build: (k) => {
      const g = k.fn({ name: "g", params: params(k.t.i32) });
      return k.body((f) => f.eval(rv.call(g)));
    },
  },
  {
    rule: "call-type",
    name: "an argument of another type",
    says: 'the parameter 0 of "g" has the type i32, not str',
    build: (k) => {
      const g = k.fn({ name: "g", params: params(k.t.i32) });
      return k.body((f) => f.eval(rv.call(g, [f.str("a")])));
    },
  },
  valueCase("rt-args", "too many operands", '"math.sqrt" takes 1 operands, not 2', (_f, k) =>
    rv.rt("math.sqrt", [op.float(1, k.t.f64), op.float(1, k.t.f64)], k.t.f64),
  ),
  valueCase("rt-args", "no string to append to", '"text.append" takes at least 1 operands, not 0', (_f, k) => rv.rt("text.append", [], k.t.unit)),
  valueCase("rt-type", "a float root of an integer type", "not of one float type", (_f, k) => rv.rt("math.sqrt", [op.float(1, k.t.f64)], k.t.f32)),
  {
    rule: "rt-type",
    name: "a pop that gives the element itself",
    says: '"seq.pop": the result has the type i32?, not i32',
    build: (k) =>
      k.body((f) => {
        const xs = f.let(k.t.array(k.t.i32), rv.array(k.t.i32, []), "xs", { mutable: true });
        f.eval(rv.rt("seq.pop", [f.read(xs)], k.t.i32));
      }),
  },
  {
    rule: "rt-type",
    name: "a push of another type",
    says: '"seq.push": operand 1 has the type i32 of the elements',
    build: (k) =>
      k.body((f) => {
        const xs = f.let(k.t.array(k.t.i32), rv.array(k.t.i32, []), "xs", { mutable: true });
        f.eval(rv.rt("seq.push", [f.read(xs), f.str("a")], k.t.unit));
      }),
  },
  valueCase("rt-type", "the length of an integer", '"text.length": operand 0 is a string, not i32', (f, k) => rv.rt("text.length", [f.i32(1)], k.t.i32)),
  valueCase("rt-type", "a search for an integer in a string", "operand 1 is a string, not i32", (f, k) => rv.rt("text.includes", [f.str("a"), f.i32(1), f.i32(0)], k.t.bool)),
  valueCase("rt-type", "a separator that is an integer", "operand 1 is a string, not i32", (f, k) => rv.rt("seq.join", [xsOf(f, k), f.i32(1)], k.t.str)),
  valueCase("rt-type", "a search for another type than that of the elements", "operand 1 has the type i32 of the elements", (f, k) =>
    rv.rt("seq.indexOf", [xsOf(f, k), f.str("a")], k.t.i32),
  ),
  valueCase("rt-type", "a concatenation of two element types", "operand 1 is a sequence of i32, not [str]", (f, k) =>
    rv.rt("seq.concat", [xsOf(f, k), f.read(f.let(k.t.array(k.t.str), rv.array(k.t.str, [])))], k.t.array(k.t.i32)),
  ),
  valueCase("rt-type", "a push to an array of a fixed length", "operand 0 has a fixed length: [i32; 1]", (f, k) => {
    const ty = k.t.fixed(k.t.i32, 1);
    return rv.rt("seq.push", [f.read(f.let(ty, rv.fixed(ty, [f.i32(1)]), "", { mutable: true })), f.i32(2)], k.t.unit);
  }),
  valueCase("rt-type", "the capacity of a plain array", "operand 0 has no capacity: [i32]", (f, k) => rv.rt("seq.capacity", [xsOf(f, k)], k.t.usize)),
  valueCase("rt-type", "the digits of a float in a radix", "operand 0 has a type that is not integer", (f, k) => rv.rt("text.fromIntRadix", [op.float(1, k.t.f64), f.i32(2)], k.t.str)),
  valueCase("rt-type", "a number from an integer", "operand 0 is a string, not i32", (f, k) => rv.rt("num.fromString", [f.i32(1)], k.t.f64)),
  valueCase("rt-type", "the characters of a string as a string", "the result has the type [str], not str", (f, k) => rv.rt("text.chars", [f.str("a")], k.t.str)),
  valueCase("rt-type", "a flat array of numbers", "the elements of operand 0 are arrays, not i32", (f, k) => rv.rt("seq.flat", [xsOf(f, k)], k.t.array(k.t.i32))),
  valueCase("rt-type", "a reference of a number", "operand 0 has a type that is not unitref", (f, k) => rv.rt("unit.erase", [f.i32(1)], k.t.instance())),
  {
    rule: "rt-type",
    name: "a splice that inserts one element",
    says: '"seq.splice": operand 3 is a sequence of i32, not i32',
    build: (k) =>
      k.body((f, xs) => f.eval(rv.rt("seq.splice", [f.read(must(xs)), f.i32(0), f.i32(0), f.i32(1)], k.t.array(k.t.i32))), { params: [{ ty: k.t.array(k.t.i32), mutable: true }] }),
  },
  {
    rule: "rt-type",
    name: "a cast to another unit than that of the static",
    says: '"unit.cast": the result has the type unitref<a>, not unitref<b>',
    build: (k) => {
      const [a, b] = [k.module("a"), k.module("b")];
      return k.body((f) => {
        const any = f.let(k.t.instance(), rv.rt("unit.erase", [f.singleton(a)], k.t.instance()));
        f.eval(rv.rt("unit.cast", [f.read(any)], k.t.unitref(b), { statics: [{ kind: "unit", unit: a }] }));
      });
    },
  },
  {
    rule: "rt-type",
    name: "a notification of a cell in an instance of another unit",
    says: 'operand 0 is the instance that holds the cell "c", of the type unitref<a>',
    options: { capabilities: false },
    build: (k) => {
      const c = k.plain(k.module("a"), "c", k.t.i32);
      const other = k.module("b");
      return k.body((f) => f.eval(rv.rt("cell.notify", [f.singleton(other)], k.t.unit, { statics: [{ kind: "cell", cell: c }] })));
    },
  },
  waitCase("a count that is a string", "a count of frames is a number, not str", (f) => ({ kind: "frames", count: f.str("a") })),
  waitCase("a wait for a number", "has an operand of the type i32", (f) => ({ kind: "all", members: [{ kind: "task", task: f.i32(1) }] })),
  waitCase("a predicate that returns nothing", '"g" is not a predicate', (_f, k) => ({ kind: "until", fn: k.fn({ name: "g" }), args: [] })),
  {
    rule: "condition-type",
    name: "an integer condition",
    says: "a condition has the type i32",
    build: (k) => k.body((f) => f.if_(f.i32(1), nothing)),
  },
  {
    rule: "loop-type",
    name: "bounds of two types",
    says: "not of one integer type",
    build: (k) => k.body((f) => f.forRange({ name: "i", from: f.i32(0), to: op.int(3, k.t.usize) }, nothing)),
  },
  {
    rule: "loop-type",
    name: "an item of another type",
    says: "the item has the type str, the elements i32",
    build: (k) =>
      k.body((f, xs) => f.forEach({ item: "x", source: f.read(must(xs)) }, (x) => void (f.fn.locals.get(x).ty = k.t.str)), { params: [k.t.array(k.t.i32)] }),
  },
  {
    rule: "loop-type",
    name: "a loop over an integer",
    says: "a loop over i32, which has no elements",
    build: (k) =>
      k.body(
        (f, x) => {
          const item = f.newLocal("x", k.t.i32);
          f.push({ kind: "forEach", label: f.newLabel(), item, index: null, source: f.read(must(x)), body: { stmts: [] }, span: f.span });
        },
        { params: [k.t.i32] },
      ),
  },
  {
    rule: "value-type",
    name: "a string in an integer local",
    says: "a value of the type str is stored as i32",
    build: (k) => k.body((f) => void f.let(k.t.i32, rv.use(f.str("a")))),
  },
  {
    rule: "value-type",
    name: "the result of an async call without a task",
    says: "a value of the type task<i32> is stored as i32",
    build: (k) => {
      const g = k.task({ name: "g", ret: k.t.i32 }, (f) => f.ret(f.i32(1)));
      const [task] = k.b.tasks;
      return k.body((f) => void f.let(k.t.i32, rv.call(g, task === undefined ? [] : [f.singleton(task.unit)])));
    },
  },
];

function matchCase(rule: Case["rule"], name: string, says: string, scrutinee: (k: Kit) => TyId, ...patterns: readonly MatchPattern[]): Case {
  return {
    rule,
    name,
    says,
    build: (k) => k.body((f, x) => f.match(f.local(must(x)), patterns.map((pattern) => ({ pattern, body: nothing }))), { params: [scrutinee(k)] }),
  };
}

function constCase(name: string, says: string, value: (k: Kit) => Operand): Case {
  return { rule: "const-type", name, says, build: (k) => k.body((f) => f.eval(rv.use(value(k)))) };
}

function valueCase(rule: Case["rule"], name: string, says: string, value: (f: FnBuilder, k: Kit) => ReturnType<typeof rv.use>): Case {
  return { rule, name, says, build: (k) => k.body((f) => f.eval(value(f, k))) };
}

function waitCase(name: string, says: string, wait: (f: FnBuilder, k: Kit) => MirWait): Case {
  return { rule: "await-type", name, says, build: (k) => k.body((f) => f.eval(rv.await(wait(f, k))), { async: true }) };
}

function sumOf(...variants: readonly string[]): (k: Kit) => TyId {
  return (k) => k.t.sum(k.b.addSum("S", "closure-set", variants.map((name) => ({ name, fields: [] }))));
}

function point(k: Kit): TyId {
  return k.b.addStructOf(k.t.internShape([field("x", k.t.i32), field("y", k.t.i32)]), "P");
}

/** A local with an empty array of `i32`. */
function xsOf(f: FnBuilder, k: Kit): Operand {
  return f.read(f.let(k.t.array(k.t.i32), rv.array(k.t.i32, [])));
}
