// Samples of reference bindings: aliases in the phase "built", and the forms the phase
// "owned" adds for payloads, moves out of storage and references as results.

import { op, proj, rv } from "../../../microts/compiler/mir/builder.ts";
import { field, literals, variant } from "../types/helpers.ts";
import { emptyDispose, emptyInit, type Sample, selfOf, start, uses } from "./samples-kit.ts";

/** The phase "built": a callee changes the array of its caller, whose elements have second names. */
export function aliasSample(): Sample {
  const { types: t, b } = start();
  const todo = b.addStructOf(t.internShape([field("title", t.str), field("done", t.bool)], { name: "Todo" }), "Todo");
  const todos = { name: "todos", ty: t.array(todo), binding: "mut" } as const;

  const toggle = b.addFn(
    { name: "toggle", role: "function", params: [todos, { name: "i", ty: t.usize }], ret: t.bool },
    (f, list, i) => {
      const at = proj.index(f.read(i));
      const first = f.letRef("ref", f.local(list, proj.index(op.int(0, t.usize))), "first");
      const done = f.let(t.bool, rv.unary("not", f.read(list, at, proj.field("done"))));
      // `first` may name the element written here.
      f.assign(f.local(list, at, proj.field("done")), rv.use(f.read(done)));
      const item = f.letRef("mut", f.local(list, at), "item");
      f.assign(f.local(item, proj.field("title")), rv.use(f.str("seen")));
      f.ret(f.read(first, proj.field("done")));
    },
  );
  const reset = b.addFn({ name: "reset", role: "function", params: [todos], ret: t.unit }, (f, list) => {
    f.forEach({ item: "todo", binding: "mut", source: f.read(list) }, (each) => {
      f.assign(f.local(each, proj.field("done")), rv.use(f.bool(false)));
    });
  });
  b.addFn({ name: "run", role: "function", ret: t.bool }, (f) => {
    const one = f.let(todo, rv.struct(todo, [["title", f.str("write")], ["done", f.bool(false)]]), "one");
    const list = f.let(t.array(todo), rv.array(todo, [f.read(one)]), "list", { mutable: true });
    const done = f.let(t.bool, rv.call(toggle, [f.read(list), op.int(0, t.usize)]), "done");
    f.eval(rv.call(reset, [f.read(list)]));
    f.ret(f.read(done));
  });
  return { types: t, program: b.finish({ init: emptyInit(b) }) };
}

