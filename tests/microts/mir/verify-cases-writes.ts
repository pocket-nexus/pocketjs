// Cases of the rules about what a body may write and use besides its own locals: the
// array a loop or a sort runs over, cells with one writer, values that are copied, and
// nodes at two positions.

import { type FnBuilder, op, proj, rv } from "../../../microts/compiler/mir/builder.ts";
import type { CellAccessMode, MirStmt, Operand, Place, Rvalue } from "../../../microts/compiler/mir/nodes.ts";
import type { CellId, MirLocalId, TyId, UnitId } from "../../../microts/compiler/support/ids.ts";
import { field } from "../types/helpers.ts";
import { owned, zero } from "./verify-cases-refs.ts";
import { nested } from "./verify-cases-state.ts";
import { type Accepted, type Case, fnNamed, type Kit, must } from "./verify-kit.ts";

const nothing = () => {};

/** `State { items: i32[], count: i32 }` in the parameter `state`, for loops and sorts over `state.items`. */
interface StateBody {
  readonly k: Kit;
  readonly f: FnBuilder;
  readonly state: MirLocalId;
  /** `state.items` and `state.count`. */
  readonly items: Place;
  readonly count: Place;
}

export const WRITE_CASES: readonly Case[] = [
  loopCase("a push to the array", ({ k, f, items }) => f.eval(rv.rt("seq.push", [op.read(items), f.i32(1)], k.t.unit))),
  loopCase("an element written under its index", ({ k, f, items }) => f.assign(f.project(items, proj.index(f.i32(0))), rv.use(f.i32(1)))),
  loopCase("an assignment to what contains the array", ({ k, f, state }) => f.assign(f.local(state), rv.take(f.local(state)))),
  loopCase("a mut argument of a function that writes the array in it", ({ k, f, state }) => {
    f.eval(rv.call(clears(k, f.local(state).ty, 0), [f.read(state)]));
  }),
  loopCase("a mut argument of a function that hands it to one that writes the array in it", ({ k, f, state }) => {
    f.eval(rv.call(clears(k, f.local(state).ty, 2), [f.read(state)]));
  }),
  {
    rule: "loop-source",
    name: "an exclusive reference to what contains the array, whatever the function writes",
    says: "the body of a loop writes the array it runs over",
    build: (k) =>
      stateBody(
        k,
        ({ f, state, items }) => {
          const g = counts(k, f.local(state).ty);
          f.forEach({ item: "x", source: op.borrow(items) }, () => f.eval(rv.call(g, [op.borrowMut(f.local(state))])));
        },
        "owned",
      ),
  },
  {
    rule: "loop-source",
    name: "a push through a reference to what contains the array",
    says: "the body of a loop writes the array it runs over",
    build: (k) =>
      stateBody(k, ({ f, state, items }) => {
        const again = f.letRef("mut", f.local(state));
        const list = f.letRef("mut", f.local(again, proj.field("items")));
        f.forEach({ item: "x", source: op.read(items) }, () => f.eval(rv.rt("seq.clear", [f.read(list)], k.t.unit)));
      }),
  },
  {
    rule: "loop-source",
    name: "a loop over a reference, and a push to the array itself",
    says: "the body of a loop writes the array it runs over",
    build: (k) =>
      stateBody(k, ({ f, items }) => {
        const list = f.letRef("ref", items);
        f.forEach({ item: "x", source: f.read(list) }, () => f.eval(rv.rt("seq.clear", [op.read(items)], k.t.unit)));
      }),
  },
  {
    rule: "loop-source",
    name: "a called function that writes the cell, two calls away",
    says: "the body of a loop writes the array it runs over",
    build: (k) => throughCall(k, (f, xs) => f.eval(rv.rt("seq.clear", [op.read(xs)], k.t.unit)), (f, xs, g) => f.forEach({ item: "x", source: op.read(xs) }, () => f.eval(rv.call(g)))),
  },
  {
    rule: "loop-source",
    name: "mutable elements of a constant",
    says: "a loop over mutable elements of an operand with the mode borrow",
    build: (k) => owned(k, (f, xs) => f.forEach({ item: "x", binding: "mut", source: op.borrow(f.local(xs)) }, nothing)),
  },
  {
    rule: "sort-target",
    name: "a comparison that reads the array through a reference",
    says: "the body of a sort reaches the array that is sorted",
    build: (k) =>
      stateBody(k, ({ f, state, items }) => {
        const again = f.letRef("ref", f.local(state));
        const size = { ty: k.t.i32, name: "order" };
        f.sortBy({ target: items, result: size }, (_a, _b, order) => f.assign(f.local(order), rv.rt("seq.length", [f.read(again, proj.field("items"))], k.t.i32)));
      }),
  },
  {
    rule: "sort-target",
    name: "a comparison that calls a reader of the array",
    says: "the body of a sort reaches the array that is sorted",
    build: (k) =>
      throughCall(
        k,
        (f, xs) => void f.let(k.t.i32, rv.rt("seq.length", [op.read(xs)], k.t.i32)),
        (f, xs, g) =>
          f.sortBy({ target: xs, result: { ty: k.t.i32 } }, (_a, _b, order) => {
            f.eval(rv.call(g));
            zero(f, order);
          }),
      ),
  },
  {
    rule: "await-context",
    name: "a comparison that waits",
    says: "an await suspends the function inside a sort",
    build: (k) =>
      k.body(
        (f, xs) =>
          f.sortBy({ target: f.local(must(xs)), result: { ty: k.t.i32 } }, (_a, _b, order) => {
            f.eval(rv.await({ kind: "flush" }));
            zero(f, order);
          }),
        { params: [{ ty: k.t.array(k.t.i32), mutable: true }], async: true },
      ),
  },
  {
    rule: "link-write",
    name: "a function that moves a row to another component",
    says: 'the link cell of the unit "row" is written outside its setup',
    build: (k) => linkWrite(k, "function"),
  },
  {
    rule: "link-write",
    name: "a mutable reference to the link behind its capability",
    says: 'the link cell of the unit "row" is written outside its setup',
    options: { capabilities: false },
    build: (k) => {
      const { row } = nested(k);
      k.fn({ name: "f", params: k.self(row) }, (f, me) => void f.letRef("mut", f.stored(k.b.linkOf(row), f.read(must(me)))));
      return k.finish("reactive-lowered");
    },
  },
  {
    rule: "not-writable",
    name: "a tracked write to a memo",
    says: 'the cell "m" holds a computed value: a write to it is raw',
    build: (k) => memoWrite(k, "tracked"),
  },
  valueCase("clone-type", "a clone of an integer", "a clone of i32, which is bitwise copyable", (_k, f, x) => rv.clone(op.borrow(f.local(x)), "borrowed-source")),
  {
    rule: "match-bind",
    name: "a payload bound twice",
    says: "the payload is bound twice",
    build: (k) =>
      k.body((f, x) => void f.unwrap(f.local(must(x)), { kind: "some" }, [{ name: "a" }, { name: "b" }], "assert-present"), { params: [k.t.option(k.t.i32)], phase: "owned" }),
  },
  rtCase("a position that is a float", "operand 1 is an integer, not f64", (k, f) => rv.rt("text.charAt", [f.str("a"), op.float(1, k.t.f64)], k.t.str)),
  rtCase("text of an array", "a value of the type [i32] has no text", (k, f) => rv.rt("text.format", [f.str("a"), f.read(f.let(k.t.array(k.t.i32), rv.array(k.t.i32, [])))], k.t.str)),
  rtCase("the default of a closure set", "the type S has no default value", (k) => rv.rt("val.default", [], k.t.sum(k.b.addSum("S", "closure-set", [])))),
  rtCase("the element a copy leaves out, as the element itself", "operand 5 has the type i32?, not i32", (k, f) => {
    const xs = f.let(k.t.array(k.t.i32), rv.array(k.t.i32, []), "", { mutable: true });
    return rv.rt("seq.copyRange", [f.read(xs), f.i32(0), f.read(xs), f.i32(0), f.i32(1), f.i32(0)], k.t.unit);
  }),
  {
    rule: "rt-type",
    name: "a bitwise copy of a string",
    says: "operand 0 is a bitwise copy, and str has none",
    options: { rtInfo: () => ({ params: ["copy"], rest: null, caps: [], pure: true, from: "built", until: "owned" }) },
    build: (k) => k.body((f) => f.eval(rv.rt("text.trim", [f.str("a")], k.t.str))),
  },
  {
    rule: "rt-args",
    name: "a notification without its cell",
    says: '"cell.notify" has the static arguments (cell), not ()',
    options: { capabilities: false },
    build: (k) => {
      const main = k.module();
      return k.body((f) => f.eval(rv.rt("cell.notify", [f.singleton(main)], k.t.unit)));
    },
  },
  {
    rule: "await-type",
    name: "a wait for an animation that is a number",
    says: "a wait for a task has an operand of the type i32",
    build: (k) => k.body((f) => f.eval(rv.await({ kind: "animation", animation: f.i32(1) })), { async: true }),
  },
  {
    rule: "value-type",
    name: "the reply to a request as another type",
    says: "a value of the type str is stored as i32",
    build: (k) =>
      k.body((f, task) => void f.let(k.t.i32, rv.await({ kind: "request", request: f.read(must(task)) })), { params: [k.t.task(k.t.str)], async: true }),
  },
  {
    rule: "value-type",
    name: "the results of two waits as one",
    says: "a value of the type (i32, str) is stored as i32",
    build: (k) => k.body((f, a, b) => void f.let(k.t.i32, waitForBoth(f, a, b)), { params: [k.t.task(k.t.i32), k.t.task(k.t.str)], async: true }),
  },
  sharedCase("one statement in both branches", 'a statement is at a second position of the program (a "eval")', (f, flag) => {
    const stmt: MirStmt = { kind: "eval", value: rv.use(f.i32(1)), span: f.span };
    f.if_(f.read(flag), () => f.push(stmt), () => f.push(stmt));
  }),
  sharedCase("a loop that contains itself", "a block is at a second position", (f) => {
    const body = { stmts: [] as MirStmt[] };
    const loop: MirStmt = { kind: "loop", label: f.newLabel(), body, span: f.span };
    body.stmts.push({ kind: "block", label: null, body, span: f.span });
    f.push(loop);
  }),
  {
    rule: "shared-node",
    name: "one local of two functions",
    says: 'the local "p0" is at a second position',
    build: (k) => {
      const program = k.body(nothing, { params: [k.t.i32] });
      const { locals, params } = fnNamed(program, "f");
      const g = k.fn({ name: "g" });
      for (const local of locals) program.fns.get(g).locals.push(local);
      program.fns.get(g).params.push(...params);
      return program;
    },
  },
];

