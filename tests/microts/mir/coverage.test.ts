import { describe, expect, test } from "bun:test";
import type {
  AggregateKind,
  CellKind,
  MatchPattern,
  MirBinaryOp,
  MirConst,
  MirProgram,
  MirStmtKind,
  MirUnaryOp,
  MirWait,
  Operand,
  OperandKind,
  PlaceBase,
  Projection,
  RtStatic,
  Rvalue,
  RvalueKind,
  StaticValue,
  TrapReason,
} from "../../../microts/compiler/mir/nodes.ts";
import { forEachOperand, forEachPlace, forEachStmt, rvalueOf } from "../../../microts/compiler/mir/visit.ts";
import { coverageSample } from "./coverage.ts";
import { ownedSample, SAMPLES } from "./samples.ts";

/** Every member of a union of kinds. A missing member is a type error. */
type Kinds<K extends string> = Readonly<Record<K, true>>;

const STMTS: Kinds<MirStmtKind> = {
  let: true, assign: true, eval: true, if: true, match: true, loop: true, forRange: true, forEach: true,
  block: true, break: true, continue: true, return: true, trap: true,
};
const RVALUES: Kinds<RvalueKind> = {
  use: true, unary: true, binary: true, cast: true, aggregate: true, array: true, call: true, rt: true, await: true, ref: true, clone: true,
};
const OPERANDS: Kinds<OperandKind> = { const: true, read: true, copy: true, move: true, borrow: true, borrowMut: true };
const BASES: Kinds<PlaceBase["kind"]> = { local: true, cell: true, cap: true, static: true };
const PROJECTIONS: Kinds<Projection["kind"]> = {
  field: true, tupleField: true, index: true, variant: true, some: true, inner: true, unit: true, cell: true,
};
const PATTERNS: Kinds<MatchPattern["kind"]> = { variant: true, some: true, none: true, const: true, default: true };
const CONSTS: Kinds<MirConst["kind"]> = { bool: true, int: true, float: true, str: true, unit: true, none: true, enum: true, singleton: true };
const WAITS: Kinds<MirWait["kind"]> = { frames: true, after: true, until: true, task: true, join: true, all: true, any: true, flush: true };
const RT_STATICS: Kinds<RtStatic["kind"]> = {
  cell: true, reaction: true, unit: true, task: true, handler: true, fn: true, static: true, name: true, int: true,
};
const AGGREGATES: Kinds<AggregateKind["kind"]> = { struct: true, union: true, sum: true, tuple: true, fixed: true, some: true, newtype: true };
const STATICS: Kinds<StaticValue["kind"]> = { const: true, bytes: true };
const CELLS: Kinds<CellKind["kind"]> = { signal: true, ref: true, memo: true, computed: true, plain: true, prop: true, node: true };
const UNARY: Kinds<MirUnaryOp> = { not: true, neg: true, bitNot: true };
const BINARY: Kinds<MirBinaryOp> = {
  add: true, sub: true, mul: true, div: true, rem: true, bitAnd: true, bitOr: true, bitXor: true, shl: true, shr: true, ushr: true,
  eq: true, ne: true, lt: true, le: true, gt: true, ge: true,
};
const TRAPS: Kinds<TrapReason> = { unreachable: true, "assert-present": true, "recursion-limit": true };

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

  constructor(program: MirProgram) {
    for (const fn of program.fns) {
      if (fn.body === null) continue;
      forEachStmt(fn.body, (stmt) => {
        this.stmts.add(stmt.kind);
        if (stmt.kind === "trap") this.traps.add(stmt.reason);
        if (stmt.kind === "match") for (const arm of stmt.arms) this.patterns.add(arm.pattern.kind);
        forEachOperand(stmt, (operand) => this.operand(operand));
        forEachPlace(stmt, ({ base, proj }) => {
          this.bases.add(base.kind);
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
    if (value.kind === "await") this.wait(value.wait);
  }

  private wait(wait: MirWait): void {
    this.waits.add(wait.kind);
    if (wait.kind === "all" || wait.kind === "any") for (const member of wait.members) this.wait(member);
  }
}

describe("the coverage program", () => {
  const { program } = coverageSample();
  const found = new Found(program);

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
    ["cell kind", CELLS, [...program.cells].map((c) => c.kind.kind)],
  ];
  test.each(cases)("has every %s", (_what, all, kinds) => {
    expect([...new Set(kinds)].sort()).toEqual(Object.keys(all).sort());
  });
});

describe("the samples", () => {
  test.each(SAMPLES.map(({ name, build }) => [name, build] as const))("%s is rebuilt on each call", (_name, build) => {
    expect(build().program).not.toBe(build().program);
    expect(build().program).toEqual(build().program);
  });

  test("only the owned sample has operand modes", () => {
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
