/**
 * The state of one function under construction: what every source variable is, where
 * `break`, `continue` and `return` go, and the MIR builder of the body.
 *
 * The locals created here have no mutability: `settle.ts` derives it from the finished
 * bodies. A temporary lives to the end of the block that is open when it is made, so the
 * temporary that roots the place of a binding alias lives as long as the alias.
 */

import type { StorageName } from "../analysis/alias-facts.ts";
import type { StaticTarget } from "../analysis/closure-facts.ts";
import type { HirExpr, HirStmt } from "../hir/nodes.ts";
import { op, rv } from "../mir/construct.ts";
import type { FnBuilder } from "../mir/fn-builder.ts";
import type { MirStmt, Operand, Place, PlaceBase, Rvalue } from "../mir/nodes.ts";
import { bug, unreachable } from "../support/assert.ts";
import type { DefId, LabelId, LocalId, MirLocalId, TyId } from "../support/ids.ts";
import { type BoundFn, target, type Target, type VarBinding } from "./binding.ts";
import type { ResultAbi } from "./result.ts";
import type { Shared } from "./shared.ts";
import { unsupported } from "./unsupported.ts";

/** A statement `break` or `continue` can name. */
export interface JumpTarget {
  /** The labels of the source in front of the statement. */
  readonly names: readonly string[];
  /** Where `break` goes. */
  readonly break: LabelId;
  /** Where `continue` goes; null for a `switch` and a labelled block. */
  readonly continue: LabelId | null;
  /** Whether a `break` without a label means this statement: a loop or a `switch`. */
  readonly unlabelled: boolean;
}

/** What `return` does. */
export type ReturnTarget =
  /** Leaves the MIR function with a result of its convention. */
  | { readonly kind: "function"; readonly result: ResultAbi }
  /** An expanded inline lambda: stores the value in `into` (null: the value is not used) and leaves the block. */
  | { readonly kind: "inline"; readonly into: Place | null; readonly label: LabelId };

/** The statements of one scope of the source. */
interface Scope {
  readonly locals: ReadonlySet<LocalId>;
  /** What is written in front of them. */
  readonly first: MirStmt[];
}

export class FnCx {
  private readonly variables = new Map<LocalId, VarBinding>();
  /** What the reference locals made by `alias` name. */
  private readonly origins = new Map<MirLocalId, Target>();
  /** Locals with one value from their declaration on: temporaries, and source variables that nothing assigns. */
  private readonly fixed = new Set<MirLocalId>();
  /** Locals a source variable stands for or names a part of. */
  private readonly named = new Set<MirLocalId>();
  /** The scopes of the source around the statement that is lowered. */
  private readonly scopes: Scope[] = [];
  private readonly early = new Map<LocalId, Place>();
  private readonly leftOut = new Set<HirStmt | HirExpr>();
  private jumps: readonly JumpTarget[] = [];
  private returns: ReturnTarget;

  constructor(
    readonly shared: Shared,
    readonly f: FnBuilder,
    result: ResultAbi,
  ) {
    this.returns = { kind: "function", result };
  }

  // Types

  /** The MIR type of the value of an expression. */
  ty(expr: HirExpr): TyId {
    return this.shared.tys.expr(expr);
  }

  // Variables

  /** Gives a source variable its meaning. An inline lambda expanded twice binds its variables twice. */
  bind(local: LocalId, binding: VarBinding): void {
    this.variables.set(local, binding);
    if (binding.kind === "operand") {
      if (binding.operand.kind !== "const") this.name(binding.operand.place);
    } else if (binding.kind !== "static") this.name((binding.kind === "optional" ? binding.payload : binding).base);
  }

  private name({ base }: Place): void {
    if (base.kind === "local") this.named.add(base.local);
  }

  /** Whether the place is in a temporary that no variable of the source leads to, so that no code of the source can write it. */
  isUnnamed({ base }: Place): boolean {
    return base.kind === "local" && !this.named.has(base.local);
  }

  /** As `bind`, for a parameter or a local that was made for the variable. */
  bindOwn(local: LocalId, binding: VarBinding): void {
    this.bind(local, binding);
    const own = binding.kind === "target" && binding.steps.length === 0 ? wholeLocal(binding.base) : null;
    if (own !== null && !this.shared.program.locals.get(local).mutable && this.f.fn.locals.get(own).binding === "value") this.fixed.add(own);
  }

