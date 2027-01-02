import { describe, expect, test } from "bun:test";
import type {
  AggregateKind,
  Binding,
  CapKind,
  CellAccessMode,
  CellEquals,
  CellKind,
  ChildVia,
  CloneReason,
  DepStep,
  DepVia,
  MatchPattern,
  MirBinaryOp,
  MirConst,
  MirFnRole,
  MirProgram,
  MirStmt,
  MirStmtKind,
  MirUnaryOp,
  MirWait,
  Operand,
  OperandKind,
  PlaceBase,
  Projection,
  ReactionRole,
  RetRef,
  RtStatic,
  Rvalue,
  RvalueKind,
  StaticValue,
  SumOrigin,
  TrapReason,
  UnitKind,
  UnitStorage,
} from "../../../microts/compiler/mir/nodes.ts";
import { forEachOperand, forEachPlace, forEachStmt, rvalueOf } from "../../../microts/compiler/mir/visit.ts";
import { coverageSample } from "./coverage.ts";
import { ownedSample, SAMPLES } from "./samples.ts";

/** Every member of a union of kinds. A missing member is a type error. */
type Kinds<K extends string> = Readonly<Record<K, true>>;

const STMTS: Kinds<MirStmtKind> = {
  let: true, assign: true, eval: true, if: true, match: true, loop: true, forRange: true, forEach: true,
  block: true, break: true, continue: true, return: true, trap: true, unwrap: true, sortBy: true, note: true,
};
const RVALUES: Kinds<RvalueKind> = {
  use: true, unary: true, binary: true, cast: true, aggregate: true, array: true, call: true, rt: true, await: true, ref: true, clone: true,
  take: true, replace: true,
};
const OPERANDS: Kinds<OperandKind> = { const: true, read: true, copy: true, move: true, borrow: true, borrowMut: true };
const BASES: Kinds<PlaceBase["kind"]> = { local: true, cell: true, cap: true, static: true };
const PROJECTIONS: Kinds<Projection["kind"]> = {
  field: true, tupleField: true, index: true, variant: true, variantField: true, some: true, inner: true, unit: true, cell: true,
};
const PATTERNS: Kinds<MatchPattern["kind"]> = { variant: true, some: true, none: true, const: true, default: true };
const CONSTS: Kinds<MirConst["kind"]> = { bool: true, int: true, float: true, str: true, unit: true, none: true, enum: true, singleton: true };
const WAITS: Kinds<MirWait["kind"]> = {
  frames: true, after: true, until: true, task: true, join: true, all: true, any: true, flush: true, animation: true, request: true,
};
const RT_STATICS: Kinds<RtStatic["kind"]> = {
  cell: true, reaction: true, unit: true, task: true, handler: true, fn: true, static: true, name: true, int: true,
};
const AGGREGATES: Kinds<AggregateKind["kind"]> = { struct: true, union: true, sum: true, tuple: true, fixed: true, some: true, newtype: true };
const STATICS: Kinds<StaticValue["kind"]> = { const: true, bytes: true };
const CELLS: Kinds<CellKind["kind"]> = {
  signal: true, ref: true, reactive: true, memo: true, computed: true, plain: true, prop: true, node: true, link: true, rowItem: true, reactionState: true,
};
const ACCESS_MODES: Kinds<CellAccessMode> = { tracked: true, untracked: true, raw: true };
const EQUALS: Kinds<CellEquals["kind"]> = { identity: true, never: true, fn: true };
const DEP_VIAS: Kinds<DepVia["kind"]> = { self: true, up: true, singleton: true, dynamic: true };
const DEP_STEPS: Kinds<DepStep["kind"]> = { field: true, elem: true, length: true };
const CLONES: Kinds<CloneReason> = {
  "live-after-consume": true, "borrowed-source": true, "call-overlap": true, "loop-carried": true, "collect-from-borrow": true,
  "cell-snapshot": true, "row-item": true,
};
const ROLES: Kinds<MirFnRole> = {
  function: true, closure: true, dispatch: true, "module-init": true, "unit-setup": true, "unit-dispose": true, reaction: true, refresh: true,
  handler: true, "task-start": true, "task-resume": true, entry: true, extern: true,
};
const RET_REFS: Kinds<RetRef["kind"]> = { param: true, cap: true };
const BINDINGS: Kinds<Binding> = { value: true, ref: true, mut: true };
const REACTION_ROLES: Kinds<ReactionRole> = { memo: true, render: true, effect: true, region: true };
const UNITS: Kinds<UnitKind> = { module: true, component: true, branch: true, row: true, slot: true };
const STORAGES: Kinds<UnitStorage["kind"]> = { singleton: true, pool: true, arena: true };
const CHILD_VIAS: Kinds<ChildVia> = { child: true, branch: true, row: true, slot: true };
const CAPS: Kinds<CapKind["kind"]> = { unit: true, ui: true, sched: true, host: true, extern: true };
const SUM_ORIGINS: Kinds<SumOrigin> = { "closure-set": true, "cell-set": true, "task-state": true, "input-event": true };
const UNARY: Kinds<MirUnaryOp> = { not: true, neg: true, bitNot: true };
const BINARY: Kinds<MirBinaryOp> = {
  add: true, sub: true, mul: true, div: true, rem: true, bitAnd: true, bitOr: true, bitXor: true, shl: true, shr: true, ushr: true,
  eq: true, ne: true, lt: true, le: true, gt: true, ge: true,
};
const TRAPS: Kinds<TrapReason> = {
  unreachable: true, "assert-present": true, "assert-variant": true, "narrowing-mismatch": true, "index-out-of-range": true, "recursion-limit": true, throw: true,
};

