import { beforeEach, describe, expect, test } from "bun:test";
import { type FnBuilder, rv } from "../../../microts/compiler/mir/builder.ts";
import type { MatchPattern } from "../../../microts/compiler/mir/nodes.ts";
import { definiteInit, type VariantTables } from "../../../microts/compiler/mir/verify.ts";
import type { MirLocalId } from "../../../microts/compiler/support/ids.ts";
import { fnNamed, Kit } from "./verify-kit.ts";

let k: Kit;

beforeEach(() => {
  k = new Kit();
});

type Fill = (f: FnBuilder, x: MirLocalId, flag: MirLocalId) => void;

/** The analysis of a body with the parameter `flag` (_0) and the local `x` (_1) declared without a value. */
function analyse(fill: Fill, tables = false) {
  const program = k.body(
    (f) => {
      const x = f.let(k.t.i32, null, "x");
      fill(f, x, f.param(0));
    },
    { params: [k.t.bool] },
  );
  const types: VariantTables = { types: k.t, nominal: program.types };
  const facts = tables ? definiteInit(fnNamed(program, "f"), types) : definiteInit(fnNamed(program, "f"));
  return { uninitialised: facts.uninitialised.map((use) => use.local), overwrites: facts.overwrites.map((use) => use.local), end: facts.endReachable, facts };
}

const set = (f: FnBuilder, x: MirLocalId) => f.assign(f.local(x), rv.use(f.i32(1)));
const use = (f: FnBuilder, x: MirLocalId) => f.eval(rv.use(f.read(x)));

const CLEAN: readonly (readonly [string, Fill])[] = [
  ["both branches assign", (f, x, flag) => {
    f.if_(f.read(flag), () => set(f, x), () => set(f, x));
    use(f, x);
  }],
  ["the other branch returns", (f, x, flag) => {
    f.if_(f.read(flag), () => set(f, x), () => f.ret());
    use(f, x);
  }],
  ["the other branch traps", (f, x, flag) => {
    f.if_(f.read(flag), () => set(f, x), () => f.trap("unreachable"));
    use(f, x);
  }],
  ["every break of an endless loop follows an assignment", (f, x, flag) => {
    f.loop((label) => {
      f.if_(f.read(flag), () => f.continue_(label));
      set(f, x);
      f.break_(label);
    });
    use(f, x);
  }],
  ["every exit of a block follows an assignment", (f, x, flag) => {
    f.block((label) => {
      f.if_(f.read(flag), () => {
        set(f, x);
        f.break_(label);
      });
      set(f, x);
    });
    use(f, x);
  }],
  ["an unlabelled block assigns", (f, x) => {
    f.scope(() => set(f, x));
    use(f, x);
  }],
  ["the use cannot be reached", (f, x) => {
    f.ret();
    use(f, x);
  }],
  ["every arm of a match in a loop assigns, leaves or starts the next turn", (f, x, flag) => {
    f.loop((outer) => {
      f.forRange({ name: "i", from: f.i32(0), to: f.i32(3) }, () => f.if_(f.read(flag), () => f.continue_(outer)));
      f.match(f.local(flag), [
        { pattern: { kind: "const", values: [{ kind: "bool", value: true }] }, body: () => set(f, x) },
        { pattern: { kind: "default" }, body: () => f.continue_(outer) },
      ]);
      f.break_(outer);
    });
    use(f, x);
  }],
  ["a loop body uses what was assigned before the loop", (f, x) => {
    set(f, x);
    f.forRange({ name: "i", from: f.i32(0), to: f.i32(3) }, (i) => {
      use(f, x);
      use(f, i);
    });
  }],
];

const UNINITIALISED: readonly (readonly [string, Fill])[] = [
  ["a counted loop may have no turn", (f, x) => {
    f.forRange({ name: "i", from: f.i32(0), to: f.i32(3) }, () => set(f, x));
    use(f, x);
  }],
  ["one break comes before the assignment", (f, x, flag) => {
    f.loop((label) => {
      f.if_(f.read(flag), () => f.break_(label));
      set(f, x);
      f.break_(label);
    });
    use(f, x);
  }],
  ["a break in an inner loop leaves the outer one before the assignment", (f, x, flag) => {
    f.loop((outer) => {
      f.loop((inner) => f.if_(f.read(flag), () => f.break_(outer), () => f.break_(inner)));
      set(f, x);
      f.break_(outer);
    });
    use(f, x);
  }],
  ["a match without an arm for every value", (f, x, flag) => {
    f.match(f.local(flag), [{ pattern: { kind: "const", values: [{ kind: "bool", value: true }] }, body: () => set(f, x) }]);
    use(f, x);
  }],
  ["a break leaves a block early", (f, x, flag) => {
    f.block((label) => {
      f.if_(f.read(flag), () => f.break_(label));
      set(f, x);
    });
    use(f, x);
  }],
  ["the use is in the value of its own assignment", (f, x) => f.assign(f.local(x), rv.binary("add", f.read(x), f.i32(1)))],
  ["the first turn of a loop uses what the turn assigns later", (f, x) =>
    f.loop(() => {
      use(f, x);
      set(f, x);
    })],
];

