import { beforeEach, describe, expect, test } from "bun:test";
import { type FnBuilder, MirBuilder, op, proj, rv } from "../../../microts/compiler/mir/builder.ts";
import type { Binding, MirBlock, MirFn, MirStmt, Operand, Place, Rvalue } from "../../../microts/compiler/mir/nodes.ts";
import { printFn, printOperand, printPlace, printRvalue, printStmt } from "../../../microts/compiler/mir/print.ts";
import {
  calledFns,
  forEachDeclaredLocal,
  forEachNestedBlock,
  forEachOperand,
  forEachOperandInPlace,
  forEachPlace,
  forEachStmt,
  forEachStmtShallow,
  mapOperands,
  mapPlaces,
  mapRvalueOperands,
  mapRvaluePlaces,
  mapRvalues,
  type PlaceAccess,
  rewriteBlock,
  usedRtOps,
} from "../../../microts/compiler/mir/visit.ts";
import { type CellId, type FnId, idOf, type MirLocalId, type NoteId, type StaticId } from "../../../microts/compiler/support/ids.ts";
import { TypeInterner } from "../../../microts/compiler/types/interner.ts";
import { asyncSample, closureSetSample, pushSample, SAMPLES } from "./samples.ts";

let t: TypeInterner;
let b: MirBuilder;
let fn: MirFn;
let xs: MirLocalId;
let i: MirLocalId;
let me: MirLocalId;
let count: CellId;
let order: StaticId;

/** The statements `fill` builds in a function with the locals `xs: [i32]`, `i: usize` and `me: unitref`. */
function stmts(fill: (f: FnBuilder) => void): MirStmt[] {
  const f = b.fnBuilder(fn.id);
  return f.collect(() => fill(f)).stmts;
}

function one(fill: (f: FnBuilder) => void): MirStmt {
  const [stmt] = stmts(fill);
  if (stmt === undefined) throw new Error("no statement");
  return stmt;
}

const text = (stmt: MirStmt) => printStmt(stmt, fn, b, t);
const place = (p: Place) => printPlace(p, b, t);
const operand = (o: Operand) => printOperand(o, b, t);

beforeEach(() => {
  t = new TypeInterner();
  b = new MirBuilder(t, "solid");
  const unit = b.declareUnit({ name: "u", kind: "row", lexical: null, storage: { kind: "arena" } });
  count = b.addCell({ name: "count", unit, ty: t.array(t.i32), kind: { kind: "plain" } });
  order = b.addStatic({ name: "order", ty: t.array(t.usize), value: { kind: "bytes", path: "o" } });
  const params = [{ name: "xs", ty: t.array(t.i32) }, { name: "i", ty: t.usize }, { name: "me", ty: t.unitref(unit) }];
  fn = b.fns.get(b.declareFn({ name: "f", role: "function", params, ret: t.unit }));
  [xs, i, me] = fn.params as [MirLocalId, MirLocalId, MirLocalId];
});

/** `cell(count @ me)[i]`: a place with an operand in its base and one in a projection. */
const nested = (f: FnBuilder) => f.cell(count, f.read(me), "tracked", proj.index(f.read(i)));

/** A place with the operand in an index. */
const at = (index: Operand): Place => ({ base: { kind: "local", local: xs }, proj: [proj.index(index)], ty: t.i32 });

type RvalueCase = readonly [name: string, operands: number, value: (next: () => Operand) => Rvalue];

