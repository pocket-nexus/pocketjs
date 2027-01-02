// The ownership discipline of the phase "owned": a program that breaks it ends in a
// CompilerBug with the function and the statement, and one that comes close to it runs.
// The programs that break a rule are not shown to the verifier, which rejects some of them.

import { describe, expect, test } from "bun:test";
import { op, proj, rv } from "../../../microts/compiler/mir/builder.ts";
import type { FnBuilder } from "../../../microts/compiler/mir/fn-builder.ts";
import type { MirProgram, Operand } from "../../../microts/compiler/mir/nodes.ts";
import type { MirLocalId, TyId } from "../../../microts/compiler/support/ids.ts";
import { field } from "../types/helpers.ts";
import { Kit } from "../mir/verify-kit.ts";
import { bugOf, Run, runValid } from "./run.ts";

const texts = (k: Kit): TyId => k.t.array(k.t.str);
const ints = (k: Kit): TyId => k.t.array(k.t.i32);
const elem = (f: FnBuilder, index: number) => proj.index(f.i32(index));

interface Case {
  readonly name: string;
  /** A part of the message. */
  readonly says: string;
  readonly build: (k: Kit) => MirProgram;
}

/** A program with the function `f` in the phase "owned". */
function body(k: Kit, fill: (f: FnBuilder, ...params: MirLocalId[]) => void, params: readonly (TyId | { readonly ty: TyId; readonly binding: "ref" | "mut" })[] = []): MirProgram {
  return k.body(fill, { params, phase: "owned" });
}

const push = (k: Kit, f: FnBuilder, xs: MirLocalId, value: Operand): void => f.eval(rv.rt("seq.push", [op.borrowMut(f.local(xs)), value], k.t.unit));
const list = (k: Kit, f: FnBuilder, name = "xs"): MirLocalId => f.let(ints(k), rv.array(k.t.i32, [f.i32(1), f.i32(2)]), name, { mutable: true });
const textList = (k: Kit, f: FnBuilder): MirLocalId => f.let(texts(k), rv.array(k.t.str, [f.str("a"), f.str("b")]), "xs", { mutable: true });
/** Uses a reference to an integer. */
const use = (k: Kit, f: FnBuilder, of: MirLocalId): MirLocalId => f.let(k.t.i32, rv.use(op.copy(f.local(of))));

function pairType(k: Kit): TyId {
  return k.b.addStructOf(k.t.internShape([field("a", k.t.str), field("b", k.t.str)]), "Pair");
}

/** A module with the array cell `names` that holds ["a"], and a function that clears it. */
function module(k: Kit) {
  const main = k.module();
  const cap = k.capOf(main);
  const names = k.plain(main, "names", texts(k));
  const fill = k.fn({ name: "fill" }, (f) => f.assign(f.stored(names, f.singleton(main)), rv.array(k.t.str, [f.str("a")])));
  const clear = k.fn({ name: "clear" }, (f) => f.eval(rv.rt("seq.clear", [op.borrowMut(f.stored(names, f.singleton(main)))], k.t.unit)));
  const count = k.fn({ name: "count", ret: k.t.i32 }, (f) => f.ret(op.copy(f.local(f.let(k.t.i32, rv.rt("seq.length", [op.borrow(f.stored(names, f.singleton(main)))], k.t.i32))))));
  k.uses(fill, [cap, "exclusive"]);
  k.uses(clear, [cap, "exclusive"]);
  k.uses(count, [cap, "shared"]);
  const withCap = (program: MirProgram): MirProgram => {
    for (const fn of program.fns) if (fn.name === "f") k.uses(fn.id, [cap, "exclusive"]);
    return program;
  };
  return { fill, clear, count, withCap, stored: (f: FnBuilder) => f.stored(names, f.singleton(main)) };
}

