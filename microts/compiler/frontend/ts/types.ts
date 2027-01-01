// Lowering of TypeScript types to interned types.
//
// A type is lowered from its form (types-form.ts). Structural types are built bottom-up.
// A recursive object type (types-recursion.ts) gets its id from its declaration first;
// its fields are lowered from a work list after the type that mentions it is complete,
// so a structural type never waits for itself through a recursive one.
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
import { aliasDeclarationOf, referencedSymbol, resolveAlias } from "../../syntax/ts-util.ts";
import type { WellKnownSymbols } from "../../syntax/wellknown.ts";
import type { FieldDef } from "../../types/defs.ts";
import type { TypeInterner } from "../../types/interner.ts";
import { isNumeric } from "../../types/ty.ts";
import { TypeForms } from "./types-describe.ts";
import { type ObjectForm, type ParamForm, type Problem, problem, samePresentType, type TypeEnv, type TypeForm, typeText } from "./types-form.ts";
import { signatureForm } from "./types-object.ts";
import { type NominalIdentity, RecursionQuery } from "./types-recursion.ts";
import { type Entry, type Part, TypeReporter } from "./types-report.ts";
import { discriminantOf, orderedMembers } from "./types-union.ts";

export interface LowerOptions {
  /**
   * Who wrote the type. "declared" (the default): a plain `number` in it is reported as
   * MT1010. "inferred": it is f64 without a diagnostic, and the caller decides. A plain
   * `number` in the declaration of a property is reported in both cases, once.
   */
  readonly plainNumber?: "declared" | "inferred";
}

export interface LoweredSignature {
  /** An optional parameter and one with a default is an option. A rest parameter is one array. */
  readonly params: TyId[];
  /** The awaited type of an async function. */
  readonly ret: TyId;
  /** Whether the return type is a promise. */
  readonly async: boolean;
}

/** What a type is to the numeric layer. Null for a type that is not one number type. */
export type NumericClass =
  | { readonly kind: "branded"; readonly ty: TyId }
  | { readonly kind: "plain" }
  | { readonly kind: "literal"; readonly value: number };

export type TypeDeclaration =
  | ts.InterfaceDeclaration
  | ts.TypeAliasDeclaration
  | ts.ClassLikeDeclaration
  | ts.EnumDeclaration;

interface Scope {
  readonly params: ReadonlyMap<ts.Symbol, DefId>;
  /** Types that depend on the parameters of this scope. In the outermost scope, all others. */
  readonly entries: Map<ts.Type, Entry>;
}

/** The fields of a recursive shape that are still to be lowered. */
interface PendingShape {
  readonly shape: ShapeId;
  readonly form: ObjectForm;
  readonly symbol: ts.Symbol;
  /** The `parts` of the shape's entry. */
  readonly parts: Part[];
  /** The shape whose fields mention this one. */
  readonly parent: PendingShape | null;
}

/** Nesting of types that are identified by their structure. */
const MAX_NESTING = 200;
/** Instances of one generic declaration, each met in the fields of the one before. */
const MAX_INSTANCES = 50;

export class TypeLowering {
  private readonly env: TypeEnv;
  private readonly forms: TypeForms;
  private readonly recursion: RecursionQuery;
  private readonly reporter: TypeReporter;
  private readonly outermost: Scope = { params: new Map(), entries: new Map() };
  /** Innermost scope last. */
  private readonly scopes: Scope[] = [this.outermost];
  /** Structural types whose parts are being lowered. */
  private readonly active = new Set<ts.Type>();
  private readonly pending: PendingShape[] = [];
  private current: PendingShape | null = null;
  /** Set when a type expands without end: the rest of the running request is not lowered. */
  private abandoned = false;

