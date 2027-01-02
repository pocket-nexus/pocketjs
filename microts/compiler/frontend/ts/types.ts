// Lowering of TypeScript types to interned types.
//
// A type is lowered from its form (types-form.ts). Structural types are built bottom-up.
// A class and a recursive object type (types-recursion.ts) get their id from the declaration
// first; the fields are lowered from a work list after the type that mentions it is complete,
// so a structural type never waits for itself through a nominal one.
//
// The type of a field without an annotation is that of its initialiser, and lowering that
// can ask for the fields of the class around it. The interner then completes the shape on
// the spot; the field whose type is being found has none, and is reported (MT2009).
//
// A type without a representation is `types.error`; a type that contains one keeps the
// rest of its structure. A literal type is the enum of its one value wherever it occurs:
// the lowering of a type does not depend on its position, and a discriminant therefore
// has one type inside and outside its union. The expression frontend gives the value of
// an inferred literal, as in `const s = "a"`, its wider type.
import ts from "typescript";
import type { Session } from "../../driver/session.ts";
import { bug, unreachable } from "../../support/assert.ts";
import type { DefId, ShapeId, TyId } from "../../support/ids.ts";
import type { Span } from "../../support/span.ts";
import type { TsProgram } from "../../syntax/program.ts";
import { resolveAlias } from "../../syntax/ts-util.ts";
import type { WellKnownSymbols } from "../../syntax/wellknown.ts";
import { withAbsences } from "../../types/absence.ts";
import type { FieldDef } from "../../types/defs.ts";
import type { TypeInterner } from "../../types/interner.ts";
import { compareLiterals, type LiteralValue } from "../../types/keys.ts";
import { isNumeric } from "../../types/ty.ts";
import { TypeForms } from "./types-describe.ts";
import { type FieldForm, type ObjectForm, type ParamForm, type Problem, problem, samePresentType, type TypeEnv, type TypeForm, typeText } from "./types-form.ts";
import { discriminantOf, isLiteralField, joinLiterals, literalsOf } from "./types-literal.ts";
import { signatureForm } from "./types-object.ts";
import { SourceOrder } from "./types-order.ts";
import { type NominalIdentity, RecursionQuery } from "./types-recursion.ts";
import { addAliasName, argumentNode, type LoweredSignature, type LowerOptions, type NumericClass, type TypeDeclaration } from "./types-request.ts";
import type { FieldInference, TypeScope } from "./types-scope.ts";
import { repeatedTag, unionProblem } from "./types-union.ts";
import { type Entry, hasPlainNumber, type Part, TypeReporter } from "./types-report.ts";

export type { LoweredSignature, LowerOptions, NumericClass, TypeDeclaration } from "./types-request.ts";
export type { FieldInference, TypeScope } from "./types-scope.ts";

/** The fields of a nominal shape that are still to be lowered. */
interface PendingShape {
  readonly shape: ShapeId;
  readonly form: ObjectForm;
  readonly symbol: ts.Symbol;
  /** The `parts` of the shape's entry. */
  readonly parts: Part[];
  /** The shape whose fields mention this one. */
  readonly parent: PendingShape | null;
  /** The type parameters the fields can mention. */
  readonly scopes: TypeScope[];
}

/**
 * The depth of types that are identified by their structure, such as arrays of arrays. A type
 * that reaches it is reported as one that grows without end (MT1042); the bound is far above
 * what a source nests and below what the recursion of the lowering has stack for.
 */
export const MAX_NESTING = 200;
/**
 * The instances of one generic declaration where each is met in the fields of the one before.
 * Only a declaration that contains itself counts. With larger arguments in each instance it has
 * no last one, and is reported when it reaches the bound (MT1042).
 */
export const MAX_INSTANCES = 50;