export const WRITES_ACCEPTED: readonly Accepted[] = [
  {
    rule: "loop-source",
    name: "a mut argument of a function that writes another field",
    build: (k) =>
      stateBody(k, ({ f, state, items }) => {
        const g = counts(k, f.local(state).ty);
        f.forEach({ item: "x", source: op.read(items) }, () => f.eval(rv.call(g, [f.read(state)])));
      }),
  },
  {
    rule: "loop-source",
    name: "a loop that writes another field, its own elements and another array",
    build: (k) =>
      stateBody(k, ({ f, items, count, state }) => {
        const again = f.letRef("mut", f.local(state));
        const other = f.let(k.t.array(k.t.i32), rv.array(k.t.i32, []), "other", { mutable: true });
        f.forEach({ item: "x", binding: "mut", source: op.read(items) }, (x) => {
          const same = f.letRef("mut", f.local(x));
          f.assign(f.local(same), rv.use(f.i32(1)));
          f.assign(count, rv.binary("add", op.read(count), f.i32(1)));
          f.assign(f.local(again, proj.field("count")), rv.use(f.i32(0)));
          f.eval(rv.rt("seq.push", [f.read(other), f.read(x)], k.t.unit));
        });
      }),
  },
  {
    rule: "loop-source",
    name: "a loop over a moved array that gives the local another one",
    build: (k) => owned(k, (f, xs) => f.forEach({ item: "x", source: op.move(f.local(xs)) }, () => f.assign(f.local(xs), rv.array(k.t.i32, [])))),
  },
  {
    rule: "loop-source",
    name: "a call that reads the cell, in a loop over it",
    build: (k) =>
      throughCall(k, (f, xs) => void f.let(k.t.i32, rv.rt("seq.length", [op.read(xs)], k.t.i32)), (f, xs, g) => f.forEach({ item: "x", source: op.read(xs) }, () => f.eval(rv.call(g)))),
  },
  { rule: "link-write", name: "the setup of the unit", build: (k) => linkWrite(k, "unit-setup") },
  { rule: "not-writable", name: "a raw write to a memo", build: (k) => memoWrite(k, "raw") },
  {
    rule: "clone-type",
    name: "a clone of a string",
    build: (k) => k.body((f, x) => void f.let(k.t.str, rv.clone(op.borrow(f.local(must(x))), "borrowed-source")), { params: [k.t.str], phase: "owned" }),
  },
  {
    rule: "await-type",
    name: "the results of two waits, of an animation and of a request",
    build: (k) =>
      k.body(
        (f, a, b) => {
          f.let(k.t.tuple([k.t.i32, k.t.str]), waitForBoth(f, a, b));
          f.let(k.t.i32, rv.await({ kind: "animation", animation: f.read(must(a)) }));
          f.let(k.t.str, rv.await({ kind: "request", request: f.read(must(b)) }));
        },
        { params: [k.t.task(k.t.i32), k.t.task(k.t.str)], async: true },
      ),
  },
  {
    rule: "shared-node",
    name: "one place and one rvalue in two statements",
    build: (k) =>
      k.body(
        (f, x) => {
          const place = f.local(must(x));
          const value = rv.use(op.read(place));
          for (let i = 0; i < 2; i++) f.assign(place, value);
        },
        { params: [{ ty: k.t.i32, mutable: true }] },
      ),
  },
];