const VIOLATIONS: readonly Case[] = [
  {
    name: "a read after a move",
    says: "_0:s is borrowed after it was moved out in \"f\" at `let",
    build: (k) => body(k, (f) => {
      const s = f.let(k.t.str, rv.use(f.str("a")), "s");
      f.let(k.t.str, rv.use(op.move(f.local(s))));
      f.let(k.t.i32, rv.rt("text.length", [op.borrow(f.local(s))], k.t.i32));
    }),
  },
  {
    name: "a second move, in the next turn of a loop",
    says: "after it was moved out",
    build: (k) => body(k, (f) => {
      const s = f.let(k.t.str, rv.use(f.str("a")), "s");
      f.forRange({ name: "i", from: f.i32(0), to: f.i32(2) }, () => void f.let(k.t.str, rv.use(op.move(f.local(s)))));
    }),
  },
  {
    name: "a read of the whole after a part was moved",
    says: "_0:p is read after it was moved out",
    build: (k) => {
      const pair = pairType(k);
      return body(k, (f) => {
        const p = f.let(pair, rv.struct(pair, [["a", f.str("x")], ["b", f.str("y")]]), "p");
        f.let(k.t.str, rv.use(op.move(f.local(p, proj.field("a")))));
        f.let(pair, rv.clone(op.borrow(f.local(p)), "live-after-consume"));
      });
    },
  },
  {
    name: "a write to a part after the whole was moved",
    says: "is written after the whole was moved out",
    build: (k) => {
      const pair = pairType(k);
      return body(k, (f) => {
        const p = f.let(pair, rv.struct(pair, [["a", f.str("x")], ["b", f.str("y")]]), "p", { mutable: true });
        f.let(pair, rv.use(op.move(f.local(p))));
        f.assign(f.local(p, proj.field("a")), rv.use(f.str("z")));
      });
    },
  },
  {
    name: "a move out of a reference",
    says: "a move starts from a place that is not rooted at a value local",
    build: (k) => body(k, (f) => {
      const xs = textList(k, f);
      const r = f.letRef("mut", f.local(xs), "r");
      f.let(texts(k), rv.use(op.move(f.local(r))));
    }),
  },
  {
    name: "a move out of a cell",
    says: "a move starts from a place that is not rooted at a value local",
    build: (k) => {
      const { stored, fill, withCap } = module(k);
      return withCap(body(k, (f) => {
        f.eval(rv.call(fill));
        f.let(texts(k), rv.use(op.move(stored(f))));
      }));
    },
  },
  {
    name: "a payload taken out of a matched reference",
    says: "takes a part of",
    build: (k) => body(k, (f) => {
      const x = f.let(k.t.option(k.t.str), rv.some(k.t.option(k.t.str), f.str("a")), "x");
      const r = f.letRef("ref", f.local(x), "r");
      f.match(f.local(r), [{ pattern: { kind: "some" }, binds: [{ name: "value" }], body: () => {} }, { pattern: { kind: "none" }, body: () => {} }], { exhaustive: true });
    }),
  },
  {
    name: "a write to a place while a reference to it is live",
    says: "is used through a reference to _0:xs[0] that ended with the write of _0:xs",
    build: (k) => body(k, (f) => {
      const xs = list(k, f);
      const first = f.letRef("ref", f.local(xs, elem(f, 0)), "first");
      f.assign(f.local(xs), rv.array(k.t.i32, []));
      use(k, f, first);
    }),
  },
  {
    name: "a write to an element that a dynamic index does not tell from a referenced one",
    says: "that ended with the write",
    build: (k) => body(k, (f) => {
      const xs = list(k, f);
      const i = f.let(k.t.i32, rv.use(f.i32(0)), "i");
      const first = f.letRef("ref", f.local(xs, proj.index(op.copy(f.local(i)))), "first");
      f.assign(f.local(xs, elem(f, 1)), rv.use(f.i32(5)));
      use(k, f, first);
    }),
  },
  {
    name: "an exclusive reference while a shared one is live",
    says: "that ended with the mutable borrow",
    build: (k) => body(k, (f) => {
      const xs = list(k, f);
      const first = f.letRef("ref", f.local(xs, elem(f, 0)), "first");
      push(k, f, xs, f.i32(3));
      use(k, f, first);
    }),
  },
  {
    name: "a read while an exclusive reference is live",
    says: "is used through a mutable reference",
    build: (k) => body(k, (f) => {
      const xs = list(k, f);
      const first = f.letRef("mut", f.local(xs, elem(f, 0)), "first");
      f.let(k.t.i32, rv.rt("seq.length", [op.borrow(f.local(xs))], k.t.i32));
      f.assign(f.local(first), rv.use(f.i32(3)));
    }),
  },
  {
    name: "a move while a reference is live",
    says: "that ended with the move",
    build: (k) => body(k, (f) => {
      const xs = list(k, f);
      const first = f.letRef("ref", f.local(xs, elem(f, 0)), "first");
      f.let(ints(k), rv.use(op.move(f.local(xs))));
      use(k, f, first);
    }),
  },
  {
    name: "a reference derived from one that has ended",
    says: "that ended with the write",
    build: (k) => body(k, (f) => {
      const xs = f.let(k.t.array(ints(k)), rv.array(ints(k), [op.move(f.local(list(k, f, "inner")))]), "xs", { mutable: true });
      const row = f.letRef("ref", f.local(xs, elem(f, 0)), "row");
      const first = f.letRef("ref", f.local(row, elem(f, 0)), "first");
      f.assign(f.local(xs), rv.array(ints(k), []));
      use(k, f, first);
    }),
  },
  {
    name: "overlapping arguments of one call, one of them exclusive",
    says: "that ended with the",
    build: (k) => {
      const g = k.fn({ name: "g", params: [{ name: "xs", ty: ints(k), binding: "mut" }, { name: "x", ty: k.t.i32, binding: "ref" }] });
      return body(k, (f) => {
        const xs = list(k, f);
        f.eval(rv.call(g, [op.borrowMut(f.local(xs)), op.borrow(f.local(xs, elem(f, 0)))]));
      });
    },
  },
  {
    name: "overlapping operands of one operation",
    says: "that ended with the",
    build: (k) => body(k, (f) => {
      const xs = list(k, f);
      f.eval(rv.rt("seq.copyRange", [op.borrowMut(f.local(xs)), f.i32(0), op.borrow(f.local(xs)), f.i32(1), f.i32(1), op.none(k.t.option(k.t.i32))], k.t.unit));
    }),
  },
  {
    name: "a call that receives the whole capability while a reference into it is live",
    says: "that ended with the exclusive use of the capability",
    build: (k) => {
      const { stored, fill, clear, withCap } = module(k);
      return withCap(body(k, (f) => {
        f.eval(rv.call(fill));
        const names = f.letRef("ref", stored(f), "names");
        f.eval(rv.call(clear));
        f.let(k.t.i32, rv.rt("seq.length", [op.borrow(f.local(names))], k.t.i32));
      }));
    },
  },
  {
    name: "a reference that a call returned, used after a write to the argument",
    says: "that ended with the",
    build: (k) => {
      const first = k.fn({ name: "first", params: [{ name: "xs", ty: ints(k), binding: "ref" }], ret: k.t.i32, retRef: { kind: "param", index: 0 } }, (f, xs) => f.ret(op.borrow(f.local(xs, elem(f, 0)))));
      return body(k, (f) => {
        const xs = list(k, f);
        const r = f.let(k.t.i32, rv.call(first, [op.borrow(f.local(xs))]), "r", { binding: "ref" });
        push(k, f, xs, f.i32(3));
        use(k, f, r);
      });
    },
  },
  {
    name: "a write to the array a loop goes through",
    says: "xs",
    build: (k) => body(k, (f) => {
      const xs = list(k, f);
      f.forEach({ item: "x", binding: "ref", source: op.borrow(f.local(xs)) }, () => f.assign(f.local(xs, elem(f, 0)), rv.use(f.i32(9))));
    }),
  },
  {
    name: "owned elements from a borrowed array",
    says: "the output would need a clone",
    build: (k) => body(k, (f) => {
      const xs = textList(k, f);
      f.forEach({ item: "x", source: op.borrow(f.local(xs)) }, () => {});
    }),
  },
  {
    name: "a clone of a value that is bitwise copyable",
    says: "a bitwise copyable value is cloned",
    build: (k) => body(k, (f) => {
      const x = f.let(k.t.i32, rv.use(f.i32(1)), "x");
      f.let(k.t.i32, rv.clone(op.borrow(f.local(x)), "live-after-consume"));
    }),
  },
  {
    name: "a copy of a value that is not",
    says: "a value that is not bitwise copyable is copied",
    build: (k) => body(k, (f) => {
      const s = f.let(k.t.str, rv.use(f.str("a")), "s");
      f.let(k.t.str, rv.use(op.copy(f.local(s))));
    }),
  },
  {
    name: "a reference where a value is stored",
    says: "the output would need a clone",
    build: (k) => body(k, (f) => {
      const s = f.let(k.t.str, rv.use(f.str("a")), "s");
      f.let(k.t.str, rv.use(op.borrow(f.local(s))));
    }),
  },
];