describe("definite initialisation", () => {
  for (const [name, fill] of CLEAN) test(`no finding when ${name}`, () => expect(analyse(fill).uninitialised).toEqual([]));
  for (const [name, fill] of UNINITIALISED) {
    test(`a finding when ${name}`, () => {
      const { uninitialised } = analyse(fill);
      expect(uninitialised.map(Number)).toEqual([1]);
    });
  }

  test("one missing value is one finding", () => {
    const { uninitialised } = analyse((f, x) => {
      use(f, x);
      use(f, x);
    });
    expect(uninitialised).toHaveLength(1);
  });

  test("a declaration in a loop starts each turn without a value", () => {
    const { uninitialised, overwrites } = analyse((f, _x, flag) =>
      f.loop(() => {
        const y = f.let(k.t.i32, null, "y");
        f.if_(f.read(flag), () => set(f, y));
        use(f, y);
      }),
    );
    expect(uninitialised.map(Number)).toEqual([2]);
    expect(overwrites).toEqual([]);
  });
});

describe("matches", () => {
  const assignInEach = (ty: () => ReturnType<Kit["t"]["option"]>, ...patterns: readonly MatchPattern[]): Fill => (f, x) => {
    const of = f.let(ty(), rv.rt("val.default", [], ty()), "of");
    f.match(f.local(of), patterns.map((pattern) => ({ pattern, body: () => set(f, x) })));
    use(f, x);
  };
  const constant = (...variants: readonly number[]): MatchPattern => ({ kind: "const", values: variants.map((variant) => ({ kind: "enum", variant })) });
  const mode = () => k.t.enumOf(k.t.internEnum(["a", "b"]));
  const addMode = () => void k.b.addEnum({ def: k.t.internEnum(["a", "b"]), name: "Mode", variantNames: ["A", "B"] });

  test("a default and the two cases of an option cover every value", () => {
    expect(analyse(assignInEach(() => k.t.i32, { kind: "default" })).uninitialised).toEqual([]);
    k = new Kit();
    expect(analyse(assignInEach(() => k.t.option(k.t.i32), { kind: "none" }, { kind: "some" })).uninitialised).toEqual([]);
    k = new Kit();
    expect(analyse(assignInEach(() => k.t.option(k.t.i32), { kind: "some" })).uninitialised).toHaveLength(1);
  });

  test("all variants cover every value when the tables are given", () => {
    addMode();
    expect(analyse(assignInEach(mode, constant(0), constant(1)), true).uninitialised).toEqual([]);
    k = new Kit();
    addMode();
    expect(analyse(assignInEach(mode, constant(0), constant(1))).uninitialised).toHaveLength(1);
    k = new Kit();
    addMode();
    expect(analyse(assignInEach(mode, constant(0)), true).uninitialised).toHaveLength(1);
  });

  test("the variants of a sum cover it", () => {
    const sum = k.b.addSum("S", "closure-set", [{ name: "a", fields: [] }, { name: "b", fields: [] }]);
    const arms: readonly MatchPattern[] = [{ kind: "variant", name: "b" }, { kind: "variant", name: "a" }];
    expect(analyse(assignInEach(() => k.t.sum(sum), ...arms), true).uninitialised).toEqual([]);
  });
});

describe("overwrites", () => {
  test("the first value is not an overwrite, the second is", () => {
    expect(analyse((f, x) => set(f, x)).overwrites).toEqual([]);
    k = new Kit();
    const twice = analyse((f, x) => {
      set(f, x);
      set(f, x);
    });
    expect(twice.overwrites.map(Number)).toEqual([1]);
  });

  test("a second turn of a loop overwrites, a turn that leaves the loop does not", () => {
    const again = analyse((f, x) => f.loop(() => set(f, x)));
    expect(again.overwrites.map(Number)).toEqual([1]);
    k = new Kit();
    const once = analyse((f, x) =>
      f.loop((label) => {
        set(f, x);
        f.break_(label);
      }),
    );
    expect(once.overwrites).toEqual([]);
  });

  test("a value on one path is enough", () => {
    const { overwrites } = analyse((f, x, flag) => {
      f.if_(f.read(flag), () => set(f, x));
      set(f, x);
    });
    expect(overwrites.map(Number)).toEqual([1]);
  });
});

describe("reachability", () => {
  test("the end is reachable unless every path leaves", () => {
    expect(analyse(() => {}).end).toBe(true);
    k = new Kit();
    expect(analyse((f) => f.loop(() => {})).end).toBe(false);
    k = new Kit();
    expect(analyse((f, _x, flag) => f.if_(f.read(flag), () => f.ret(), () => f.trap("unreachable"))).end).toBe(false);
    k = new Kit();
    expect(analyse((f) => f.loop((label) => f.break_(label))).end).toBe(true);
  });

  test("before holds the initialised locals of each statement control reaches", () => {
    const { facts } = analyse((f, x) => {
      set(f, x);
      f.ret();
      use(f, x);
    });
    const body = [...k.b.fns].find((fn) => fn.name === "f")?.body?.stmts ?? [];
    expect(body.map((stmt) => facts.before.get(stmt)).map((state) => (state === undefined ? null : [...state].map(Number)))).toEqual([[0], [0], [0, 1], null]);
  });
});