/** A function that empties `items` of its `mut` parameter, through as many other functions as `depth` says. */
function clears(k: Kit, ty: TyId, depth: number): ReturnType<Kit["fn"]> {
  const next = depth === 0 ? null : clears(k, ty, depth - 1);
  return k.fn({ name: `clears${depth}`, params: [{ name: "x", ty, binding: "mut" }] }, (f, x) => {
    if (next !== null) f.eval(rv.call(next, [f.read(must(x))]));
    else f.eval(rv.rt("seq.clear", [op.read(f.local(must(x), proj.field("items")))], k.t.unit));
  });
}

/** A function that writes `count` of its `mut` parameter. */
function counts(k: Kit, ty: TyId): ReturnType<Kit["fn"]> {
  return k.fn({ name: "counts", params: [{ name: "x", ty, binding: "mut" }] }, (f, x) => f.assign(f.local(must(x), proj.field("count")), rv.use(f.i32(1))));
}

function stateBody(k: Kit, fill: (body: StateBody) => void, phase?: "owned") {
  const ty = k.b.addStructOf(k.t.internShape([field("items", k.t.array(k.t.i32)), field("count", k.t.i32)]), "State");
  return k.body(
    (f, param) => {
      const state = must(param);
      fill({ k, f, state, items: f.local(state, proj.field("items")), count: f.local(state, proj.field("count")) });
    },
    { params: [{ ty, mutable: true }], ...(phase === undefined ? {} : { phase }) },
  );
}