/** Every kind of rvalue, wait and operand-holding part of a place, with the number of its operands. */
function rvalueCases(): readonly RvalueCase[] {
  const inPlace = (place: (next: () => Operand) => Place, count: number, name: string): RvalueCase[] => [
    [`a read of ${name}`, count, (next) => rv.use(op.read(place(next)))],
    [`a reference to ${name}`, count, (next) => rv.ref(place(next), true)],
  ];
  return [
    ["unary", 1, (next) => rv.unary("neg", next())],
    ["binary", 2, (next) => rv.binary("add", next(), next())],
    ["cast", 1, (next) => rv.cast(next(), t.i32)],
    ["a take", 1, (next) => rv.take(at(next()))],
    ["replace: the place before the value", 2, (next) => {
      const target = at(next());
      return rv.replace(target, next());
    }],
    ["aggregate", 3, (next) => rv.tuple(t.tuple([]), [next(), next(), next()])],
    ["array", 2, (next) => rv.array(t.i32, [next(), next()])],
    ["call", 2, (next) => rv.call(fn.id, [next(), next()])],
    ["rt", 2, (next) => rv.rt("num.min", [next(), next()], t.i32)],
    ["clone", 1, (next) => rv.clone(next(), "loop-carried")],
    ["await", 10, (next) =>
      rv.await({
        kind: "all",
        members: [
          { kind: "frames", count: next() },
          { kind: "after", ms: next() },
          { kind: "until", fn: fn.id, args: [next(), next()] },
          { kind: "any", members: [{ kind: "task", task: next() }, { kind: "flush" }, { kind: "join", task: next() }] },
          { kind: "task", task: op.read(at(next())) },
          { kind: "frames", count: next() },
          { kind: "animation", animation: next() },
          { kind: "request", request: next() },
        ],
      })],
    ...inPlace((next) => ({ base: { kind: "cell", cell: count, instance: next(), access: "raw" }, proj: [proj.index(next()), proj.index(next())], ty: t.i32 }), 3, "a cell"),
    ...inPlace((next) => ({ base: { kind: "cap", cap: b.units.get(b.cells.get(count).unit).cap }, proj: [proj.unit(next()), proj.cell(count), proj.index(next())], ty: t.i32 }), 2, "a stored cell"),
  ];
}

