// Programs that each come close to breaking one rule and do not.

import { dep, op, proj, rv, via } from "../../../microts/compiler/mir/builder.ts";
import { rtOpInfo } from "../../../microts/compiler/mir/rtops.ts";
import { field, variant } from "../types/helpers.ts";
import { emptied, owned, passed, returned, returning, sumWithField, unwrapped, zero } from "./verify-cases-refs.ts";
import { dependency, erased, nested, recursiveSum, refreshed } from "./verify-cases-state.ts";
import { literalEnum } from "./verify-cases-tables.ts";
import { type Accepted, type Kit, must } from "./verify-kit.ts";

export const ACCEPTED: readonly Accepted[] = [
  {
    rule: "unit-lexical",
    name: "a component without a lexical unit, with a branch that has a slot",
    build: (k) => {
      k.unit("slot", "slot", k.unit("branch", "branch", k.component("view"), { kind: "arena" }));
      return k.finish();
    },
  },
  {
    rule: "unit-link",
    name: "a row in a component with its link, and a branch in a module without one",
    build: (k) => {
      nested(k);
      k.unit("branch", "branch", k.module());
      return k.finish();
    },
  },
  {
    rule: "child-site",
    name: "a component that contains itself below a region",
    build: (k) => {
      const view = k.component("view");
      k.b.addChild(view, { unit: view, via: "child", controller: k.reaction(view, "region") });
      k.b.addChild(k.module(), { unit: view, via: "child", controller: null });
      return k.finish();
    },
  },
  {
    rule: "row-item-cell",
    name: "the item of a row in a row",
    build: (k) => {
      k.cell(nested(k).row, "item", k.t.str, { kind: "rowItem", storage: "lent" });
      return k.finish();
    },
  },
  {
    rule: "reaction-state-cell",
    name: "the state of a reaction of its unit after the reactive lowering",
    build: (k) => {
      const main = k.module();
      k.cell(main, "state", k.t.u32, { kind: "reactionState", reaction: k.reaction(main, "effect") });
      return k.finish("reactive-lowered", { runReaction: k.dispatchEntry("react") });
    },
  },
  { rule: "dep-via", name: "the lexical ancestor that holds the cell", build: (k) => dependency(k, ({ outer }) => dep.key(outer, via.up(1))) },
  { rule: "dep-via", name: "a reference known at run time", build: (k) => dependency(k, ({ outer }) => dep.key(outer, via.dynamic)) },
  {
    rule: "dep-via",
    name: "a cell of a singleton",
    build: (k) => {
      const c = k.plain(k.module(), "c", k.t.i32);
      return dependency(k, () => dep.key(c, via.singleton));
    },
  },
  { rule: "dep-path", name: "the length of an array in an element", build: (k) => dependency(k, ({ own }) => dep.key(own, via.self, dep.elem, dep.field("xs"), dep.length)) },
  {
    rule: "slot-fn",
    name: "the dispatch functions and a branch whose setup takes more than its lexical reference",
    build: (k) => {
      const main = k.module();
      const branch = k.unit("branch", "branch", main);
      const given = [{ name: "outer", ty: k.t.unitref(main) }, { name: "x", ty: k.t.i32 }];
      k.b.units.get(branch).setup = k.fn({ name: "setup", role: "unit-setup", params: given, ret: k.t.unitref(branch) }, (f) => f.ret(f.singleton(branch)));
      const event = k.t.sum(k.b.addSum("Event", "input-event", []));
      return k.finish("built", { runReaction: k.dispatchEntry("react"), runHandler: k.dispatchEntry("handle", [event]), resumeTask: k.dispatchEntry("resume") });
    },
  },
  { rule: "refresh-fn", name: "the refresh function of a memo after the reactive lowering", build: (k) => refreshed(k, "memo", "refresh", "reactive-lowered") },
  {
    rule: "instance-type",
    name: "an erased reference that is cast back",
    build: (k) => erased(k, (f, operand, main) => void f.let(k.t.unitref(main), rv.rt("unit.cast", [operand], k.t.unitref(main), { statics: [{ kind: "unit", unit: main }] }))),
  },
  {
    rule: "unitdata-type",
    name: "the storage of an instance that is lent to a function",
    build: (k) => {
      const main = k.module();
      const c = k.plain(main, "c", k.t.i32);
      const g = k.fn({ name: "g", params: [{ name: "data", ty: k.t.unitdata(main), binding: "mut" }] }, (f, data) => f.assign(f.local(must(data), proj.cell(c)), rv.use(f.i32(0))));
      const f = k.fn({ name: "f" }, (f) => {
        const data = f.letRef("mut", f.instance(main, f.singleton(main)));
        f.eval(rv.call(g, [op.borrowMut(f.local(data))]));
      });
      k.uses(f, [k.capOf(main), "exclusive"]);
      return k.finish("owned");
    },
  },
  { rule: "sum-boxed", name: "a boxed field that stores its own sum, and an array of the sum", build: (k) => recursiveSum(k, true) },
  {
    rule: "input-event-sum",
    name: "one sum of input events beside other sums",
    build: (k) => {
      k.b.addSum("Event", "input-event", []);
      k.b.addSum("Set", "closure-set", []);
      return k.finish();
    },
  },
  {
    rule: "ref-binding",
    name: "reference locals before ownership",
    build: (k) =>
      k.body(
        (f, xs) => {
          const first = f.letRef("mut", f.local(must(xs), proj.index(f.i32(0))));
          f.letRef("ref", f.local(first));
          f.assign(f.local(first), rv.use(f.i32(1)));
        },
        { params: [{ ty: k.t.array(k.t.i32), mutable: true }] },
      ),
  },
  { rule: "ref-binding", name: "a ref local that receives the reference a call returns", build: (k) => returned(k, "ref") },
  { rule: "mut-argument", name: "a read before ownership", build: (k) => passed(k, "built", (_f, place) => op.read(place)) },
  { rule: "mut-argument", name: "a mutable borrow after ownership", build: (k) => passed(k, "owned", (_f, place) => op.borrowMut(place)) },
  { rule: "ret-ref", name: "a reference into a ref parameter", build: (k) => returning(k, "ref", "owned") },
  {
    rule: "ret-ref",
    name: "a reference into a capability the function lists",
    build: (k) => {
      const cap = k.capOf(k.module());
      k.uses(k.fn({ name: "f", retRef: { kind: "cap", cap } }), [cap, "shared"]);
      return k.finish("owned");
    },
  },
  { rule: "take-default", name: "a take of an array of a sum", build: (k) => emptied(k, k.t.array(sumWithField(k))) },
  {
    rule: "take-default",
    name: "a take and a replace of a cell before the reactive lowering",
    build: (k) => {
      const main = k.module();
      const c = k.plain(main, "c", k.t.str);
      const f = k.fn({ name: "f" }, (f) => {
        const old = f.let(k.t.str, rv.take(f.cell(c, f.singleton(main), "tracked")));
        f.eval(rv.replace(f.cell(c, f.singleton(main), "tracked"), f.read(old)));
      });
      k.uses(f, [k.capOf(main), "exclusive"]);
      return k.finish();
    },
  },
  {
    rule: "move-source",
    name: "a move of a part of a value",
    build: (k) => {
      const ty = k.t.tuple([k.t.str, k.t.i32]);
      return k.body((f, x) => f.eval(rv.use(op.move(f.local(must(x), proj.tupleField(0))))), { params: [ty], phase: "owned" });
    },
  },
  {
    rule: "range-variable",
    name: "a loop that reads its variable",
    build: (k) => k.body((f) => f.forRange({ name: "i", from: f.i32(0), to: f.i32(3) }, (i) => f.eval(rv.use(f.read(i))))),
  },
  {
    rule: "place-type",
    name: "a cell, an element at a local index, a member of a union and a field of a sum",
    build: (k) => {
      const main = k.module();
      const c = k.plain(main, "c", k.t.array(k.t.i32));
      const { union } = unionOfTwo(k);
      const f = k.fn({ name: "f", params: [{ name: "i", ty: k.t.usize }, { name: "u", ty: union }, { name: "s", ty: sumWithField(k) }] }, (f, i, u, s) => {
        const at = f.cell(c, f.singleton(main), "raw", proj.index(f.read(must(i))));
        for (const place of [at, f.local(must(u), proj.variant("A"), proj.field("x")), f.local(must(s), proj.variantField("a", "by"))]) f.eval(rv.use(op.read(place)));
      });
      k.uses(f, [k.capOf(main), "shared"]);
      return k.finish();
    },
  },
  {
    rule: "match-exhaustive",
    name: "both cases of an option, without a return after them",
    build: (k) =>
      k.body((f, x) => f.match(f.local(must(x)), (["some", "none"] as const).map((kind) => ({ pattern: { kind }, body: () => f.ret(f.i32(1)) })), { exhaustive: true }), {
        params: [k.t.option(k.t.i32)],
        ret: k.t.i32,
      }),
  },
  {
    rule: "match-bind",
    name: "the struct of a union member and the field of a sum variant",
    build: (k) => {
      const { union } = unionOfTwo(k);
      return k.body(
        (f, u, s) => {
          f.match(f.local(must(u)), [{ pattern: { kind: "variant", name: "A" }, binds: [{ name: "a", binding: "ref" }], body: (a) => f.eval(rv.use(op.copy(f.local(a, proj.field("x"))))) }]);
          const [by] = f.unwrap(f.local(must(s)), { kind: "variant", name: "a" }, [{ name: "by", field: "by" }], "assert-variant");
          f.eval(rv.use(op.copy(f.local(by))));
        },
        { params: [union, sumWithField(k)], phase: "owned" },
      );
    },
  },
  { rule: "unwrap-pattern", name: "an unwrap that binds nothing", build: (k) => unwrapped(k, { kind: "some" }) },
  {
    rule: "phase-downcast",
    name: "a downcast before ownership",
    build: (k) => k.body((f, x) => f.eval(rv.use(f.read(must(x), proj.some))), { params: [k.t.option(k.t.i32)], phase: "repr-selected" }),
  },
  { rule: "phase-unwrap", name: "an unwrap after ownership", build: (k) => unwrapped(k, { kind: "some" }) },
  {
    rule: "phase-bind",
    name: "an arm that binds after ownership",
    build: (k) =>
      k.body((f, x) => f.match(f.local(must(x)), [{ pattern: { kind: "some" }, binds: [{ name: "y" }], body: () => {} }]), { params: [k.t.option(k.t.i32)], phase: "owned" }),
  },
  {
    rule: "sort-type",
    name: "a capacity buffer with a float result",
    build: (k) =>
      k.body(
        (f, xs) =>
          f.sortBy({ target: f.local(must(xs)), result: { ty: k.t.f64 } }, (a, b, order) => {
            const [x, y] = [a, b].map((local) => f.let(k.t.f64, rv.cast(f.read(local), k.t.f64)));
            f.assign(f.local(order), rv.binary("sub", f.read(must(x)), f.read(must(y))));
          }),
        { params: [{ ty: k.t.cap(k.t.array(k.t.i32), 8), mutable: true }] },
      ),
  },
  {
    rule: "sort-target",
    name: "a comparison that reads another array",
    build: (k) =>
      k.body(
        (f, xs, weights) =>
          f.sortBy({ target: f.local(must(xs)), result: { ty: k.t.i32 } }, (a, _b, order) => f.assign(f.local(order), rv.use(f.read(must(weights), proj.index(f.read(a)))))),
        { params: [{ ty: k.t.array(k.t.i32), mutable: true }, k.t.array(k.t.i32)] },
      ),
  },
  {
    rule: "sort-result",
    name: "a comparison with a loop of its own",
    build: (k) =>
      owned(k, (f, xs) =>
        f.sortBy({ target: f.local(xs), result: { ty: k.t.i32 } }, (_a, _b, order) =>
          f.loop((label) => {
            zero(f, order);
            f.break_(label);
          }),
        ),
      ),
  },
  { rule: "trap-message", name: "a throw with a message", build: (k) => k.body((f) => f.trap("throw", f.str("bad"))) },
  {
    rule: "loop-type",
    name: "a loop that changes the elements of a capacity buffer",
    build: (k) =>
      k.body((f, xs) => f.forEach({ item: "x", binding: "mut", source: f.read(must(xs)) }, (x) => f.assign(f.local(x), rv.use(f.i32(1)))), {
        params: [{ ty: k.t.cap(k.t.array(k.t.i32), 4), mutable: true }],
      }),
  },
  {
    rule: "rt-type",
    name: "the operations on nested arrays, text and the host",
    build: (k) => {
      const host = k.b.addCap("host", { kind: "host" });
      const { t } = k;
      const f = k.fn({ name: "f", params: [{ name: "xs", ty: t.array(t.array(t.i32)), mutable: true }] }, (f, xs) => {
        const all = f.let(t.array(t.i32), rv.rt("seq.flat", [f.read(must(xs))], t.array(t.i32)), "all", { mutable: true });
        f.let(t.array(t.i32), rv.rt("seq.splice", [f.read(all), f.i32(0), f.i32(1), f.read(all)], t.array(t.i32)));
        f.let(t.array(t.str), rv.rt("text.chars", [f.str("ab")], t.array(t.str)));
        f.let(t.str, rv.rt("text.fromIntRadix", [f.i32(255), f.i32(16)], t.str));
        f.let(t.f64, rv.rt("num.fromString", [f.str("1")], t.f64));
        for (const operation of ["host.random", "host.now"] as const) f.let(t.f64, rv.rt(operation, [], t.f64));
      });
      k.uses(f, [host, "exclusive"]);
      return k.finish();
    },
  },
  {
    rule: "capability",
    name: "an operation whose unit is that of its first unit static, not that of a cell",
    options: { rtInfo: (name) => ({ ...rtOpInfo(name), caps: [{ cap: "unit", mode: "shared" }] }) },
    build: (k) => {
      const c = k.plain(k.module("other"), "c", k.t.i32);
      const main = k.module();
      const f = k.fn({ name: "f" }, (f) => f.eval(rv.rt("val.default", [], k.t.i32, { statics: [{ kind: "cell", cell: c }, { kind: "unit", unit: main }] })));
      k.uses(f, [k.capOf(main), "shared"]);
      return k.finish();
    },
  },
];

/** A union with the members `A { kind, x }` and `B { kind }`. */
function unionOfTwo(k: Kit) {
  const members = [variant(k.t, "a", field("x", k.t.i32)), variant(k.t, "b")];
  for (const { tag, shape } of members) {
    k.b.addStructOf(shape, `Member_${tag}`);
    literalEnum(k, String(tag));
  }
  return { union: k.b.addUnion({ def: k.t.internUnion("kind", members), name: "U", variantNames: ["A", "B"] }) };
}