/** A loop over `state.items` whose body writes it. */
function loopCase(name: string, write: (body: StateBody) => void): Case {
  return {
    rule: "loop-source",
    name,
    says: "the body of a loop writes the array it runs over",
    build: (k) => stateBody(k, (body) => body.f.forEach({ item: "x", source: op.read(body.items) }, () => write(body))),
  };
}

/** `f` uses the cell `xs`, an array, and calls a function that calls one that touches the cell. */
function throughCall(k: Kit, touch: (f: FnBuilder, xs: Place) => void, use: (f: FnBuilder, xs: Place, callee: ReturnType<Kit["fn"]>) => void) {
  const main = k.module();
  const cell = k.plain(main, "xs", k.t.array(k.t.i32));
  const place = (f: FnBuilder) => f.cell(cell, f.singleton(main), "raw");
  const inner = k.fn({ name: "inner" }, (f) => touch(f, place(f)));
  const outer = k.fn({ name: "outer" }, (f) => f.eval(rv.call(inner)));
  const user = k.fn({ name: "f" }, (f) => use(f, place(f), outer));
  for (const fn of [inner, outer, user]) k.uses(fn, [k.capOf(main), "exclusive"]);
  return k.finish();
}

/** A function of the given role that stores the lexical reference of a row; the setup of the row when the role is that. */
function linkWrite(k: Kit, role: "function" | "unit-setup") {
  const { view, row } = nested(k);
  const fn = k.fn({ name: "f", role, params: [{ name: "outer", ty: k.t.unitref(view) }, { name: "me", ty: k.t.unitref(row) }], ret: k.t.unitref(row) }, (f, outer, me) => {
    f.assign(f.cell(k.b.linkOf(row), f.read(must(me)), "raw"), rv.use(f.read(must(outer))));
    f.ret(f.read(must(me)));
  });
  k.uses(fn, [k.capOf(row), "exclusive"]);
  if (role === "unit-setup") k.b.units.get(row).setup = fn;
  return k.finish();
}

