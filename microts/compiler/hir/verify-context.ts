// State and services shared by the parts of the HIR verifier.

import { unreachable } from "../support/assert.ts";
import type { DefId, LocalId, TyId } from "../support/ids.ts";
import { NO_SPAN, Span } from "../support/span.ts";
import type { FieldDef } from "../types/defs.ts";
import type { TypeInterner } from "../types/interner.ts";
import { printTy } from "../types/print.ts";
import type { HirDef, HirExpr, HirFnDef, HirLocal, HirModule, HirProgram, HirStmt } from "./nodes.ts";
import type { HirIssue, HirIssueSubject, HirRule, HirVerifyOptions } from "./verify-rules.ts";
import { TypeQuery } from "./verify-types.ts";

/** Where a function is: the definitions whose locals and type parameters its body may use. */
export interface FnScope {
  readonly fn: HirFnDef;
  /** The function and every lexically enclosing one. */
  readonly enclosing: ReadonlySet<DefId>;
  /** The single-file component the function is or belongs to. */
  readonly sfc: HirFnDef | null;
}

export class VerifyContext {
  readonly issues: HirIssue[] = [];
  readonly q: TypeQuery;

  constructor(
    readonly program: HirProgram,
    readonly types: TypeInterner,
    readonly options: HirVerifyOptions,
  ) {
    this.q = new TypeQuery(types);
  }

  // Reports

  report(rule: HirRule, subject: HirIssueSubject, span: Span, message: string): void {
    this.issues.push({ rule, message, span, subject });
  }

  /** Reports unless `ok`. `law` states what must hold; `found` is the type that breaks it. */
  def(def: HirDef, rule: HirRule, ok: boolean, law: string, found?: TyId): void {
    if (!ok) this.report(rule, { kind: "def", def: def.id }, def.span, this.sentence(def.name, law, found));
  }

  /** A module has no span of its own: the report points at the start of its file. */
  module(module: HirModule, rule: HirRule, ok: boolean, law: string): void {
    if (!ok) this.report(rule, { kind: "module", module: module.id }, Span.of(module.file, 0, 0), `module ${module.name}: ${law}`);
  }

  whole(rule: HirRule, ok: boolean, law: string): void {
    if (!ok) this.report(rule, { kind: "program" }, NO_SPAN, `program: ${law}`);
  }

  stmt(stmt: HirStmt, rule: HirRule, ok: boolean, law: string, found?: TyId): void {
    if (!ok) this.report(rule, { kind: "stmt", stmt }, stmt.span, this.sentence(stmt.kind, law, found));
  }

  expr(expr: HirExpr, rule: HirRule, ok: boolean, law: string, found?: TyId): void {
    if (!ok) this.report(rule, { kind: "expr", expr }, expr.span, this.sentence(expr.kind, law, found));
  }

  tyText(id: TyId): string {
    const paramName = (def: DefId): string => this.defAt(def)?.name ?? `?@${def}`;
    return printTy(this.types, id, { paramName });
  }

  private sentence(what: string, law: string, found: TyId | undefined): string {
    return `${what}: ${law}${found === undefined ? "" : `; the type is ${this.tyText(found)}`}`;
  }

  // Tables

  defAt(id: DefId): HirDef | null {
    return this.program.defs.has(id) ? this.program.defs.get(id) : null;
  }

  fnAt(id: DefId): HirFnDef | null {
    const def = this.defAt(id);
    return def?.kind === "fn" ? def : null;
  }

  localAt(id: LocalId): HirLocal | null {
    return this.program.locals.has(id) ? this.program.locals.get(id) : null;
  }

  scopeOf(fn: HirFnDef): FnScope {
    const enclosing = new Set<DefId>();
    let sfc: HirFnDef | null = null;
    for (let at: HirFnDef | null = fn; at !== null && !enclosing.has(at.id); at = at.parent === null ? null : this.fnAt(at.parent)) {
      enclosing.add(at.id);
      if (sfc === null && at.vue !== null) sfc = at;
    }
    return { fn, enclosing, sfc };
  }

  // Types