export class TypeLowering {
  private readonly env: TypeEnv;
  private readonly forms: TypeForms;
  private readonly recursion: RecursionQuery;
  private readonly reporter: TypeReporter;
  private readonly order: SourceOrder;
  private readonly outermost: TypeScope = { params: new Map(), outer: null, entries: new Map() };
  /** Innermost scope last. */
  private scopes: TypeScope[] = [this.outermost];
  /** Structural types whose parts are being lowered. */
  private active = new Set<ts.Type>();
  private pending: PendingShape[] = [];
  private current: PendingShape | null = null;
  /** The parts of the nominal entries whose fields are not lowered yet, also those of a suspended request. */
  private readonly unfinished = new Set<readonly Part[]>();
  /** Set when a type expands without end: the rest of the running request is not lowered. */
  private abandoned = false;
  /** How often a type parameter outside its scope was met. A type that contains one is not kept: it is valid in another scope. */
  private unbound = 0;

  constructor(
    session: Session,
    program: TsProgram,
    known: WellKnownSymbols,
    types: TypeInterner,
    private readonly inferField: FieldInference | null = null,
  ) {
    this.env = { program, checker: program.checker, known, types };
    this.forms = new TypeForms(this.env);
    this.recursion = new RecursionQuery(this.forms);
    this.reporter = new TypeReporter(session, program, () => this.unfinished.size === 0);
    this.order = new SourceOrder(this.env);
  }

  /** The type of something used at `at`, where problems of the type are reported. */
  lower(type: ts.Type, at: ts.Node, options: LowerOptions = {}): TyId {
    return this.lowerWritten(type, undefined, at, options);
  }

  lowerTypeNode(node: ts.TypeNode, options: LowerOptions = {}): TyId {
    return this.lowerWritten(this.env.checker.getTypeFromTypeNode(node), node, node, options);
  }

  /** The type an interface, alias, class or enum declares. Its own type parameters must be in scope. */
  lowerDeclaredTypeOf(declared: ts.Symbol | TypeDeclaration): TyId {
    const { checker } = this.env;
    if ("escapedName" in declared) {
      const symbol = resolveAlias(declared, checker);
      const declaration = symbol.declarations?.[0] ?? bug(`the type ${symbol.name} has no declaration`);
      return this.lower(checker.getDeclaredTypeOfSymbol(symbol), ts.getNameOfDeclaration(declaration) ?? declaration);
    }
    const type = checker.getTypeAtLocation(declared);
    // At a class expression the checker gives the type of the constructor.
    const symbol = ts.isClassExpression(declared) ? type.getSymbol() : undefined;
    return this.lower(symbol === undefined ? type : checker.getDeclaredTypeOfSymbol(symbol), declared.name ?? declared);
  }

  /**
   * The type of a declaration without annotation, when the checker's type says it all: null
   * for a type that contains a plain `number` nobody declared, or that has no representation.
   * Nothing is reported.
   */
  lowerDecided(type: ts.Type): TyId | null {
    const entry = this.entryOf(type);
    return this.reporter.isDecided(entry) ? entry.ty : null;
  }

  /** The type parameters of a generic signature must be in scope. */
  lowerSignature(signature: ts.Signature, at: ts.Node, options: LowerOptions = {}): LoweredSignature {
    const { checker, types, program } = this.env;
    const form = signatureForm(signature, this.env);
    // `own`: whether the annotation denotes this type. In an instance of a generic
    // signature it does not, and the author of the signature's use is asked instead.
    // `node`: where `type` itself is written, which can be a part of the annotation.
    const written = (type: ts.Type, annotation: ts.TypeNode | undefined, own: boolean, node: ts.TypeNode | undefined): TyId =>
      annotation !== undefined && own && program.isApplicationFile(annotation.getSourceFile())
        ? this.lowerWritten(type, node, annotation, options)
        : this.lowerWritten(type, own ? node : undefined, at, { plainNumber: "inferred" });
    const params = form.params.map((param, position) => {
      // The elements of a rest tuple have no declaration of their own.
      const declaration = form.params.length === signature.parameters.length ? signature.parameters[position]?.valueDeclaration : undefined;
      const annotation = declaration !== undefined && ts.isParameter(declaration) ? declaration.type : undefined;
      const own = annotation !== undefined && samePresentType(checker.getTypeFromTypeNode(annotation), param.type, checker);
      return this.paramType(param, written(param.type, annotation, own, annotation));
    });
    const annotation = signature.getDeclaration()?.type;
    const own = annotation !== undefined && checker.getTypeFromTypeNode(annotation) === signature.getReturnType();
    const ret = written(form.ret, annotation, own, form.async ? argumentNode(annotation, form.ret, checker) : annotation);
    return { params, ret, async: form.async };
  }