describe("reading", () => {
  test("nested operands come before the operand that holds them", () => {
    const seen: string[] = [];
    forEachOperand(one((f) => f.eval(rv.use(op.read(nested(f))))), (o) => seen.push(operand(o)));
    expect(seen).toEqual(["read _2", "read _1", "read cell(count @ read _2)[read _1]"]);
  });

  test("every place comes with its access", () => {
    const accesses = (fill: (f: FnBuilder) => void) => {
      const seen: string[] = [];
      for (const stmt of stmts(fill)) forEachPlace(stmt, fn, (p, access) => seen.push(`${access} ${place(p)}`));
      return seen;
    };
    expect(accesses((f) => f.assign(nested(f), rv.use(f.i32(0))))).toEqual(["read _2", "read _1", "write cell(count @ read _2)[read _1]"]);
    // The operands of the place are evaluated before the value, and the store comes last.
    expect(accesses((f) => f.assign(f.cell(count, f.read(me), "raw"), rv.use(op.move(f.local(xs)))))).toEqual([
      "read _2",
      "move _0",
      "write cell(count @ read _2, raw)",
    ]);
    expect(accesses((f) => f.eval(rv.ref(f.stored(count, op.copy(f.local(me))))))).toEqual(["read _2", "borrow cap(%u).unit(copy _2).cell(count)"]);
    expect(accesses((f) => f.eval(rv.ref(f.local(xs), true)))).toEqual(["borrowMut _0"]);
    expect(
      accesses((f) => f.eval(rv.rt("seq.concat", [op.borrow(f.local(xs)), op.borrowMut(f.local(xs)), op.copy(f.local(xs))], t.unit))),
    ).toEqual(["borrow _0", "borrowMut _0", "read _0"]);
    expect(accesses((f) => f.match(f.local(xs), []))).toEqual(["read _0"]);
    expect(accesses((f) => f.forEach({ item: "x", source: f.read(xs) }, () => f.eval(rv.use(f.read(i)))))).toEqual(["read _0"]);
    expect(accesses((f) => f.forEach({ item: "x", source: op.borrowMut(f.local(xs)) }, () => {}))).toEqual(["borrowMut _0"]);
    expect(accesses((f) => f.forRange({ name: "n", from: op.int(0, t.usize), to: f.read(i) }, () => {}))).toEqual(["read _1"]);
    expect(accesses((f) => f.ret(f.read(i)))).toEqual(["read _1"]);
    expect(accesses((f) => f.eval(rv.take(nested(f))))).toEqual(["read _2", "read _1", "readWrite cell(count @ read _2)[read _1]"]);
    expect(accesses((f) => f.eval(rv.replace(f.local(xs, proj.index(f.read(i))), op.copy(f.local(xs, proj.index(f.i32(0)))))))).toEqual([
      "read _1",
      "read _0[0i32]",
      "readWrite _0[read _1]",
    ]);
    expect(accesses((f) => f.sortBy({ target: f.local(xs), result: { ty: t.i32 } }, () => f.ret(f.read(i))))).toEqual(["borrowMut _0"]);
    expect(accesses((f) => f.trap("throw", f.read(i)))).toEqual(["read _1"]);
  });

  test("the bindings of bound locals give the access to the matched place", () => {
    const f = b.fnBuilder(fn.id);
    const fields = ["a", "b"].map((name) => ({ name, ty: t.str, boxed: false }));
    const value = f.newLocal("value", t.sum(b.addSum("S", "task-state", [{ name: "A", fields }])));
    const access = (...bindings: readonly Binding[]) => {
      const binds = bindings.map((binding, n) => ({ name: "x", field: n === 0 ? "a" : "b", binding }));
      const pattern = { kind: "variant", name: "A" } as const;
      const found = [
        (g: FnBuilder) => g.match(g.local(value), [{ pattern, binds, body: () => {} }]),
        (g: FnBuilder) => void g.unwrap(g.local(value), pattern, binds, "unreachable"),
      ].map((fill) => {
        const stmt = one(fill);
        const seen: PlaceAccess[] = [];
        forEachPlace(stmt, fn, (_, how) => seen.push(how));
        mapPlaces(stmt, fn, (p, how) => {
          seen.push(how);
          return p;
        });
        expect(new Set(seen).size).toBe(1);
        return seen[0];
      });
      expect(found[0]).toBe(found[1]);
      return found[0];
    };
    expect(access()).toBe("read");
    expect(access("ref")).toBe("borrow");
    expect(access("value")).toBe("bind");
    expect(access("mut")).toBe("borrowMut");
    expect(access("ref", "value")).toBe("bind");
    expect(access("value", "mut")).toBe("borrowMut");
  });

  test("the binds of every arm count", () => {
    const f = b.fnBuilder(fn.id);
    const value = f.newLocal("value", t.option(t.str));
    const stmt = one((g) =>
      g.match(g.local(value), [
        { pattern: { kind: "none" }, body: () => {} },
        { pattern: { kind: "some" }, binds: [{ name: "x", binding: "mut" }], body: () => {} },
      ]),
    );
    const seen: PlaceAccess[] = [];
    forEachPlace(stmt, fn, (_, how) => seen.push(how));
    expect(seen).toEqual(["borrowMut"]);
  });

  test("every operand of every statement and rvalue is reached once, in order", () => {
    const f = b.fnBuilder(fn.id);
    const label = f.newLabel();
    const body: MirBlock = { stmts: [] };
    const { span } = f;
    // Operand number n of a case is the constant n, so a skipped or repeated one shows in the list.
    const cases: readonly (readonly [string, number, (next: () => Operand) => MirStmt])[] = [
      ...rvalueCases().map(([name, count, value]) => [name, count, (next: () => Operand): MirStmt => ({ kind: "eval", value: value(next), span })] as const),
      ["let", 1, (next) => ({ kind: "let", local: xs, value: rv.use(next()), span })],
      ["assign: the place before the value", 2, (next) => {
        const target = at(next());
        return { kind: "assign", place: target, value: rv.use(next()), span };
      }],
      ["if", 1, (next) => ({ kind: "if", cond: next(), then: body, else: null, span })],
      ["match", 1, (next) => ({ kind: "match", scrutinee: at(next()), arms: [], exhaustive: false, span })],
      ["unwrap", 1, (next) => ({ kind: "unwrap", place: at(next()), pattern: { kind: "some" }, binds: [], trap: "unreachable", span })],
      ["forRange", 2, (next) => ({ kind: "forRange", label, local: i, from: next(), to: next(), reverse: false, body, span })],
      ["forEach", 1, (next) => ({ kind: "forEach", label, item: i, index: null, source: next(), body, span })],
      ["sortBy", 1, (next) => ({ kind: "sortBy", target: at(next()), a: i, b: i, result: i, body, span })],
      ["trap", 1, (next) => ({ kind: "trap", reason: "throw", message: next(), span })],
      ["return", 1, (next) => ({ kind: "return", value: next(), span })],
      ["note", 1, (next) => ({ kind: "note", id: idOf<NoteId>(0), shared: false, place: at(next()), span })],
    ];
    const constants = (stmt: MirStmt) => {
      const seen: number[] = [];
      forEachOperand(stmt, (o) => {
        if (o.kind === "const" && o.value.kind === "int") seen.push(Number(o.value.value));
      });
      return seen;
    };
    for (const [name, count, make] of cases) {
      let issued = 0;
      const stmt = make(() => op.int(issued++, t.usize));
      const expected = Array.from({ length: count }, (_, n) => n);
      expect([name, constants(stmt)]).toEqual([name, expected]);
      mapOperands(stmt, (o) => (o.kind === "const" && o.value.kind === "int" ? op.int(o.value.value + 100n, o.ty) : o));
      expect([name, constants(stmt)]).toEqual([name, expected.map((n) => n + 100)]);
    }
  });

  test("waits are reached through their members", () => {
    const seen: string[] = [];
    const wait = (f: FnBuilder) =>
      rv.await({ kind: "all", members: [{ kind: "frames", count: f.read(i) }, { kind: "any", members: [{ kind: "until", fn: fn.id, args: [f.read(xs)] }] }] });
    forEachOperand(one((f) => f.eval(wait(f))), (o) => seen.push(operand(o)));
    expect(seen).toEqual(["read _1", "read _0"]);
  });

  test("the operands inside a place exclude the operand that reads it", () => {
    const seen: string[] = [];
    forEachOperandInPlace(nested(b.fnBuilder(fn.id)), (o) => seen.push(operand(o)));
    expect(seen).toEqual(["read _2", "read _1"]);
  });

  test("statements are visited before the blocks inside them", () => {
    const block: MirBlock = {
      stmts: stmts((f) => {
        f.if_(f.bool(true), () => f.trap("unreachable"), () => f.scope(() => f.ret()));
        f.match(f.local(xs), [{ pattern: { kind: "default" }, body: () => f.loop((l) => f.break_(l)) }]);
        f.sortBy({ target: f.local(xs), result: { ty: t.i32 } }, () => f.eval(rv.use(f.read(i))));
      }),
    };
    const kinds: string[] = [];
    forEachStmt(block, (s) => kinds.push(s.kind));
    expect(kinds).toEqual(["if", "trap", "block", "return", "match", "loop", "break", "sortBy", "eval"]);
    const shallow: string[] = [];
    forEachStmtShallow(block, (s) => shallow.push(s.kind));
    expect(shallow).toEqual(["if", "match", "sortBy"]);
    let blocks = 0;
    forEachNestedBlock(block.stmts[0] as MirStmt, () => blocks++);
    expect(blocks).toBe(2);
  });

  test("declared locals are those of let, the loops, sortBy and every bind", () => {
    const declared: MirLocalId[] = [];
    const maybe = b.fnBuilder(fn.id).newLocal("maybe", t.option(t.str));
    const before = fn.locals.length;
    for (const stmt of stmts((f) => {
      f.let(t.i32, null);
      f.forRange({ name: "n", from: f.i32(0), to: f.i32(1) }, () => {});
      f.forEach({ item: "x", source: f.read(xs), index: { name: "k", ty: t.usize } }, () => {});
      f.sortBy({ target: f.local(xs), result: { ty: t.i32 } }, () => {});
      f.match(f.local(maybe), [
        { pattern: { kind: "some" }, binds: [{ name: "x" }], body: () => {} },
        { pattern: { kind: "default" }, body: () => {} },
      ]);
      f.unwrap(f.local(maybe), { kind: "some" }, [{ name: "y" }], "unreachable");
      f.ret();
    })) {
      forEachDeclaredLocal(stmt, (local) => declared.push(local));
    }
    expect(declared).toEqual([...fn.locals.ids()].slice(before));
    expect(declared).toHaveLength(9);
  });

  test("calledFns finds calls, predicates and function arguments", () => {
    const names = ({ program }: ReturnType<typeof asyncSample>, name: string) => {
      const from = [...program.fns].find((f) => f.name === name);
      return from === undefined ? [] : [...calledFns(from)].map((id) => program.fns.get(id).name);
    };
    expect(names(asyncSample(), "watch")).toEqual(["isOn", "blink"]);
    expect(names(closureSetSample(), "call.Step")).toEqual(["add", "twice"]);
    const target: FnId = b.declareFn({ name: "g", role: "function", ret: t.unit });
    b.defineFn(fn.id, (f) => f.eval(rv.rt("val.default", [], t.unit, { statics: [{ kind: "fn", fn: target }] })));
    expect([...calledFns(fn)]).toEqual([target]);
  });

  test("usedRtOps finds operations in nested blocks; a null body uses none", () => {
    const { program } = pushSample();
    const [evens] = program.fns;
    expect(evens && [...usedRtOps(evens)]).toEqual(["num.imod", "seq.push"]);
    expect(usedRtOps(fn).size).toBe(0);
    expect(calledFns(fn).size).toBe(0);
  });
});

