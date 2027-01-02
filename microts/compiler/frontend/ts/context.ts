// The state of the lowering: one context for the program, one per module, one per function.
//
// The context of a function is open while its statements are made. A statement goes to the
// block under construction (`emit`); `block` makes a nested one. The lowering of an
// expression emits nothing into the block around it, because that would move the work
// before the operands to its left: an expression that needs statements makes a `seq`.
import ts from "typescript";
import type { Session } from "../../driver/session.ts";
import { HirBuilder } from "../../hir/builder.ts";
import type { HirBlock, HirExpr, HirFnRole, HirLocalOrigin, HirModule, HirStmt } from "../../hir/nodes.ts";
import { assert } from "../../support/assert.ts";
import type { DiagCode } from "../../support/codes.ts";
import type { DiagnosticExtra } from "../../support/diag.ts";
import type { DefId, LocalId, ModuleId, TyId } from "../../support/ids.ts";
import type { Span } from "../../support/span.ts";
import type { TsProgram } from "../../syntax/program.ts";
import { WELL_KNOWN, type WellKnownSymbols } from "../../syntax/wellknown.ts";
import type { TypeInterner } from "../../types/interner.ts";
import { printTy } from "../../types/print.ts";
import { type Construction, inferFieldType } from "./classes.ts";
import { type ClassEntity, type DeclarationUnit, EntityTable, type FnEntity } from "./entities.ts";
import type { DialectHooks } from "./hooks.ts";
import type { ModuleUnit } from "./modules.ts";
import { PredicateClaims } from "./predicates.ts";
import { ReturnSlot } from "./returns.ts";
import { SettledTypes } from "./settled-types.ts";
import { TYPES } from "./tables.ts";
import { type LowerOptions, TypeLowering, type TypeScope } from "./types.ts";

export class ProgramContext {
  readonly checker: ts.TypeChecker;
  readonly known: WellKnownSymbols;
  readonly types: TypeInterner;
  readonly lowering: TypeLowering;
  readonly hir: HirBuilder;
  readonly entities: EntityTable;
  /** The declarations whose statements are made on demand, by their node. */
  readonly units = new Map<ts.Node, DeclarationUnit>();
  /** Functions by the node that declares them. */
  readonly functions = new Map<ts.Node, FnEntity>();
  readonly classes = new Map<ts.ClassDeclaration, ClassEntity>();
  readonly modules = new Map<ModuleUnit, ModuleContext>();
  /** Whether a sum is a text, by its node. */
  readonly textSums = new Map<ts.Node, boolean>();
  /** What control flow rests on beside the tests of the program. */
  readonly claims: PredicateClaims;
  /** Which narrowed types no assignment can make untrue. */
  readonly settled: SettledTypes;

  /** The number of values that were dropped for a problem that has been reported. */
  poisonedCount = 0;

  constructor(
    readonly session: Session,
    readonly program: TsProgram,
    readonly hooks: DialectHooks | null,
  ) {
    this.checker = program.checker;
    this.claims = new PredicateClaims(program.checker);
    this.settled = new SettledTypes(program.checker);
    this.known = session.table(WELL_KNOWN);
    this.types = session.table(TYPES);
    this.lowering = new TypeLowering(session, program, this.known, this.types, (declaration) => inferFieldType(this, declaration));
    this.hir = new HirBuilder(this.types, session.app.framework);
    this.entities = new EntityTable(this.checker);
  }

  span(node: ts.Node): Span {
    return this.program.spanOf(node);
  }

  error(code: DiagCode, at: ts.Node, message: string, extra?: DiagnosticExtra): void {
    this.session.diagnostics.error(code, this.span(at), message, extra);
  }

  /** The type as the author would write it. */
  typeText(ty: TyId): string {
    return printTy(this.types, ty, { paramName: (def) => this.typeParamNames.get(def) ?? "?" });
  }

  /** Filled where type parameters are defined. */
  readonly typeParamNames = new Map<DefId, string>();
}

export interface ModuleContext {
  readonly program: ProgramContext;
  readonly unit: ModuleUnit;
  readonly id: ModuleId;
  readonly name: string;
  readonly kind: HirModule["kind"];
  /** The function of the top-level statements; null for an extern module. */
  readonly init: FnContext | null;
  /** The values the module exports itself, by canonical symbol. */
  readonly exported: ReadonlySet<ts.Symbol>;
  /**
   * The module-level definitions in declaration order. A binding has its definition once
   * its type is known, so an item is a question that is asked when the module is complete.
   */
  readonly items: (() => readonly DefId[])[];
}

/** What `break` and `continue` can leave, innermost last. */
export interface JumpTarget {
  readonly kind: "loop" | "switch" | "label";
  readonly label: string | null;
}

export interface FnContextInit {
  readonly def: DefId;
  readonly role: HirFnRole;
  /** The context of the function around this one; null at module level. */
  readonly parent: FnContext | null;
  /** Whether `this` is that of the function around this one: an arrow function or a thunk. */
  readonly inheritsThis: boolean;
}

export interface LocalInfo {
  readonly name: string;
  readonly ty: TyId;
  readonly mutable: boolean;
  readonly origin: HirLocalOrigin;
  readonly span: Span;
}

