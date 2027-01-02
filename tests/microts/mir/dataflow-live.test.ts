import { describe, expect, test } from "bun:test";
import { computeEffects } from "../../../microts/compiler/analysis/effects.ts";
import { liveLocals, type LocalLivenessOptions, plainStorage, PlaceLiveness, withSources } from "../../../microts/compiler/mir/dataflow-live.ts";
import { containsPlace, indexLocals, samePlace } from "../../../microts/compiler/mir/dataflow-places.ts";
import type { MirBlock, MirFn, MirStmt, Place } from "../../../microts/compiler/mir/nodes.ts";
import { placesOverlap } from "../../../microts/compiler/mir/place.ts";
import { printPlace } from "../../../microts/compiler/mir/print.ts";
import { forEachDeclaredLocal, forEachPlace, forEachStmt } from "../../../microts/compiler/mir/walk.ts";
import { assert } from "../../../microts/compiler/support/assert.ts";
import { randomOwnershipProgram } from "../ownership/random-program.ts";
import { functions, parse, type Parsed } from "../passes/kit.ts";
import type { MirLocalId } from "../../../microts/compiler/support/ids.ts";
import { random } from "../support/random.ts";
import { walk } from "./dataflow-walk.ts";
import { fnNamed } from "./verify-kit.ts";

interface Body extends Parsed {
  readonly fn: MirFn;
  readonly body: MirBlock;
}

function load(text: string, name = "f"): Body {
  const parsed = parse(text);
  computeEffects(parsed.program);
  const fn = fnNamed(parsed.program, name);
  assert(fn.body !== null, "the function has a body");
  return { ...parsed, fn, body: fn.body };
}

const DECLARATIONS = `struct Item { name: str, n: i32 }`;
const f = (params: string, ...lines: readonly string[]) => load(functions(`fn @f(${params}) -> unit role=function {\n${lines.join("\n")}\n}`).replace("\nentry", `\n${DECLARATIONS}\nentry`));

describe("the locals that are live before each statement", () => {
  const before = ({ fn, body }: Body, options: LocalLivenessOptions = {}): readonly string[] => {
    const live = liveLocals(fn, body, options);
    const found: string[] = [];
    forEachStmt(body, (stmt) => void found.push(`${stmt.kind} ${[...live.before(stmt)].map((local) => `_${local}`).sort().join(" ")}`.trim()));
    return found;
  };

  test("a local is live up to its last use", () => {
    expect(before(f("_0: i32, _1: i32", "let _2: i32 = add read _0, read _1", "let _3: i32 = read _0", "eval read _2"))).toEqual(["let _0 _1", "let _0 _2", "eval _2"]);
  });

  test("a new value ends the life of the old one, a new part does not", () => {
    expect(before(f("mut _0: i32", "_0 = 1i32", "eval read _0"))).toEqual(["assign", "eval _0"]);
    expect(before(f("mut _0: Item", "_0.n = 1i32", "eval read _0"))).toEqual(["assign _0", "eval _0"]);
  });

  test("a write through a reference uses the reference", () => {
    expect(before(f("_0: &mut i32", "_0 = 1i32"))).toEqual(["assign _0"]);
  });

  test("a loop needs what its next turn reads", () => {
    expect(before(f("_0: bool, mut _1: i32", "loop 'l0 {", "if read _0 {", "break 'l0", "}", "_1 = add read _1, 1i32", "}"))).toEqual(["loop _0 _1", "if _0 _1", "break", "assign _0 _1"]);
  });

  test("the variable of a loop is declared anew in each turn", () => {
    const loop = f("_0: [i32], mut _1: i32", "for 'l0 _2: i32, _3: i32 in each read _0 {", "_1 = add read _2, read _3", "}", "eval read _1");
    expect(before(loop)).toEqual(["forEach _0 _1", "assign _2 _3", "eval _1"]);
  });

  test("a statement can keep a local in use between the turns", () => {
    const loop = f("_0: [i32], mut _1: i32", "for 'l0 _2: & i32 in each read _0 {", "_1 = read _2", "eval read _1", "}");
    const iterates = (stmt: MirStmt) => (stmt.kind === "forEach" ? stmt.item : null);
    expect(before(loop)).toEqual(["forEach _0", "assign _2", "eval _1"]);
    expect(before(loop, { iterates })).toEqual(["forEach _0", "assign _2", "eval _1 _2"]);
  });

  test("a local can need others, and those others again", () => {
    const { fn, body } = f("mut _0: i32", "let _1: &i32 = ref _0", "let _2: &i32 = ref _1", "let _3: &i32 = ref _2", "eval 1i32", "eval read _3");
    const [first, second, third, fourth] = body.stmts;
    assert(first?.kind === "let" && second?.kind === "let" && third?.kind === "let" && fourth !== undefined, "the references come first");
    const sources = new Map([[third.local, [second.local]], [second.local, [first.local]]]);
    const live = liveLocals(fn, body).before(fourth);
    expect([...live]).toEqual([third.local]);
    expect([...withSources(live, (local) => sources.get(local) ?? [])]).toEqual([third.local, second.local, first.local]);
  });

  test("a reference local is not live before the statement that binds it", () => {
    const bound = f("_0: bool, _1: i32, _2: i32", "let _3: &i32", "if read _0 {", "_3 = ref _1", "} else {", "_3 = ref _2", "}", "eval read _3");
    expect(before(bound)).toEqual(["let _0 _1 _2", "if _0 _1 _2", "assign _1", "assign _2", "eval _3"]);
  });

  test("the binds of an arm live in the arm", () => {
    const match = f("_0: Item?", "match _0 exhaustive {", "some (_1: &Item) => {", "eval read _1.n", "}", "none => {}", "}");
    expect(before(match)).toEqual(["match _0", "eval _1"]);
  });
});

