// The copy of one function for the type arguments of one instance.

import { bug } from "../support/assert.ts";
import type { DefId, ExprId, LocalId, TyId } from "../support/ids.ts";
import type { Span } from "../support/span.ts";
import { Substitution } from "../types/substitute.ts";
import { type HirCallee, HirCloner, type HirExprDraft } from "../hir/clone.ts";
import type { HirExpr, HirFnDef, HirLocal, HirOptChainExpr, HirProgram, HirStmt } from "../hir/nodes.ts";
import type { TypeQuery } from "../hir/verify-types.ts";
import { absent, after, belowOuter } from "./instantiate-absence.ts";
import { concreteForm, displayed, type FormContext, type FormProblem, plainForm } from "./instantiate-forms.ts";

/** One function definition of the result. */
export interface Instance {
  readonly id: DefId;
  /** The generic definition. */
  readonly source: HirFnDef;
  /** The arguments for the type parameters of `source` itself. */
  readonly typeArgs: readonly TyId[];
  /** The instance that contains this lambda or thunk. */
  readonly parent: Instance | null;
  /** What every type parameter in scope stands for: those of `source` and of the functions around it. */
  readonly mapping: ReadonlyMap<DefId, TyId>;
  /** The reference that asked for the instance first; null for a root. */
  readonly reached: { readonly from: Instance; readonly span: Span } | null;
  /** The locals of the activation: original to copy. */
  readonly locals: Map<LocalId, LocalId>;
}

/** The tables and the work list an instance is built in. */
export interface InstanceHost {
  readonly program: HirProgram;
  readonly query: TypeQuery;
  /** The instance of a function, or the definition of an extern function. Null when it was rejected. */
  reach(def: DefId, typeArgs: readonly TyId[], from: Instance, span: Span): DefId | null;
  /** A module-level binding. */
  keep(def: DefId): DefId;
  addLocal(local: Omit<HirLocal, "id">): LocalId;
  nextExpr(): ExprId;
  /** Reports a program error found in an instance, once per expression of the source. */
  report(at: Instance, source: HirExpr, problem: FormProblem): void;
}

export class InstanceCloner extends HirCloner implements FormContext {
  readonly query: TypeQuery;
  private readonly substitution: Substitution;

  constructor(
    private readonly host: InstanceHost,
    private readonly instance: Instance,
  ) {
    super(host.query.types);
    this.query = host.query;
    this.substitution = new Substitution(this.types, instance.mapping);
  }

  copy(): HirFnDef {
    const { id, source, parent } = this.instance;
    // The host of the program calls functions by name, and no name denotes one instance.
    const exported = source.exported && source.typeParams.length === 0;
    return this.fn(source, { id, parent: parent?.id ?? null, typeParams: [], exported });
  }

  // References

  protected override ty(id: TyId): TyId {
    return this.substitution.ty(id);
  }

  protected override local(id: LocalId): LocalId {
    const local = this.host.program.locals.get(id);
    const owner = enclosing(this.instance, local.owner);
    const known = owner.locals.get(id);
    return known ?? this.addLocal(owner, local);
  }

  /** The functions around the instance are built first, so a captured local has its copy and the types in scope here are those of the owner. */
  private addLocal(owner: Instance, local: HirLocal, origin = local.origin): LocalId {
    const { name, mutable, span } = local;
    const copy = this.host.addLocal({ name, ty: this.ty(local.ty), mutable, owner: owner.id, origin, span });
    owner.locals.set(local.id, copy);
    return copy;
  }

  protected override global(id: DefId): DefId {
    return this.host.keep(id);
  }

  protected override callee(def: DefId, typeArgs: readonly TyId[], source: HirExpr): HirCallee | null {
    const target = this.host.reach(def, typeArgs, this.instance, source.span);
    return target === null ? null : { def: target, typeArgs: [] };
  }

  protected override nextId(): ExprId {
    return this.host.nextExpr();
  }

  // Forms

  protected override node(draft: HirExprDraft, source: HirExpr): HirExpr {
    return this.instance.mapping.size > 0 ? concreteForm(this, draft, source) : plainForm(this, draft, source);
  }

  protected override stmt(stmt: HirStmt): HirStmt {
    const copy = super.stmt(stmt);
    if (copy.kind !== "throw" || stmt.kind !== "throw" || this.instance.mapping.size === 0) return copy;
    return { ...copy, value: displayed(this, copy.value, stmt.value) };
  }

  protected override optChain(expr: HirOptChainExpr): HirExpr {
    const { span } = expr;
    const base = this.expr(expr.base);
    const declared = this.host.program.locals.get(expr.binder);
    const held = this.ty(declared.ty);
    // The base holds nothing but absent values: the rest of the chain is never evaluated.
    if (held === this.types.never || this.query.presentPart(base.ty) === this.types.never && !this.query.is(base.ty, "option")) return after(this, [base], absent(this, this.ty(expr.ty), span));
    return belowOuter(this, base, held, (last) => this.lastLink(expr, last, declared, held), span);
  }

  /** The chain over the one option of `base` whose inner type is that of the binder. */
  private lastLink({ kind, span, binder: original, body: rest }: HirOptChainExpr, base: HirExpr, declared: HirLocal, held: TyId): HirExpr {
    const present = this.query.as(base.ty, "option")?.inner ?? held;
    if (present === held) {
      const binder = this.local(original);
      const body = this.expr(rest);
      return this.issue({ kind, ty: this.chained(body.ty), span, base, binder, body });
    }
    // The binder has the type `T` for an argument that contains `undefined`, and the value
    // of a chain that goes on is present: the binder is a local initialised from it.
    const binder = this.binder(present, declared.span, declared.name);
    const local = this.addLocal(this.instance, declared, "temp");
    const value = this.issue({ kind: "local", ty: present, span, local: binder });
    const init = concreteForm(this, { kind: "coerce", ty: held, span, how: "some", value }, rest);
    const last = this.expr(rest);
    const body = this.issue({ kind: "seq", ty: last.ty, span, stmts: [{ kind: "let", local, init, span }], value: last });
    return this.issue({ kind, ty: this.chained(body.ty), span, base, binder, body });
  }

  private chained(body: TyId): TyId {
    return body === this.types.error ? body : this.types.option(body);
  }

  binder(ty: TyId, span: Span, name = "present"): LocalId {
    return this.host.addLocal({ name, ty, mutable: false, owner: this.instance.id, origin: "binder", span });
  }

  override issue(draft: HirExprDraft): HirExpr {
    return super.issue(draft);
  }

  constraint(param: DefId): TyId | null {
    const def = this.host.program.defs.get(param);
    return def.kind !== "typeParam" || def.constraint === null ? null : this.ty(def.constraint);
  }

  reject(source: HirExpr, problem: FormProblem): HirExpr {
    this.host.report(this.instance, source, problem);
    return this.rejected(source);
  }
}

/** The instance of `def` that `instance` is, or is nested in. */
export function enclosing(instance: Instance, def: DefId): Instance {
  for (let at: Instance | null = instance; at !== null; at = at.parent) if (at.source.id === def) return at;
  return bug(`${instance.source.name} is not nested in definition ${def}`);
}