  /** Inside `fn`, each type parameter of `params` lowers to `param(def)`. Scopes nest. */
  withTypeParams<R>(params: ReadonlyMap<ts.Symbol, DefId>, fn: () => R): R {
    for (const [symbol, def] of params) {
      const outer = this.defOf(symbol);
      if (outer !== undefined && outer !== def) bug(`the type parameter ${symbol.name} has two definitions`);
    }
    const depth = this.scopes.length;
    this.scopes.push({ params, outer: this.scopes[depth - 1] ?? null, entries: new Map() });
    try {
      return fn();
    } finally {
      this.scopes.length = depth;
    }
  }

  /** A scope inside `outer`, or inside no generic function. */
  openScope(params: ReadonlyMap<ts.Symbol, DefId>, outer: TypeScope | null): TypeScope {
    return { params, outer, entries: new Map() };
  }

  /**
   * Inside `fn`, exactly the type parameters of `scope` and of the scopes around it are
   * known, whatever is in scope at the call. A class lowers to one set of parameters per
   * method, and the body of one method can ask for the signature of another.
   */
  within<R>(scope: TypeScope | null, fn: () => R): R {
    const before = this.scopes;
    const chain: TypeScope[] = [];
    for (let at = scope; at !== null; at = at.outer) chain.push(at);
    this.scopes = [this.outermost, ...chain.reverse()];
    try {
      return fn();
    } finally {
      this.scopes = before;
    }
  }

  /**
   * The number type of an expression whose checker type is `type`. Null for other types,
   * and for sets of several number literals and members of an enum: `lower` gives their type.
   * A union of one number type with literals or `number` is that number type.
   */
  numericClass(type: ts.Type): NumericClass | null {
    if (type.isNumberLiteral()) {
      return (type.flags & ts.TypeFlags.EnumLiteral) === 0 ? { kind: "literal", value: type.value } : null;
    }
    const form = this.forms.of(type);
    if (form.kind === "number") return { kind: "plain" };
    if (form.kind === "same") return this.numericClass(form.as);
    if (form.kind !== "leaf" && form.kind !== "newtype") return null;
    const { ty } = this.entryOf(type);
    return this.isNumber(ty) ? { kind: "branded", ty } : null;
  }

  private paramType({ defaulted, rest }: ParamForm, ty: TyId): TyId {
    const { types } = this.env;
    if (rest) return types.array(ty);
    return defaulted ? types.option(ty) : ty;
  }

  private isNumber(ty: TyId): boolean {
    const { types } = this.env;
    const def = types.get(ty);
    if (def.kind !== "newtype") return isNumeric(def);
    const { unit, base } = types.newtype(def.def);
    // A colour and a style are stored as integers and have no arithmetic.
    return unit !== "color" && unit !== "style" && this.isNumber(base);
  }

  private lowerWritten(type: ts.Type, node: ts.TypeNode | undefined, at: ts.Node, options: LowerOptions): TyId {
    const entry = this.entryOf(type);
    if (node !== undefined) addAliasName(this.env, node, entry.ty);
    this.reporter.report(entry, at, options.plainNumber !== "inferred");
    return entry.ty;
  }

  /** A complete entry: every shape it reaches is defined. */
  private entryOf(type: ts.Type): Entry {
    try {
      const entry = this.visit(type);
      this.definePending();
      return entry;
    } finally {
      this.active.clear();
      this.pending.length = 0;
      this.current = null;
      this.abandoned = false;
    }
  }