  /**
   * Reports what makes a type unusable in the scope and returns whether nothing does. A
   * type with an error is not usable and takes part in no further check.
   */
  usable(id: TyId, scope: ReadonlySet<DefId>, subject: HirIssueSubject, span: Span): boolean {
    const defect = this.q.defect(id);
    switch (defect) {
      case null:
        break;
      case "error":
        if (this.options.allowErrors !== true) this.report("type-error", subject, span, "the type contains an error and no diagnostic was reported");
        return false;
      case "mir-only":
        this.report("type-mir-only", subject, span, `the type ${this.tyText(id)} contains a kind that exists in MIR only`);
        return false;
      case "undefined-shape":
        this.report("type-undefined", subject, span, `the type ${this.tyText(id)} contains a shape that is reserved and not defined`);
        return false;
      default:
        return unreachable(defect, "type defect");
    }
    for (const param of this.q.params(id)) {
      const def = this.defAt(param);
      if (def?.kind === "typeParam" && scope.has(def.owner)) continue;
      this.report("type-param-scope", subject, span, `the type ${this.tyText(id)} uses a type parameter that is not in scope`);
      return false;
    }
    return true;
  }

  /** The type without defects that a declaration records; its defects are reported at the declaration. */
  isSound(id: TyId): boolean {
    return this.q.defect(id) === null;
  }

  /** The fields a value of the type has: those of the object type, or of the constraint of a type parameter. */
  fieldsOf(id: TyId): readonly FieldDef[] | null {
    return this.q.objectFields(this.constraintOf(id));
  }

  /** For a type parameter, the type its constraint ends in; any other type itself. */
  constraintOf(id: TyId): TyId {
    const seen = new Set<TyId>();
    let at = id;
    for (;;) {
      const ty = this.q.as(at, "param");
      if (ty === null || seen.has(at)) return at;
      seen.add(at);
      const def = this.defAt(ty.def);
      if (def?.kind !== "typeParam" || def.constraint === null) return at;
      at = def.constraint;
    }
  }

  // Deferred positions

  /** The result type of a `lambda` of a thunk definition; null for any other expression. */
  private thunkResult(expr: HirExpr): TyId | null {
    return expr.kind === "lambda" && this.fnAt(expr.def)?.role === "thunk" ? this.q.getterValue(expr.ty) : null;
  }

  /**
   * The type of the value a deferred position gives each time it is evaluated. Reports a
   * `value` that is no thunk, and gives null for it.
   */
  deferred(value: HirExpr, what: string): TyId | null {
    const result = this.thunkResult(value);
    this.expr(value, "deferred", result !== null, `${what} is evaluated apart from its parent, so it is a thunk`);
    return result;
  }

  /**
   * The same for a position whose node says when it is evaluated. A value that is evaluated
   * in place is no thunk, and its type is that of the position.
   */
  valueOf(value: HirExpr, deferred: boolean, what: string): TyId | null {
    if (deferred) return this.deferred(value, what);
    const inPlace = this.thunkResult(value) === null;
    this.expr(value, "deferred", inPlace, `${what} is evaluated once in place, so it is no thunk`);
    return inPlace ? value.ty : null;
  }

  // Signatures

  /** The types of the parameters and the result of a function, with its type parameters replaced. */
  signature(def: HirDef, typeArgs: readonly TyId[]): { readonly params: readonly TyId[]; readonly ret: TyId; readonly async: boolean } | null {
    switch (def.kind) {
      case "fn": {
        const mapping = bindTypeParams(def, typeArgs);
        const types = [...def.params.map((p) => this.localAt(p.local)?.ty ?? this.types.error), def.ret];
        if (!types.every((ty) => this.isSound(ty))) return null;
        const replaced = types.map((ty) => this.types.substitute(ty, mapping));
        return { params: replaced.slice(0, -1), ret: replaced[replaced.length - 1] ?? def.ret, async: def.async };
      }
      case "externFn":
        return { params: def.params.map((p) => p.ty), ret: def.ret, async: def.async };
      case "global":
      case "externGlobal":
      case "typeParam":
        return null;
      default:
        return unreachable(def, "HIR definition");
    }
  }
}

/** The replacement of each type parameter of a function that has an argument. */
export function bindTypeParams(fn: HirFnDef, typeArgs: readonly TyId[]): ReadonlyMap<DefId, TyId> {
  const mapping = new Map<DefId, TyId>();
  fn.typeParams.forEach((param, i) => {
    const arg = typeArgs[i];
    if (arg !== undefined) mapping.set(param, arg);
  });
  return mapping;
}