function memoWrite(k: Kit, access: CellAccessMode) {
  const main: UnitId = k.module();
  const m: CellId = k.cell(main, "m", k.t.i32, { kind: "memo", reaction: k.reaction(main, "memo", k.t.i32), equals: { kind: "never" } });
  k.uses(k.fn({ name: "f" }, (f) => f.assign(f.cell(m, f.singleton(main), access), rv.use(f.i32(1)))), [k.capOf(main), "exclusive"]);
  return k.finish();
}

function waitForBoth(f: FnBuilder, a: MirLocalId | undefined, b: MirLocalId | undefined): Rvalue {
  const task = (local: MirLocalId | undefined): Operand => f.read(must(local));
  return rv.await({ kind: "all", members: [{ kind: "task", task: task(a) }, { kind: "task", task: task(b) }] });
}

/** An rvalue over the parameter `x: i32`, in the phase "owned". */
function valueCase(rule: Case["rule"], name: string, says: string, value: (k: Kit, f: FnBuilder, x: MirLocalId) => Rvalue): Case {
  return { rule, name, says, build: (k) => k.body((f, x) => f.eval(value(k, f, must(x))), { params: [k.t.i32], phase: "owned" }) };
}

function rtCase(name: string, says: string, value: (k: Kit, f: FnBuilder) => Rvalue): Case {
  return { rule: "rt-type", name, says, build: (k) => k.body((f) => f.eval(value(k, f))) };
}

function sharedCase(name: string, says: string, fill: (f: FnBuilder, flag: MirLocalId) => void): Case {
  const flag = (k: Kit): TyId => k.t.bool;
  return { rule: "shared-node", name, says, build: (k) => k.body((f, x) => fill(f, must(x)), { params: [flag(k)] }) };
}