  /** Declares the MIR local of a source variable that owns its value; null for one without a value yet. */
  declare(local: LocalId, value: Rvalue | null): void {
    const { tys, program } = this.shared;
    this.bindOwn(local, target(this.f.local(this.f.let(tys.local(local), value, program.locals.get(local).name))));
  }

  /** What a source variable is. A promoted variable is its cell in every function. */
  lookup(local: LocalId): VarBinding {
    return this.tryLookup(local) ?? this.declareEarly(local);
  }

  /**
   * Lowers the statements that declare `locals`. A lambda can be called before the
   * declaration of a variable it captures has run (`f(); const base = 1; function f() { … base … }`),
   * and every call of it passes the variable. Such a variable is declared in front of the
   * statements with the default of its type, and its declaration becomes an assignment.
   */
  withScope(locals: readonly LocalId[], lower: () => void): void {
    // The statements of an inline lambda are lowered once per expansion, with new locals each time.
    for (const local of locals) {
      this.variables.delete(local);
      this.early.delete(local);
    }
    const scope: Scope = { locals: new Set(locals), first: [] };
    this.scopes.push(scope);
    const { stmts } = this.f.collect(lower);
    this.scopes.pop();
    for (const stmt of scope.first) this.f.push(stmt);
    for (const stmt of stmts) this.f.push(stmt);
  }

  private declareEarly(local: LocalId): VarBinding {
    const { program, alias, tys, types } = this.shared;
    const { name, span } = program.locals.get(local);
    const scope = this.scopes.findLast(({ locals }) => locals.has(local)) ?? bug(`the variable "${name}" is used in "${this.f.fn.name}", which does not declare it`);
    const ty = tys.local(local);
    const isOption = types.get(ty).kind === "option";
    if (alias.local(local).kind === "alias" || (!isOption && !tys.facts.defaultable(ty))) return unsupported(`a call of a function before the variable "${name}" it uses is declared, where the variable has no value to start with`, span);
    const own = this.f.newLocal(name, ty, { span });
    scope.first.push({ kind: "let", local: own, value: isOption ? rv.use(op.none(ty)) : rv.rt("val.default", [], ty), span });
    const binding = target(this.f.local(own));
    this.bind(local, binding);
    this.early.set(local, binding.base);
    return binding;
  }

  /** The place of a variable that is declared before its statement; null for every other one. */
  earlyPlace(local: LocalId): Place | null {
    return this.early.get(local) ?? null;
  }

  // Code that never runs

  leaveOut(codes: Iterable<HirStmt | HirExpr>): void {
    for (const code of codes) this.leftOut.add(code);
  }

  isLeftOut(code: HirStmt | HirExpr): boolean {
    return this.leftOut.has(code);
  }

  /** Null for a variable whose declaration the lowering has not reached. */
  tryLookup(local: LocalId): VarBinding | null {
    const known = this.variables.get(local);
    if (known !== undefined) return known;
    if (!this.shared.closures.isPromoted(local)) return null;
    const binding = target(this.shared.state.promoted(this.f, local));
    this.variables.set(local, binding);
    return binding;
  }

  // Function values without a run-time form

  /** A definition with the variables its code uses, as they are bound here. */
  boundFn(def: DefId): BoundFn {
    const { program, closures } = this.shared;
    const fn = program.defs.get(def);
    if (fn.kind !== "fn" || (fn.role !== "lambda" && fn.role !== "thunk")) return { kind: "function", def };
    const captures = closures.lambda(def).captures.filter(({ local }) => !closures.isPromoted(local));
    return { kind: "lambda", def, captures: captures.map(({ local }) => ({ local, binding: this.lookup(local) })) };
  }

  /**
   * The function a static value is in this instance. Null for a parameter that holds a
   * value of its closure class here: this is the instance for a dynamic value.
   */
  resolve(value: StaticTarget): BoundFn | null {
    switch (value.kind) {
      case "function":
      case "lambda":
        return this.boundFn(value.def);
      case "param": {
        const binding = this.lookup(value.param);
        return binding.kind === "static" ? binding.fn : null;
      }
      default:
        return unreachable(value, "static function value");
    }
  }

  // Temporaries

  /** A local that holds the result of `value`, as an operand. */
  temp(ty: TyId, value: Rvalue, name = ""): Operand {
    const local = this.f.let(ty, value, name);
    this.fixed.add(local);
    return this.f.read(local);
  }