/** The phase "owned": bound payloads, `take`, `replace`, `sortBy` and functions that return references. */
export function payloadsSample(): Sample {
  const { types: t, b } = start();
  const job = b.addStructOf(t.internShape([field("name", t.str), field("size", t.i32)], { name: "Job" }), "Job");
  const jobs = t.array(job);
  const title = t.option(t.str);
  const members = [variant(t, "add", field("name", t.str)), variant(t, "clear")];
  for (const { tag, shape } of members) {
    b.addStructOf(shape, `Command_${tag}`);
    const ty = t.get(literals(t, tag));
    if (ty.kind === "enum") b.addEnum({ def: ty.def, name: `Tag_${tag}`, variantNames: [String(tag)] });
  }
  const command = b.addUnion({ def: t.internUnion("kind", members), name: "Command", variantNames: ["Add", "Clear"] });
  const step = t.sum(
    b.addSum("Step", "closure-set", [
      { name: "add", fields: [{ name: "by", ty: t.i32, boxed: false }, { name: "label", ty: t.str, boxed: false }] },
      { name: "twice", fields: [] },
    ]),
  );
  const main = b.declareUnit({ name: "main", kind: "module", lexical: null, storage: { kind: "singleton" } });
  const { cap } = b.units.get(main);
  const queue = b.addCell({ name: "queue", unit: main, ty: jobs, kind: { kind: "plain" } });
  const heading = b.addCell({ name: "heading", unit: main, ty: title, kind: { kind: "plain" } });
  const self = selfOf(b, main);

  const describe = b.addFn(
    { name: "describe", role: "function", params: [{ name: "command", ty: command, binding: "ref" }], ret: t.str },
    (f, of) => {
      f.match(
        f.local(of),
        [
          {
            pattern: { kind: "variant", name: "Add" },
            binds: [{ name: "added", binding: "ref" }],
            body: (added) => {
              const text = f.let(t.str, rv.rt("text.format", [f.str("add "), op.borrow(f.local(added, proj.field("name")))], t.str));
              f.ret(op.move(f.local(text)));
            },
          },
          { pattern: { kind: "variant", name: "Clear" }, body: () => f.ret(f.str("clear")) },
        ],
        { exhaustive: true },
      );
    },
  );
  b.addFn(
    { name: "apply", role: "dispatch", params: [{ name: "step", ty: step }, { name: "x", ty: t.i32 }], ret: t.i32 },
    (f, callee, x) => {
      f.match(
        f.local(callee),
        [
          {
            pattern: { kind: "variant", name: "add" },
            binds: [{ field: "by", name: "by" }, { field: "label", name: "label", binding: "ref" }],
            body: (by, label) => {
              const size = f.let(t.i32, rv.rt("text.length", [op.borrow(f.local(label))], t.i32));
              const sum = f.let(t.i32, rv.binary("add", op.copy(f.local(by)), op.copy(f.local(size))));
              f.ret(op.copy(f.local(sum)));
            },
          },
          {
            pattern: { kind: "variant", name: "twice" },
            body: () => {
              const product = f.let(t.i32, rv.binary("mul", op.copy(f.local(x)), f.i32(2)));
              f.ret(op.copy(f.local(product)));
            },
          },
        ],
        { exhaustive: true },
      );
    },
  );

  const first = b.addFn(
    { name: "first", role: "function", params: [{ name: "jobs", ty: jobs, binding: "ref" }], ret: job, retRef: { kind: "param", index: 0 } },
    (f, list) => {
      const size = f.let(t.usize, rv.rt("seq.length", [op.borrow(f.local(list))], t.usize));
      const empty = f.let(t.bool, rv.binary("eq", op.copy(f.local(size)), op.int(0, t.usize)));
      f.if_(op.copy(f.local(empty)), () => f.trap("throw", f.str("no job")));
      f.ret(op.borrow(f.local(list, proj.index(op.int(0, t.usize)))));
    },
  );
  const pending = b.addFn({ name: "pending", role: "function", params: [self], ret: jobs, retRef: { kind: "cap", cap } }, (f, me) => {
    f.ret(op.borrow(f.stored(queue, op.copy(f.local(me)))));
  });
  const rename = b.addFn({ name: "rename", role: "function", params: [self, { name: "text", ty: t.str }], ret: title }, (f, me, text) => {
    const data = f.letRef("mut", f.instance(main, op.copy(f.local(me))), "data");
    const next = f.let(title, rv.some(title, op.move(f.local(text))), "next");
    const old = f.let(title, rv.replace(f.local(data, proj.cell(heading)), op.move(f.local(next))), "old");
    f.ret(op.move(f.local(old)));
  });
  const drain = b.addFn({ name: "drain", role: "function", params: [self], ret: jobs }, (f, me) => {
    const all = f.let(jobs, rv.take(f.stored(queue, op.copy(f.local(me)))), "all", { mutable: true });
    f.sortBy({ target: f.local(all), result: { ty: t.i32 } }, (x, y, order) => {
      const size = (of: typeof x) => op.copy(f.local(of, proj.field("size")));
      f.assign(f.local(order), rv.binary("sub", size(x), size(y)));
    });
    f.ret(op.move(f.local(all)));
  });
  const summary = b.addFn({ name: "summary", role: "function", params: [self], ret: t.str }, (f, me) => {
    const stored = f.stored(heading, op.copy(f.local(me)));
    const [text] = f.unwrap(stored, { kind: "some" }, [{ name: "text", binding: "ref" }], "assert-present");
    const list = f.let(jobs, rv.call(pending, [op.copy(f.local(me))]), "list", { binding: "ref" });
    const next = f.let(job, rv.call(first, [op.borrow(f.local(list))]), "next", { binding: "ref" });
    const line = f.let(t.str, rv.rt("text.format", [op.borrow(f.local(text)), op.borrow(f.local(next, proj.field("name")))], t.str));
    f.ret(op.move(f.local(line)));
  });

  const setup = b.addFn({ name: "main.setup", role: "unit-setup", ret: t.unitref(main) }, (f) => {
    f.assign(f.stored(queue, f.singleton(main)), rv.array(job, []));
    f.assign(f.stored(heading, f.singleton(main)), rv.use(op.none(title)));
    f.ret(f.singleton(main));
  });
  b.defineUnit(main, { setup, dispose: emptyDispose(b, main) });
  const init = b.addFn({ name: "init", role: "entry", ret: t.unit }, (f) => {
    const me = f.let(t.unitref(main), rv.call(setup));
    f.eval(rv.call(rename, [op.copy(f.local(me)), f.str("jobs")]));
    f.eval(rv.call(drain, [op.copy(f.local(me))]));
  });
  uses(b, pending, [cap, "shared"]);
  uses(b, summary, [cap, "shared"]);
  for (const fn of [rename, drain, setup, init]) uses(b, fn, [cap, "exclusive"]);
  b.addExport({ kind: "fn", name: "describe", fn: describe });
  const program = b.finish({ init });
  program.phase = "owned";
  return { types: t, program };
}

/** The phase "owned": a reference that each path binds to a place of its own. */
export function pathsSample(): Sample {
  const { types: t, b } = start();
  const lent = (name: string) => ({ name, ty: t.array(t.str), binding: "ref" }) as const;
  b.addFn({ name: "chosen", role: "function", params: [{ name: "flag", ty: t.bool }, lent("xs"), lent("ys")], ret: t.i32 }, (f, flag, xs, ys) => {
    const made = f.let(t.str, null, "made", { mutable: true });
    const text = f.let(t.str, null, "text", { binding: "ref" });
    f.if_(
      op.copy(f.local(flag)),
      () => f.assign(f.local(text), rv.ref(f.local(xs, proj.index(op.int(0, t.usize))))),
      () => {
        f.assign(f.local(made), rv.rt("seq.join", [op.borrow(f.local(ys)), f.str(", ")], t.str));
        f.assign(f.local(text), rv.ref(f.local(made)));
      },
    );
    const size = f.let(t.i32, rv.rt("text.length", [op.borrow(f.local(text))], t.i32));
    f.ret(op.copy(f.local(size)));
  });
  const program = b.finish({ init: emptyInit(b) });
  program.phase = "owned";
  return { types: t, program };
}