/** Every place a statement names, each once. */
function placesIn({ fn, body }: Body): readonly Place[] {
  const places: Place[] = [];
  forEachStmt(body, (stmt) => forEachPlace(stmt, fn, (place) => void (places.some((known) => samePlace(known, place)) || places.push(place))));
  return places;
}

describe("whether what a place holds is read before it is replaced", () => {
  /** The places of the program that are live after the statement `at` has its value and before it stores. */
  const liveAfter = (body: Body, at: number): readonly string[] => {
    const { program, types, fn } = body;
    const places = placesIn(body);
    const liveness = new PlaceLiveness(fn, body.body, plainStorage(program, fn), places);
    const stmts: MirStmt[] = [];
    forEachStmt(body.body, (stmt) => void stmts.push(stmt));
    const stmt = stmts[at];
    assert(stmt !== undefined, "the body has the statement");
    return places.filter((place) => liveness.afterValue(stmt, place)).map((place) => printPlace(place, program, types)).sort();
  };

  test("a store to the place or around it ends its life, one beside it does not", () => {
    const body = (store: string) => f("mut _0: Item", "let _1: str = read _0.name", store, "eval read _0.name");
    expect(liveAfter(body('_0.name = "x"'), 0)).not.toContain("_0.name");
    expect(liveAfter(body('_0 = make struct Item { name = "x", n = 1i32 }'), 0)).not.toContain("_0.name");
    expect(liveAfter(body("_0.n = 1i32"), 0)).toContain("_0.name");
  });

  test("a store to a part leaves the rest of the whole", () => {
    expect(liveAfter(f("mut _0: Item", "let _1: Item = read _0", "_0.n = 1i32", "eval read _0.name"), 0)).toEqual(["_0", "_0.name"]);
  });

  test("the store of a statement comes after the moment its value is there", () => {
    expect(liveAfter(f("mut _0: Item", "_0.n = add read _0.n, 1i32", "eval read _0.n"), 0)).toEqual([]);
  });

  test("the place is written on every path, or it is live", () => {
    const body = (...others: readonly string[]) => f("mut _0: str, _1: bool", "let _2: str = read _0", "if read _1 {", '_0 = "x"', ...others, "}", "eval read _0");
    expect(liveAfter(body(), 0)).toContain("_0");
    expect(liveAfter(body("} else {", '_0 = "y"'), 0)).not.toContain("_0");
    expect(liveAfter(body("} else {", "trap unreachable"), 0)).not.toContain("_0");
  });

  test("a later turn of a loop reads the place", () => {
    const body = (...last: readonly string[]) => f("mut _0: str", "for 'l0 _1: i32 in range(0i32, 2i32) {", "let _2: str = read _0", ...last, "}");
    expect(liveAfter(body(), 1)).toContain("_0");
    expect(liveAfter(body('_0 = "x"'), 1)).not.toContain("_0");
    expect(liveAfter(body("break 'l0"), 1)).not.toContain("_0");
  });

  test("an element at another position may be the same one, at the same position it is", () => {
    const body = (to: string) => f("mut _0: [str], _1: i32, _2: i32", "let _3: str = read _0[read _1]", `_0[${to}] = "x"`, "eval read _0[read _1]");
    expect(liveAfter(body("read _2"), 0)).toContain("_0[read _1]");
    expect(liveAfter(body("read _1"), 0)).not.toContain("_0[read _1]");
  });

  test("a position that changes names another element", () => {
    const body = f("mut _0: [str], mut _1: i32", "let _2: str = read _0[read _1]", "_1 = add read _1, 1i32", '_0[read _1] = "x"', "eval read _0[0i32]");
    expect(liveAfter(body, 0)).toContain("_0[read _1]");
  });

  test("storage of the caller is read after the function, a local is not", () => {
    expect(liveAfter(f("_0: &mut Item, mut _1: Item", "let _2: str = read _0.name", "let _3: str = read _1.name"), 1)).toEqual(["_0.name"]);
  });
});

test("what a walk through a random body finds live is live in the solution", () => {
  let found = 0;
  for (let seed = 1; seed <= 40; seed++) {
    const loaded = load(randomOwnershipProgram(seed), "f0");
    const { program, fn, body } = loaded;
    // The walk shows neither the values of the locals that select elements nor where a loop or an arm declares its own.
    const inner = new Set<MirLocalId>();
    forEachStmt(body, (stmt) => void (stmt.kind === "let" || forEachDeclaredLocal(stmt, (local) => void inner.add(local))));
    const places = placesIn(loaded).filter((place) => indexLocals(place).length === 0 && !(place.base.kind === "local" && inner.has(place.base.local)));
    const model = plainStorage(program, fn);
    const liveness = new PlaceLiveness(fn, body, model, places);
    const below = random(seed);
    for (let i = 0; i < 3; i++) {
      const trace = walk(body, below, 60);
      for (const place of places) {
        // Going back, the place is live from the first read on up to the store before it.
        let live = false;
        for (const stmt of trace.toReversed()) {
          const accesses = model.accesses(stmt);
          if (live) {
            found++;
            if (!liveness.within(stmt, place)) throw new Error(`seed ${seed}: ${printPlace(place, program, loaded.types)} is live after a ${stmt.kind}`);
          }
          if (accesses.some(({ place: written, effect }) => effect === "write" && containsPlace(written, place))) live = false;
          if (accesses.some(({ place: read, effect }) => effect === "read" && placesOverlap(read, place))) live = true;
          if (stmt.kind === "let" && place.base.kind === "local" && place.base.local === stmt.local) live = false;
        }
      }
    }
  }
  expect(found).toBeGreaterThan(10_000);
});