/** The kinds that occur in a program, per union. */
class Found {
  readonly stmts = new Set<string>();
  readonly rvalues = new Set<string>();
  readonly operands = new Set<string>();
  readonly bases = new Set<string>();
  readonly projections = new Set<string>();
  readonly patterns = new Set<string>();
  readonly consts = new Set<string>();
  readonly waits = new Set<string>();
  readonly rtStatics = new Set<string>();
  readonly aggregates = new Set<string>();
  readonly unary = new Set<string>();
  readonly binary = new Set<string>();
  readonly traps = new Set<string>();
  readonly clones = new Set<string>();
  readonly accessModes = new Set<string>();

  constructor(program: MirProgram) {
    for (const fn of program.fns) {
      if (fn.body === null) continue;
      forEachStmt(fn.body, (stmt) => {
        this.stmts.add(stmt.kind);
        if (stmt.kind === "trap") this.traps.add(stmt.reason);
        if (stmt.kind === "unwrap") this.patterns.add(stmt.pattern.kind);
        if (stmt.kind === "match") for (const arm of stmt.arms) this.patterns.add(arm.pattern.kind);
        forEachOperand(stmt, (operand) => this.operand(operand));
        forEachPlace(stmt, fn, ({ base, proj }) => {
          this.bases.add(base.kind);
          if (base.kind === "cell") this.accessModes.add(base.access);
          for (const step of proj) this.projections.add(step.kind);
        });
        const value = rvalueOf(stmt);
        if (value !== null) this.rvalue(value);
      });
    }
  }

  private operand(operand: Operand): void {
    this.operands.add(operand.kind);
    if (operand.kind === "const") this.consts.add(operand.value.kind);
  }

  private rvalue(value: Rvalue): void {
    this.rvalues.add(value.kind);
    if (value.kind === "unary") this.unary.add(value.op);
    if (value.kind === "binary") this.binary.add(value.op);
    if (value.kind === "aggregate") this.aggregates.add(value.how.kind);
    if (value.kind === "rt") for (const arg of value.statics) this.rtStatics.add(arg.kind);
    if (value.kind === "clone") this.clones.add(value.reason);
    if (value.kind === "await") this.wait(value.wait);
  }

  private wait(wait: MirWait): void {
    this.waits.add(wait.kind);
    if (wait.kind === "all" || wait.kind === "any") for (const member of wait.members) this.wait(member);
  }
}

/** The statements of a program that satisfy a predicate. */
function countStmts(program: MirProgram, holds: (stmt: MirStmt) => boolean): number {
  let count = 0;
  for (const { body } of program.fns) {
    if (body === null) continue;
    forEachStmt(body, (stmt) => {
      if (holds(stmt)) count++;
    });
  }
  return count;
}