  private definePending(): void {
    const { types } = this.env;
    // Last in, first out: an endless chain of instances reaches its limit before it branches.
    for (let next = this.pending.pop(); next !== undefined; next = this.pending.pop()) {
      this.current = next;
      const { shape, form, parts } = next;
      if (!types.isShapeDefined(shape)) {
        const fields = this.lowerFields(form, parts);
        if (!types.isShapeDefined(shape)) types.defineShape(shape, fields);
      }
      this.unfinished.delete(parts);
    }
  }

  /** Defines a shape whose turn in the work list has not come, or whose fields are being lowered. */
  private complete(pending: PendingShape): void {
    this.suspended(() => {
      const { scopes } = this;
      this.scopes = pending.scopes;
      this.pending = [pending];
      try {
        this.definePending();
      } finally {
        this.scopes = scopes;
      }
    });
  }

  private visit(type: ts.Type): Entry {
    for (const { entries } of this.scopes) {
      const known = entries.get(type);
      if (known !== undefined) return known;
    }
    if (this.abandoned) return this.failed(null);
    if (this.active.has(type)) {
      return this.failed(
        problem("MT1035", type, `${typeText(type, this.env)} contains itself and has no interface or object type alias`, {
          help: "declare the repeating object as an interface",
        }).problem,
      );
    }
    if (this.active.size >= MAX_NESTING) return this.abandon(type);
    const found = this.forms.of(type);
    const form = found.kind === "object" ? { ...found, fields: this.order.fields(type, found.fields) } : found;
    const identity = form.kind === "object" ? this.recursion.nominal(type, form) : null;
    const { unbound } = this;
    this.active.add(type);
    const entry = form.kind === "object" && identity !== null ? this.visitNominal(type, form, identity) : this.build(type, form);
    this.active.delete(type);
    if (!this.abandoned && this.unbound === unbound) this.keep(type, entry);
    return entry;
  }

  private keep(type: ts.Type, entry: Entry): void {
    const scope = entry.usesParams ? this.scopes[this.scopes.length - 1] : this.outermost;
    scope?.entries.set(type, entry);
  }

  private visitNominal(type: ts.Type, form: ObjectForm, { decl, args }: NominalIdentity): Entry {
    const { types } = this.env;
    let instances = 0;
    for (let parent = this.current; parent !== null; parent = parent.parent) if (parent.symbol === decl.symbol) instances++;
    if (instances >= MAX_INSTANCES) return this.abandon(type);
    const own = args.map((arg) => this.visit(arg));
    // An argument is a part of the type even where no field uses it.
    const parts = own.map((entry): Part => ({ entry, field: null, owner: null }));
    this.unfinished.add(parts);
    const rest = { form, symbol: decl.symbol, parts, parent: this.current, scopes: [...this.scopes] };
    const shape: ShapeId = types.reserveShape({ kind: decl.kind, name: decl.name, span: this.declSpan(decl.node), args: own.map((arg) => arg.ty) }, () =>
      this.complete({ shape, ...rest }),
    );
    this.pending.push({ shape, ...rest });
    return {
      ty: types.object(shape),
      problem: null,
      plainNumber: false,
      parts,
      usesParams: own.some((arg) => arg.usesParams),
    };
  }