describe("rewriting", () => {
  /** Reads become copies. */
  const copied = (o: Operand): Operand => (o.kind === "read" ? op.copy(o.place) : o);

  test("mapOperands reaches nested operands and keeps the shape of the statement", () => {
    const cases: readonly (readonly [(f: FnBuilder) => void, string])[] = [
      [(f) => f.eval(rv.use(op.read(nested(f)))), "eval copy cell(count @ copy _2)[copy _1]"],
      [(f) => f.assign(nested(f), rv.unary("neg", f.read(i))), "cell(count @ copy _2)[copy _1] = neg copy _1"],
      [(f) => f.eval(rv.ref(f.cell(count, f.read(me), "tracked"))), "eval ref cell(count @ copy _2)"],
      [(f) => f.ret(f.read(i)), "return copy _1"],
      [(f) => f.eval(rv.await({ kind: "any", members: [{ kind: "after", ms: f.read(i) }] })), "eval await any(after(copy _1))"],
      [(f) => f.match(nested(f), []), "match cell(count @ copy _2)[copy _1] {\n}"],
      [(f) => f.eval(rv.take(nested(f))), "eval take cell(count @ copy _2)[copy _1]"],
      [(f) => f.eval(rv.replace(nested(f), f.read(i))), "eval replace cell(count @ copy _2)[copy _1] with copy _1"],
      [(f) => f.trap("throw", f.read(i)), "trap throw copy _1"],
      [(f) => f.forEach({ item: "", source: op.read(f.cell(count, f.read(me), "raw")) }, () => {}), "for 'l0 _3: i32 in each copy cell(count @ copy _2, raw) {\n}"],
      [(f) => f.eval(rv.fixed(t.fixed(t.usize, 2), [f.read(i), f.read(i)])), "eval make fixed [usize; 2] { copy _1, copy _1 }"],
    ];
    for (const [fill, expected] of cases) {
      const stmt = one(fill);
      mapOperands(stmt, copied);
      expect(text(stmt)).toBe(expected);
    }
  });

  test("the blocks of a statement are left alone", () => {
    const stmt = one((f) => f.if_(f.read(i), () => f.ret(f.read(i))));
    mapOperands(stmt, copied);
    expect(text(stmt)).toBe("if copy _1 {\n  return read _1\n}");
  });

  test("a place shared by two statements changes in the mapped one only", () => {
    const [first, second] = stmts((f) => {
      const shared = nested(f);
      f.eval(rv.use(op.read(shared)));
      f.eval(rv.use(op.read(shared)));
    }) as [MirStmt, MirStmt];
    mapOperands(first, copied);
    mapPlaces(first, fn, (p) => ({ ...p, base: { kind: "local", local: i } }));
    expect(text(second)).toBe("eval read cell(count @ read _2)[read _1]");
  });

  test.each<[string, (f: FnBuilder) => void]>([
    ["assign", (f) => f.assign(nested(f), rv.call(fn.id, [op.move(f.local(xs)), f.read(i)]))],
    ["replace", (f) => f.assign(nested(f), rv.replace(f.local(xs, proj.index(f.read(i))), f.read(i)))],
    ["take", (f) => f.eval(rv.take(nested(f)))],
    ["forEach", (f) => f.forEach({ item: "x", source: op.read(f.cell(count, f.read(me), "raw")) }, () => {})],
    ["sortBy", (f) => f.sortBy({ target: f.cell(count, f.read(me), "raw"), result: { ty: t.i32 } }, () => {})],
  ])("mapPlaces visits like forEachPlace: %s", (_name, fill) => {
    const stmt = one(fill);
    const before = text(stmt);
    const read: string[] = [];
    forEachPlace(stmt, fn, (p, access) => read.push(`${access} ${place(p)}`));
    const mapped: string[] = [];
    mapPlaces(stmt, fn, (p, access) => {
      mapped.push(`${access} ${place(p)}`);
      return p;
    });
    expect(mapped).toEqual(read);
    expect(mapped.length).toBeGreaterThan(1);
    expect(text(stmt)).toBe(before);
  });

  test("an operand inside a place has to stay an atom", () => {
    const stmt = one((f) => f.eval(rv.use(f.read(xs, proj.index(f.read(i))))));
    const toElement = (f: FnBuilder) => f.static(order, proj.index(f.read(i)));
    const message = "not a constant or an unprojected local";
    expect(() => mapOperands(stmt, (o) => (operand(o) === "read _1" ? op.read(toElement(b.fnBuilder(fn.id))) : o))).toThrow(message);
    expect(() => mapPlaces(stmt, fn, (p) => (place(p) === "_1" ? toElement(b.fnBuilder(fn.id)) : p))).toThrow(message);
    mapOperands(stmt, (o) => (operand(o) === "read _1" ? op.int(3, t.usize) : o));
    expect(text(stmt)).toBe("eval read _0[3usize]");
  });

  test("identity mappings keep every sample", () => {
    for (const { build } of SAMPLES) {
      const { program } = build();
      for (const sampled of program.fns) {
        const { body } = sampled;
        if (body === null) continue;
        forEachStmt(body, (stmt) => {
          mapOperands(stmt, (o) => o);
          mapPlaces(stmt, sampled, (p) => p);
          mapRvalues(stmt, (v) => v);
        });
        rewriteBlock(body, (stmt) => stmt);
      }
      expect(program).toEqual(build().program);
    }
  });

  test("rvalues are mapped alone and in statements", () => {
    const f = b.fnBuilder(fn.id);
    const value = rv.binary("add", f.read(i), op.read(nested(f)));
    expect(printRvalue(mapRvalueOperands(value, copied), b, t)).toBe("add copy _1, copy cell(count @ copy _2)[copy _1]");
    expect(printRvalue(mapRvaluePlaces(value, (p) => (p.base.kind === "cell" ? f.local(xs, ...p.proj) : p)), b, t)).toBe("add read _1, read _0[read _1]");
    expect(printRvalue(value, b, t)).toBe("add read _1, read cell(count @ read _2)[read _1]");
    const stmt = one((g) => g.eval(value));
    mapRvalues(stmt, () => rv.use(f.i32(1)));
    expect(text(stmt)).toBe("eval 1i32");
  });

  test("rewriteBlock replaces, expands and deletes, inner blocks first", () => {
    b.defineFn(fn.id, (f) => {
      f.trap("unreachable");
      f.if_(f.bool(true), () => {
        f.trap("unreachable");
        f.ret();
      });
      f.scope(() => f.trap("unreachable"));
    });
    const body = fn.body as MirBlock;
    rewriteBlock(body, (stmt) => {
      if (stmt.kind === "trap") return null;
      if (stmt.kind === "return") return [stmt, { ...stmt, value: op.int(1, t.i32) }];
      // The block is empty by now: its trap was deleted before the block was visited.
      if (stmt.kind === "block") return stmt.body.stmts.length === 0 ? null : stmt;
      return stmt;
    });
    expect(printFn(fn, b, t)).toBe(
      [
        "fn @f(_0:xs: [i32], _1:i: usize, _2:me: unitref<u>) -> unit role=function {",
        "  if true {",
        "    return",
        "    return 1i32",
        "  }",
        "}",
      ].join("\n"),
    );
  });
});