describe("the coverage program", () => {
  const { program } = coverageSample();
  const found = new Found(program);
  const fns = [...program.fns];
  const keys = [...program.reactions].flatMap((r) => [...r.mayRead, ...r.mayWrite]);
  const cells = [...program.cells].map((c) => c.kind);

  const cases: readonly (readonly [what: string, all: Kinds<string>, found: Iterable<string>])[] = [
    ["statement", STMTS, found.stmts],
    ["rvalue", RVALUES, found.rvalues],
    ["operand", OPERANDS, found.operands],
    ["place base", BASES, found.bases],
    ["projection", PROJECTIONS, found.projections],
    ["pattern", PATTERNS, found.patterns],
    ["constant", CONSTS, found.consts],
    ["wait", WAITS, found.waits],
    ["static argument", RT_STATICS, found.rtStatics],
    ["aggregate", AGGREGATES, found.aggregates],
    ["unary operator", UNARY, found.unary],
    ["binary operator", BINARY, found.binary],
    ["trap reason", TRAPS, found.traps],
    ["static value", STATICS, [...program.statics].map((s) => s.value.kind)],
    ["clone reason", CLONES, found.clones],
    ["cell kind", CELLS, cells.map((kind) => kind.kind)],
    ["cell equality", EQUALS, cells.flatMap((kind) => ("equals" in kind ? [kind.equals.kind] : []))],
    ["cell access", ACCESS_MODES, found.accessModes],
    ["dependency instance", DEP_VIAS, keys.map((key) => key.via.kind)],
    ["dependency step", DEP_STEPS, keys.flatMap((key) => key.path.map((step) => step.kind))],
    ["function role", ROLES, fns.map((fn) => fn.role)],
    ["reference result", RET_REFS, fns.flatMap((fn) => (fn.retRef === null ? [] : [fn.retRef.kind]))],
    ["binding", BINDINGS, fns.flatMap((fn) => [...fn.locals].map((local) => local.binding))],
    ["reaction role", REACTION_ROLES, [...program.reactions].map((r) => r.role)],
    ["unit kind", UNITS, [...program.units].map((u) => u.kind)],
    ["unit storage", STORAGES, [...program.units].map((u) => u.storage.kind)],
    ["child site", CHILD_VIAS, [...program.units].flatMap((u) => u.children.map((site) => site.via))],
    ["capability", CAPS, [...program.caps].map((c) => c.kind.kind)],
    ["sum origin", SUM_ORIGINS, [...program.types.sums].map((sum) => sum.origin)],
  ];
  test.each(cases)("has every %s", (_what, all, kinds) => {
    expect([...new Set(kinds)].sort()).toEqual(Object.keys(all).sort());
  });

  test("has both values of every optional part", () => {
    expect(countStmts(program, (s) => s.kind === "match" && s.exhaustive)).toBeGreaterThan(0);
    expect(countStmts(program, (s) => s.kind === "match" && !s.exhaustive)).toBeGreaterThan(0);
    expect(countStmts(program, (s) => s.kind === "match" && s.arms.some((arm) => arm.binds.length > 0))).toBeGreaterThan(0);
    const boxed = [...program.types.sums].flatMap((sum) => sum.variants.flatMap((v) => v.fields.map((f) => f.boxed)));
    expect(new Set(boxed)).toEqual(new Set([true, false]));
    expect(new Set([...program.units].map((u) => u.link === null))).toEqual(new Set([true, false]));
    expect(new Set([...program.reactions].map((r) => r.refresh === null))).toEqual(new Set([true, false]));
  });
});

describe("the samples", () => {
  test.each(SAMPLES.map(({ name, build }) => [name, build] as const))("%s is rebuilt on each call", (_name, build) => {
    expect(build().program).not.toBe(build().program);
    expect(build().program).toEqual(build().program);
  });

  test("the samples in the phase owned hold no downcast projection", () => {
    const downcasts = ["variant", "variantField", "some"];
    for (const { build } of SAMPLES) {
      const { program } = build();
      if (program.phase !== "owned") continue;
      const { projections } = new Found(program);
      expect(downcasts.filter((kind) => projections.has(kind))).toEqual([]);
    }
  });

  test("only the samples in the phase owned have operand modes", () => {
    for (const { build } of SAMPLES) {
      const { program } = build();
      const { operands } = new Found(program);
      operands.delete("const");
      if (program.phase === "owned") expect(operands.has("read")).toBe(false);
      else expect([...operands]).toEqual(operands.size === 0 ? [] : ["read"]);
    }
    expect(ownedSample().program.phase).toBe("owned");
  });
});