  private build(type: ts.Type, form: TypeForm): Entry {
    const { types } = this.env;
    switch (form.kind) {
      case "leaf":
        return entryFor(form.ty);
      case "number":
        return { ...entryFor(types.f64), plainNumber: true };
      case "param": {
        const def = this.defOf(form.symbol);
        if (def === undefined) return this.unboundParameter(type);
        return { ...entryFor(types.param(def)), usesParams: true };
      }
      case "same":
        return this.compose([form.as], ([as]) => as ?? types.error);
      case "array":
        return this.compose([form.elem], ([elem]) => types.array(elem ?? types.error));
      case "tuple":
        return this.compose(form.elems, (elems) => types.tuple(joinLiterals(types, this.order, elems)));
      case "option":
        return this.compose([form.inner], ([inner]) => withAbsences(types, inner ?? types.error, form.absences));
      case "enum":
        return entryFor(types.enumOf(types.internEnum(this.order.literals(form.values), form.name ?? undefined)));
      case "newtype": {
        const base = this.visit(form.base);
        const ty = types.newtypeOf(types.internNewtype(form.name, base.ty));
        return { ...entryFor(ty), parts: [{ entry: base, field: null, owner: form.baseNode }], usesParams: base.usesParams };
      }
      case "cap": {
        const { inner, capacity } = form;
        if (inner === "string") return entryFor(types.cap(types.str, capacity));
        return this.compose([inner], ([ty]) => types.cap(ty ?? types.error, capacity));
      }
      case "fn":
        return this.compose([...form.params.map((param) => param.type), form.ret], (all) => {
          const params = form.params.map((param, i) => this.paramType(param, itemAt(all, i)));
          return types.fn(params, itemAt(all, form.params.length), form.async);
        });
      case "cell":
        return this.compose([form.inner], ([inner]) => types.cell(inner ?? types.error, form.access, form.flavor));
      case "task":
        return this.compose([form.result], ([result]) => types.task(result ?? types.error));
      case "object":
        return this.buildShape(form);
      case "union":
        return this.buildUnion(form.type, form.members, form.name);
      case "problem":
        return this.failed(form.problem);
      default:
        return unreachable(form, "type form");
    }
  }

  private buildShape(form: ObjectForm): Entry {
    const { types } = this.env;
    const parts: Part[] = [];
    const fields = this.lowerFields(form, parts);
    const shape = types.internShape(fields, {
      ...(form.name !== null ? { name: form.name } : {}),
      ...(form.decl !== null ? { origin: this.declSpan(form.decl.node) } : {}),
    });
    return { ...entryFor(types.object(shape)), parts, usesParams: parts.some((part) => part.entry.usesParams) };
  }

  private lowerFields(form: ObjectForm, parts: Part[]): FieldDef[] {
    return form.fields.map((field) => {
      const entry = this.inferredField(field) ?? this.visit(field.type);
      if (field.annotation !== undefined) addAliasName(this.env, field.annotation, entry.ty);
      parts.push({ entry, field, owner: field.owner });
      // The interner drops the `undefined` an optional property adds to its type.
      return { name: field.name, ty: entry.ty, optional: field.optional, readonly: field.readonly };
    });
  }

  private inferredField({ declaration, type }: FieldForm): Entry | null {
    if (this.inferField === null || declaration === null || !ts.isPropertyDeclaration(declaration)) return null;
    if (declaration.type !== undefined || declaration.initializer === undefined) return null;
    if (!this.env.program.isApplicationFile(declaration.getSourceFile()) || isLiteralField(declaration, type)) return null;
    const ofLiteral = type.isLiteral() || (type.flags & ts.TypeFlags.BooleanLiteral) !== 0;
    if (!ofLiteral && !hasPlainNumber(this.visit(type))) return null;
    const { inferField } = this;
    return entryFor(this.suspended(() => inferField(declaration)));
  }

  private isStored(field: FieldForm, value: LiteralValue): boolean {
    const inferred = this.inferredField(field);
    return inferred === null || literalsOf(this.env.types, inferred.ty)?.includes(value) === true;
  }

  /** Runs `fn`, which may lower other types, in the middle of lowering one. */
  private suspended<R>(fn: () => R): R {
    const { active, pending, current, abandoned } = this;
    this.active = new Set();
    this.pending = [];
    this.current = null;
    this.abandoned = false;
    try {
      return fn();
    } finally {
      this.active = active;
      this.pending = pending;
      this.current = current;
      this.abandoned = abandoned;
    }
  }