  constructor(session: Session, program: TsProgram, known: WellKnownSymbols, types: TypeInterner) {
    this.env = { program, checker: program.checker, known, types };
    this.forms = new TypeForms(this.env);
    this.recursion = new RecursionQuery(this.forms);
    this.reporter = new TypeReporter(session, program);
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
    this.scopes.push({ params, entries: new Map() });
    try {
      return fn();
    } finally {
      this.scopes.length = depth;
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
    const { ty } = this.entryOf(type, undefined);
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
    const entry = this.entryOf(type, node);
    if (node !== undefined) this.addAliasName(node, entry.ty);
    this.reporter.report(entry, at, options.plainNumber !== "inferred");
    return entry.ty;
  }

  /**
   * A reference to an alias whose type does not know it: for `type Half = Partial<P>` the
   * checker keeps the alias `Partial`.
   */
  private addAliasName(node: ts.TypeNode, ty: TyId): void {
    const { checker, types } = this.env;
    const symbol = ts.isTypeReferenceNode(node) ? referencedSymbol(node, checker) : undefined;
    const alias = symbol === undefined ? undefined : aliasDeclarationOf(symbol);
    if (alias === undefined || alias.typeParameters !== undefined) return;
    const def = types.get(ty);
    if (def.kind === "object") types.addShapeName(def.shape, alias.name.text);
    else if (def.kind === "enum") types.addEnumName(def.def, alias.name.text);
    else if (def.kind === "union") types.addUnionName(def.def, alias.name.text);
  }

  /** A complete entry: every shape it reaches is defined. */
  private entryOf(type: ts.Type, node: ts.TypeNode | undefined): Entry {
    try {
      const entry = this.visit(type, node);
      // Last in, first out: an endless chain of instances reaches its limit before it branches.
      for (let next = this.pending.pop(); next !== undefined; next = this.pending.pop()) {
        this.current = next;
        const fields = this.lowerFields(next.form, next.parts);
        if (!this.env.types.isShapeDefined(next.shape)) this.env.types.defineShape(next.shape, fields);
      }
      return entry;
    } finally {
      this.active.clear();
      this.pending.length = 0;
      this.current = null;
      this.abandoned = false;
    }
  }

  private visit(type: ts.Type, node: ts.TypeNode | undefined): Entry {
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
    const form = this.forms.of(type);
    const identity = form.kind === "object" ? this.recursion.nominal(type, form) : null;
    this.active.add(type);
    const entry =
      form.kind === "object" && identity !== null ? this.visitNominal(type, form, identity) : this.build(type, form, node);
    this.active.delete(type);
    if (!this.abandoned) this.keep(type, entry);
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
    const own = args.map((arg) => this.visit(arg, undefined));
    const shape = types.reserveShape({ name: decl.name, span: this.declSpan(decl.node), args: own.map((arg) => arg.ty) });
    const parts: Part[] = [];
    this.pending.push({ shape, form, symbol: decl.symbol, parts, parent: this.current });
    return {
      ty: types.object(shape),
      problem: null,
      plainNumber: false,
      parts,
      usesParams: own.some((arg) => arg.usesParams),
    };
  }

  private build(type: ts.Type, form: TypeForm, node: ts.TypeNode | undefined): Entry {
    const { types } = this.env;
    switch (form.kind) {
      case "leaf":
        return entryFor(form.ty);
      case "number":
        return { ...entryFor(types.f64), plainNumber: true };
      case "param": {
        const def = this.defOf(form.symbol) ?? bug(`the type parameter ${form.symbol.name} is not in scope`);
        return { ...entryFor(types.param(def)), usesParams: true };
      }
      case "same":
        return this.compose([form.as], ([as]) => as ?? types.error, node);
      case "array":
        return this.compose([form.elem], ([elem]) => types.array(elem ?? types.error));
      case "tuple":
        return this.compose(form.elems, (elems) => types.tuple(elems));
      case "option":
        return this.compose([form.inner], ([inner]) => types.option(inner ?? types.error), node);
      case "enum": {
        const values = orderedMembers(form.members, type, node, this.env.checker).map(literalValue);
        return entryFor(types.enumOf(types.internEnum(values, form.name ?? undefined)));
      }
      case "newtype": {
        const base = this.visit(form.base, undefined);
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
        return this.buildUnion(type, form.members, form.name, node);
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
      const entry = this.visit(field.type, field.annotation);
      if (field.annotation !== undefined) this.addAliasName(field.annotation, entry.ty);
      parts.push({ entry, field, owner: field.owner });
      // The interner drops the `undefined` an optional property adds to its type.
      return { name: field.name, ty: entry.ty, optional: field.optional, readonly: field.readonly };
    });
  }

  private buildUnion(type: ts.Type, unordered: readonly ts.Type[], name: string | null, node: ts.TypeNode | undefined): Entry {
    const { types, checker } = this.env;
    const members = orderedMembers(unordered, type, node, checker);
    const entries = members.map((member) => this.visit(member, undefined));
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
    const discriminant = objects.length === members.length ? discriminantOf(objects) : null;
    if (discriminant === null) return this.failed(this.unionProblem(type, objects.length === members.length));
    const { tags } = discriminant;
    const variants = tags.map((tag, i) => ({ tag: tag.value, shape: itemAt(shapes, i) }));
    for (const [i, variant] of variants.entries()) {
      const other = variants.findIndex(({ tag, shape }) => tag === variant.tag && shape !== variant.shape);
      if (other > i) return this.failed(repeatedTag(type, discriminant.name, variant.tag, [itemAt(tags, i).field, itemAt(tags, other).field], this.env));
    }
    return { ...entryFor(types.unionOf(types.internUnion(discriminant.name, variants, name ?? undefined))), parts, usesParams };
  }

  private unionProblem(type: ts.Type, objects: boolean): Problem {
    return problem(
      "MT1032",
      type,
      objects
        ? `the object types in ${typeText(type, this.env)} have no common property with a string literal type`
        : `the union ${typeText(type, this.env)} is not a set of literals, a union of object types, or \`T | undefined\``,
      {
        help: objects
          ? "add a property such as `kind` with a different string literal type to every member"
          : "use one type, or a union of object types with a property such as `kind: \"text\"` in each",
      },
    ).problem;
  }

  /** The entry of a type with parts and no properties. The node passes the order of a union through. */
  private compose(parts: readonly ts.Type[], make: (tys: readonly TyId[]) => TyId, node?: ts.TypeNode): Entry {
    const entries = parts.map((part) => this.visit(part, node));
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

/** The node of `T` in the annotation `Promise<T>`; undefined when an alias hides it. */
function argumentNode(annotation: ts.TypeNode | undefined, type: ts.Type, checker: ts.TypeChecker): ts.TypeNode | undefined {
  const argument = annotation !== undefined && ts.isTypeReferenceNode(annotation) ? annotation.typeArguments?.[0] : undefined;
  return argument !== undefined && checker.getTypeFromTypeNode(argument) === type ? argument : undefined;
}

function itemAt<T>(items: readonly T[], position: number): T {
  return items[position] ?? bug(`no item at position ${position}`);
}

function literalValue(type: ts.Type): string | number {
  return type.isStringLiteral() || type.isNumberLiteral() ? type.value : bug("an enum member is not a literal type");
}

function repeatedTag(
  type: ts.Type,
  name: string,
  tag: string,
  fields: readonly { readonly declaration: ts.Declaration | null }[],
  env: TypeEnv,
): Problem {
  const nodes = fields.flatMap(({ declaration }) => (declaration === null ? [] : [declaration]));
  return problem("MT1036", type, `two members of ${typeText(type, env)} have the value \`${JSON.stringify(tag)}\` for \`${name}\``, {
    labels: nodes.map((node) => ({ node, message: "this member has the value" })),
    help: "give every member its own value",
  }).problem;
}