export class FnContext {
  readonly program: ProgramContext;
  readonly def: DefId;
  readonly role: HirFnRole;
  readonly parent: FnContext | null;
  readonly inheritsThis: boolean;
  /** The type parameters in scope. Set when the function's own are defined. */
  typeScope: TypeScope | null;
  /** The declared or inferred result type and the `return` statements that wait for it. */
  readonly result = new ReturnSlot();
  /** The local that holds the receiver of a method. */
  receiver: LocalId | null = null;
  /** In a constructor, the instance that is being built; `classes.ts` owns it. */
  construction: Construction | null = null;
  private sink: HirStmt[] | null = null;
  private readonly jumps: JumpTarget[] = [];

  constructor(
    readonly module: ModuleContext,
    { def, role, parent, inheritsThis }: FnContextInit,
  ) {
    this.program = module.program;
    this.def = def;
    this.role = role;
    this.parent = parent;
    this.inheritsThis = inheritsThis;
    this.typeScope = parent?.typeScope ?? null;
  }

  get hir(): HirBuilder {
    return this.program.hir;
  }

  get types(): TypeInterner {
    return this.program.types;
  }

  get checker(): ts.TypeChecker {
    return this.program.checker;
  }

  get claims(): PredicateClaims {
    return this.program.claims;
  }

  /** The context whose `this` an expression here sees; null where there is none. */
  get thisContext(): FnContext | null {
    return this.inheritsThis ? (this.parent?.thisContext ?? null) : this;
  }

  // Positions and reports

  span(node: ts.Node): Span {
    return this.program.span(node);
  }

  error(code: DiagCode, at: ts.Node, message: string, extra?: DiagnosticExtra): void {
    this.program.error(code, at, message, extra);
  }

  /** Reports a construct the language does not have and stands in for its value. */
  unsupported(at: ts.Node, what: string, help?: string): HirExpr {
    this.error("MT2001", at, `${what} is not supported`, help === undefined ? undefined : { help });
    return this.hir.error(this.span(at));
  }

  /** Stands in for a value whose missing part has been reported. */
  poisoned(at: ts.Node): HirExpr {
    this.program.poisonedCount++;
    return this.hir.error(this.span(at));
  }

  // Types, with the type parameters of this function in scope

  /** The type the checker gives an expression at its position. */
  tsType(node: ts.Node): ts.Type {
    return this.checker.getTypeAtLocation(node);
  }

  lowerType(type: ts.Type, at: ts.Node, options: LowerOptions = { plainNumber: "inferred" }): TyId {
    return this.inScope((lowering) => lowering.lower(type, at, options));
  }

  /** An annotation. A plain `number` in it is reported. */
  lowerTypeNode(node: ts.TypeNode): TyId {
    return this.inScope((lowering) => lowering.lowerTypeNode(node));
  }

  /** For every other question to the type lowering. */
  inScope<R>(ask: (lowering: TypeLowering) => R): R {
    const { lowering } = this.program;
    return lowering.within(this.typeScope, () => ask(lowering));
  }

  // Statements

  emit(stmt: HirStmt): void {
    assert(this.sink !== null, "a statement is emitted while no block is open");
    this.sink.push(stmt);
  }

  /** The statements `build` emits, and its result. The block that was open stays as it was. */
  collect<R>(build: () => R): { readonly stmts: readonly HirStmt[]; readonly value: R } {
    const outer = this.sink;
    const stmts: HirStmt[] = [];
    this.sink = stmts;
    try {
      const value = build();
      return { stmts, value };
    } finally {
      this.sink = outer;
    }
  }

  block(span: Span, build: () => void): HirBlock {
    return this.hir.block(this.collect(build).stmts, span);
  }

  /** An expression that may need statements first: a `seq` of what `build` emits and its result, or the result alone. */
  sequence(span: Span, build: () => HirExpr): HirExpr {
    const { stmts, value } = this.collect(build);
    return stmts.length === 0 ? value : this.hir.expr("seq", { stmts, value }, value.ty, span);
  }

  // Locals

  /** A local of this function. `bindLocal` in `decls.ts` also gives it a name of the source. */
  local({ name, ty, mutable, origin, span }: LocalInfo): LocalId {
    return this.hir.local({ name, ty, mutable, origin, span, owner: this.def });
  }

  /** Stores a value in a new local and returns it; read it with `hir.localRef`. Emits a statement. */
  temp(value: HirExpr, name = "tmp"): LocalId {
    const local = this.local({ name, ty: value.ty, mutable: false, origin: "temp", span: value.span });
    this.emit(this.hir.let(local, value, value.span));
    return local;
  }

  // Jumps

  /** Runs `build` inside the statement `target` stands for. */
  withJumpTarget<R>(target: JumpTarget, build: () => R): R {
    this.jumps.push(target);
    try {
      return build();
    } finally {
      this.jumps.pop();
    }
  }

  /** The statement an unlabelled or labelled jump leaves. */
  jumpTarget(jump: "break" | "continue", label: string | null): JumpTarget | null {
    for (let i = this.jumps.length - 1; i >= 0; i--) {
      const target = this.jumps[i];
      if (target === undefined) continue;
      if (label !== null ? target.label === label : target.kind === "loop" || (jump === "break" && target.kind === "switch")) return target;
    }
    return null;
  }
}