  private buildUnion(type: ts.UnionType, all: readonly ts.Type[], name: string | null): Entry {
    const { types, checker } = this.env;
    const order = this.order.union(type);
    const members = [...all].sort(order.compare);
    const entries = members.map((member) => this.visit(member));
    const parts = entries.map((entry): Part => ({ entry, field: null, owner: null }));
    const usesParams = entries.some((entry) => entry.usesParams);
    const [first] = entries;
    // Types the checker tells apart can have one representation, as two equal interfaces.
    if (first !== undefined && entries.every((entry) => entry.ty === first.ty)) return { ...entryFor(first.ty), parts, usesParams };
    // The member has been reported; the union may be fine without it.
    if (entries.some((entry) => entry.ty === types.error)) return { ...entryFor(types.error), parts, usesParams };

    const objects: ObjectForm[] = [];
    const shapes: ShapeId[] = [];
    for (const [position, member] of members.entries()) {
      const form = this.forms.resolved(member);
      const ty = types.get(itemAt(entries, position).ty);
      if (form.kind !== "object" || ty.kind !== "object") continue;
      objects.push(form);
      shapes.push(ty.shape);
    }
    const discriminant = objects.length === members.length ? discriminantOf(objects, checker, (field, value) => this.isStored(field, value)) : null;
    if (discriminant === null) return this.failed(unionProblem(type, objects.length === members.length, this.env));
    const variants = discriminant.tags.map((tag, i) => ({ tag, shape: itemAt(shapes, i), member: itemAt(members, i) }));
    variants.sort((a, b) => order.compare(a.member, b.member) || compareLiterals(a.tag.value, b.tag.value));
    for (const [i, { tag, shape }] of variants.entries()) {
      const other = variants.find((next, k) => k > i && next.tag.value === tag.value && next.shape !== shape);
      if (other !== undefined) return this.failed(repeatedTag(type, discriminant.name, [tag, other.tag], this.env));
    }
    const union = types.internUnion(
      discriminant.name,
      variants.map(({ tag, shape }) => ({ tag: tag.value, shape })),
      name ?? undefined,
      order.declaredAt,
    );
    return { ...entryFor(types.unionOf(union)), parts, usesParams };
  }

  /** The entry of a type with parts and no properties. */
  private compose(parts: readonly ts.Type[], make: (tys: readonly TyId[]) => TyId): Entry {
    const entries = parts.map((part) => this.visit(part));
    return {
      ...entryFor(make(entries.map((entry) => entry.ty))),
      parts: entries.map((entry) => ({ entry, field: null, owner: null })),
      usesParams: entries.some((entry) => entry.usesParams),
    };
  }

  private abandon(type: ts.Type): Entry {
    this.abandoned = true;
    return this.failed(
      problem("MT1042", type, "the type refers to ever larger instances of a generic type", {
        help: "pass the type parameter on unchanged where the declaration refers to itself",
      }).problem,
    );
  }

  /** The checker leaves a parameter of a called signature in the type of an argument when nothing determines it. */
  private unboundParameter(type: ts.Type): Entry {
    this.unbound++;
    return this.failed(
      problem("MT2005", type, `nothing determines the type parameter ${typeText(type, this.env)} here`, {
        help: "write the type arguments of the call, or annotate the parameter of the function",
      }).problem,
    );
  }

  private failed(reason: Problem | null): Entry {
    return { ...entryFor(this.env.types.error), problem: reason };
  }

  private declSpan(node: ts.Declaration): Span {
    return this.env.program.spanOf(ts.getNameOfDeclaration(node) ?? node);
  }

  private defOf(symbol: ts.Symbol): DefId | undefined {
    for (const { params } of this.scopes) {
      const def = params.get(symbol);
      if (def !== undefined) return def;
    }
    return undefined;
  }
}

function entryFor(ty: TyId): Entry {
  return { ty, problem: null, plainNumber: false, parts: [], usesParams: false };
}

function itemAt<T>(items: readonly T[], position: number): T {
  return items[position] ?? bug(`no item at position ${position}`);
}