  /**
   * The value the operand has now, for a use after code that can write the place it reads.
   * An aggregate stays in its place: the alias analysis has shown that the program cannot
   * tell the object from the place.
   */
  keep(operand: Operand): Operand {
    if (operand.kind === "const") return operand;
    const { ty } = operand.place;
    return this.isFixed(operand.place) || this.shared.tys.isAggregate(ty) ? operand : this.temp(ty, { kind: "use", value: operand });
  }

  /** A local without a value; the caller assigns it on every path before it is read. */
  slot(ty: TyId, name = ""): Place {
    return this.f.local(this.f.let(ty, null, name));
  }

  /**
   * The operand in the form an index, a key or a presence flag has inside a place: a
   * constant or a whole local whose value does not change while the place is in use.
   */
  atom(operand: Operand, name = ""): Operand {
    if (operand.kind === "const" || this.isFixed(operand.place)) return operand;
    return this.temp(operand.place.ty, { kind: "use", value: operand }, name);
  }

  private isFixed(place: Place): boolean {
    const local = wholeLocal(place);
    return local !== null && this.fixed.has(local);
  }

  /**
   * Whether the place is a local that has one object as long as it lives: a value that is
   * never assigned, or a reference local that an alias of the source declared.
   */
  holdsObject(place: Place): boolean {
    const local = wholeLocal(place);
    return local !== null && (this.fixed.has(local) || this.origins.has(local));
  }

  // Aliases

  /**
   * Declares a reference local for a place. The place is remembered: a function that
   * returns the local returns the indices of that place.
   */
  alias(to: Place, written: boolean, name: string): Target {
    const local = this.f.letRef(written ? "mut" : "ref", to, name);
    this.recordAlias(local, target(to));
    return target(this.f.local(local));
  }

  /** Says what a reference local names, for one that another statement declares, such as the item of a loop. */
  recordAlias(local: MirLocalId, to: Target): void {
    this.origins.set(local, to);
    this.named.add(local);
    this.name(to.base);
  }

  /** The place a reference local names; null when it is a parameter or a local without a record. */
  aliasOf(local: MirLocalId): Target | null {
    return this.origins.get(local) ?? null;
  }

  /**
   * Whether an array below one base can be around a location below the other one, because a
   * caller passed part of an array this function also reaches by another name.
   */
  sharesArray(a: PlaceBase, b: PlaceBase): boolean {
    const others = this.namesOf(b);
    return this.namesOf(a).some((first) => others.some((second) => this.shared.alias.sharesArray(first, second)));
  }

  /** The source variables whose objects are below the base: several for the environment of a closure. */
  private namesOf(base: PlaceBase): readonly StorageName[] {
    if (base.kind === "cell") {
      const name = this.shared.state.nameOf(base.cell);
      return name === null ? [] : [name];
    }
    if (base.kind !== "local") return [];
    return [...this.variables].flatMap(([local, binding]): StorageName[] => {
      const place = binding.kind === "operand" ? (binding.operand.kind === "const" ? null : binding.operand.place) : binding.kind === "static" ? null : (binding.kind === "optional" ? binding.payload : binding).base;
      return place?.base.kind === "local" && place.base.local === base.local ? [{ kind: "local", local }] : [];
    });
  }

  // Jumps

  /** Lowers the body of a statement that `break` or `continue` can leave. */
  withJump<T>(jump: JumpTarget, body: () => T): T {
    const outer = this.jumps;
    this.jumps = [jump, ...outer];
    const result = body();
    this.jumps = outer;
    return result;
  }

  breakLabel(name: string | null): LabelId {
    const found = this.jumps.find((jump) => (name === null ? jump.unlabelled : jump.names.includes(name)));
    return found?.break ?? bug(`no statement for "break${name === null ? "" : ` ${name}`}"`);
  }

  continueLabel(name: string | null): LabelId {
    const found = this.jumps.find((jump) => jump.continue !== null && (name === null || jump.names.includes(name)));
    return found?.continue ?? bug(`no loop for "continue${name === null ? "" : ` ${name}`}"`);
  }

  get returnTarget(): ReturnTarget {
    return this.returns;
  }

  /** Lowers the body of an inline lambda. A jump in it never leaves the lambda. */
  withReturn<T>(to: ReturnTarget, body: () => T): T {
    const { returns, jumps } = this;
    this.returns = to;
    this.jumps = [];
    const result = body();
    this.returns = returns;
    this.jumps = jumps;
    return result;
  }
}

function wholeLocal({ base, proj }: Place): MirLocalId | null {
  return base.kind === "local" && proj.length === 0 ? base.local : null;
}