describe("a program that breaks the discipline", () => {
  for (const { name, says, build } of VIOLATIONS) {
    test(name, () => {
      const k = new Kit();
      const message = bugOf(() => new Run(build(k), k.t).call("f"));
      expect(message).toContain(says);
      expect(message).toContain('\n  in "f" at `');
    });
  }

  test("an operand without a mode", () => {
    const k = new Kit();
    const program = body(k, (f) => void f.let(k.t.i32, rv.use(f.read(f.let(k.t.i32, rv.use(f.i32(1)), "x")))));
    expect(bugOf(() => new Run(program, k.t).call("f"))).toContain('an operand "read" in the phase owned');
  });
});

describe("a program that comes close", () => {
  const runs = (name: string, build: (k: Kit) => MirProgram): void => {
    test(name, () => {
      const k = new Kit();
      runValid(build(k), k.t).call("f");
    });
  };

  runs("a reference that is not used after the write", (k) => body(k, (f) => {
    const xs = list(k, f);
    const first = f.letRef("ref", f.local(xs, elem(f, 0)), "first");
    use(k, f, first);
    push(k, f, xs, f.i32(3));
  }));

  runs("a value that is stored again after the move", (k) => body(k, (f) => {
    const s = f.let(k.t.str, rv.use(f.str("a")), "s", { mutable: true });
    f.let(k.t.str, rv.use(op.move(f.local(s))));
    f.assign(f.local(s), rv.use(f.str("b")));
    f.let(k.t.i32, rv.rt("text.length", [op.borrow(f.local(s))], k.t.i32));
  }));

  runs("the sibling of a moved field", (k) => {
    const pair = pairType(k);
    return body(k, (f) => {
      const p = f.let(pair, rv.struct(pair, [["a", f.str("x")], ["b", f.str("y")]]), "p");
      f.let(k.t.str, rv.use(op.move(f.local(p, proj.field("a")))));
      f.let(k.t.str, rv.use(op.move(f.local(p, proj.field("b")))));
    });
  });

  runs("references to two fields, one of them exclusive, as arguments of one call", (k) => {
    const pair = pairType(k);
    const g = k.fn({ name: "g", params: [{ name: "a", ty: k.t.str, binding: "mut" }, { name: "b", ty: k.t.str, binding: "ref" }] }, (f, a, b) => f.eval(rv.rt("text.append", [op.borrowMut(f.local(a)), op.borrow(f.local(b))], k.t.unit)));
    return body(k, (f) => {
      const p = f.let(pair, rv.struct(pair, [["a", f.str("x")], ["b", f.str("y")]]), "p", { mutable: true });
      f.eval(rv.call(g, [op.borrowMut(f.local(p, proj.field("a"))), op.borrow(f.local(p, proj.field("b")))]));
    });
  });

  runs("a write through an exclusive reference and a reference derived from it", (k) => body(k, (f) => {
    const xs = f.let(k.t.array(ints(k)), rv.array(ints(k), [op.move(f.local(list(k, f, "inner")))]), "xs", { mutable: true });
    const row = f.letRef("mut", f.local(xs, elem(f, 0)), "row");
    const first = f.letRef("mut", f.local(row, elem(f, 0)), "first");
    f.assign(f.local(first), rv.use(f.i32(5)));
    push(k, f, row, f.i32(6));
    f.let(k.t.i32, rv.rt("seq.length", [op.borrow(f.local(xs))], k.t.i32));
  }));

  runs("a call that reads the capability while a shared reference into it is live", (k) => {
    const { stored, fill, count, withCap } = module(k);
    return withCap(body(k, (f) => {
      f.eval(rv.call(fill));
      const names = f.letRef("ref", stored(f), "names");
      f.let(k.t.i32, rv.call(count));
      f.let(k.t.i32, rv.rt("seq.length", [op.borrow(f.local(names))], k.t.i32));
    }));
  });
});
