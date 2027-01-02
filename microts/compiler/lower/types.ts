/**
 * The MIR type of every location of a monomorphic program.
 *
 * HIR types and MIR types live in one interner. A type without a function inside is the
 * same id on both sides. A function type becomes the sum of the closure class of its
 * location, so the type of a location depends on the location: `classesAt` gives the
 * classes, and the lowering walks the type and the class tree together. A property has
 * one class per shape, so a shape has one lowered form.
 *
 * A sum has one variant per member of the class. Its fields are the environment: one per
 * captured variable that the closure stores (the storages "copy" and "own"), in the order
 * of the captures. Sums are made on demand: a class no value and no location of the output
 * refers to has none.
 *
 * A newtype over a type with functions has the form of its base: the form of the base differs
 * between locations, and the definition of a newtype, which its name identifies, has one base.
 * The conversions to and from such a newtype change nothing.
 */

import type { ClassTree, ClosureFacts, ClosureLocation, LambdaCapture } from "../analysis/closure-facts.ts";
import { distinctNames, pascalCase } from "../analysis/names.ts";
import { assignBoxes, NominalLayouts } from "../analysis/shapes.ts";
import type { HirDef, HirExpr, HirProgram } from "../hir/nodes.ts";
import type { MirBuilder } from "../mir/builder.ts";
import { bug, unreachable } from "../support/assert.ts";
import type { ClosureId, DefId, LocalId, ShapeId, SumId, TyId } from "../support/ids.ts";
import { TypeFacts, OWNED_REPR } from "../types/facts.ts";
import type { TypeInterner } from "../types/interner.ts";
import { expectKind } from "../types/ty.ts";
import { unsupported, within } from "./unsupported.ts";

const NONE: ClassTree = { kind: "none" };

/** One field of the variant of a closure: a captured variable with its storage in the environment. */
export interface EnvField {
  readonly local: LocalId;
  readonly capture: LambdaCapture;
  /** The name of the field in the variant. */
  readonly name: string;
  readonly ty: TyId;
}

interface ClassSum {
  readonly id: SumId;
  /** The HIR function type of the class. */
  readonly fn: TyId;
  /** Variant names by member. */
  readonly variants: ReadonlyMap<DefId, string>;
}

export class TypeLowering {
  /** Facts of lowered types. Valid for every type this object returned. */
  readonly facts: TypeFacts;
  private readonly layouts: NominalLayouts;
  private readonly shapes = new Map<ShapeId, TyId>();
  private readonly withFunctions = new Map<TyId, boolean>();
  private readonly sums = new Map<ClosureId, ClassSum>();
  /** Sums that have an id and no variants yet, each with the hint of its location. */
  private undefinedSums: { readonly cls: ClosureId; readonly hint: string }[] = [];
  /** More than zero while a type is being lowered: some shape may have no fields yet. */
  private depth = 0;
  /** While the locations are collected, names wait for the types of the whole program. */
  private collecting = false;

  constructor(
    private readonly b: MirBuilder,
    private readonly program: HirProgram,
    private readonly closures: ClosureFacts,
  ) {
    this.layouts = new NominalLayouts(b);
    const fields = (id: SumId) => b.types.sums.get(id).variants.flatMap((variant) => variant.fields.map((field) => field.ty));
    this.facts = new TypeFacts(b.interner, OWNED_REPR, { fields });
  }

  private get types(): TypeInterner {
    return this.b.interner;
  }

  // Locations

  /** A local, a parameter or a captured variable. */
  local(id: LocalId): TyId {
    const { ty, name, owner, span } = this.program.locals.get(id);
    return within(span, () => this.at(ty, { kind: "local", local: id }, () => this.scopeHint(owner) + pascalCase(name)));
  }

  /** The value a function returns. */
  result(def: DefId): TyId {
    const target = this.program.defs.get(def);
    if (target.kind !== "fn" && target.kind !== "externFn") return bug(`${target.name} is not a function`);
    return within(target.span, () => this.at(target.ret, { kind: "result", fn: def }, () => `${this.scopeHint(def)}Result`));
  }

  global(def: DefId): TyId {
    const target = this.program.defs.get(def);
    if (target.kind !== "global" && target.kind !== "externGlobal") return bug(`${target.name} is not a module-level binding`);
    return within(target.span, () => this.at(target.ty, { kind: "global", def }, () => pascalCase(target.name)));
  }

  /** The value of an expression. A static function value has no type: nothing exists at run time. */
  expr(expr: HirExpr): TyId {
    return this.at(expr.ty, { kind: "expr", expr: expr.id }, () => "Anonymous");
  }

  /** The stored value of a property of a HIR shape: an option for an optional property. */
  field(shape: ShapeId, name: string): TyId {
    const field = this.types.fieldOf(shape, name) ?? bug(`shape ${shape} has no property ${name}`);
    return this.lower(this.types.valueType(field), this.fieldClasses(shape, name), pascalCase(name));
  }

  /** The member of a union whose discriminant has the text form `tag`: the name of its variant and its object type. */
  memberOf(union: TyId, tag: string): { readonly name: string; readonly ty: TyId } {
    const { def } = expectKind(this.types.get(union), "union");
    const { variants } = this.types.unionDef(def);
    const index = variants.findIndex((variant) => String(variant.tag) === tag);
    const name = this.b.types.unions.get(def).variantNames[index];
    const shape = variants[index]?.shape;
    return name === undefined || shape === undefined ? bug(`a union has no member "${tag}"`) : { name, ty: this.types.object(shape) };
  }

  /** A type whose classes are known, such as a parameter type of a class. */
  ty(ty: TyId, classes: ClassTree, hint = "Anonymous"): TyId {
    return this.lower(ty, classes, hint);
  }

  // Closure classes

  /** The sum type of a class. Some location of the class has been lowered before. */
  sumOf(cls: ClosureId): TyId {
    return this.types.sum(this.classSum(cls).id);
  }

  /** The HIR function type of a class. */
  fnTypeOf(cls: ClosureId): TyId {
    return this.classSum(cls).fn;
  }

  /** The name of the variant that stands for a member. */
  variantOf(cls: ClosureId, member: DefId): string {
    return this.classSum(cls).variants.get(member) ?? bug(`definition ${member} is not a member of class ${cls}`);
  }

  /** What a closure of a member stores; empty for a function that is no lambda. */
  environment(member: DefId): readonly EnvField[] {
    const target = this.program.defs.get(member);
    if (target.kind !== "fn" || (target.role !== "lambda" && target.role !== "thunk")) return [];
    const stored = this.closures.lambda(member).captures.filter(isStored);
    const names = distinctNames(stored.map(({ local }) => this.program.locals.get(local).name));
    return stored.map((capture, i) => ({ local: capture.local, capture, name: names[i] ?? bug("a field without a name"), ty: this.local(capture.local) }));
  }

  /**
   * A value of the lowered type is an object in the source, so a write through one name of
   * it is seen through another. A closure is one when it writes its environment.
   */
  isAggregate(id: TyId): boolean {
    const ty = this.types.get(id);
    switch (ty.kind) {
      case "array":
      case "fixed":
      case "object":
      case "union":
      case "sum":
        return true;
      case "tuple":
        return ty.elems.length > 0;
      case "option":
      case "cap":
        return this.isAggregate(ty.inner);
      case "newtype":
        return this.isAggregate(this.types.newtype(ty.def).base);
      case "error":
      case "never":
      case "unit":
      case "null":
      case "bool":
      case "int":
      case "usize":
      case "float":
      case "str":
      case "enum":
      case "fn":
      case "cell":
      case "view":
      case "noderef":
      case "task":
      case "param":
      case "unitref":
      case "instance":
      case "unitdata":
        return false;
      default:
        return unreachable(ty, "type");
    }
  }

  // The nominal tables

  /**
   * Runs a walk over the locations of the program. The types it meets get their names
   * together, so a declared name wins over a derived one wherever both occur.
   */
  collect(walk: () => void): void {
    this.collecting = true;
    walk();
    this.collecting = false;
    this.layouts.settle();
  }

  /** Decides the boxed fields. No type is lowered afterwards. */
  finish(): void {
    assignBoxes(this.types, this.b.types);
    this.facts.reset();
  }

  // Lowering

  private at(ty: TyId, location: ClosureLocation, hint: () => string): TyId {
    // A type without functions and with its layouts in place is the common case.
    return this.lower(ty, this.hasFunction(ty) ? this.closures.classesAt(location) : NONE, hint());
  }

  private lower(ty: TyId, classes: ClassTree, hint: string): TyId {
    this.depth++;
    const lowered = this.map(ty, classes, hint);
    this.depth--;
    if (this.depth > 0) return lowered;
    this.defineSums();
    this.layouts.reach(lowered, hint);
    if (!this.collecting) this.layouts.settle();
    return lowered;
  }

  /** Every shape has its fields here. Lowering an environment can make further sums. */
  private defineSums(): void {
    const pending = this.undefinedSums;
    this.undefinedSums = [];
    for (const { cls, hint } of pending) {
      const { id, variants } = this.classSum(cls);
      this.layouts.addSum(id, hint);
      const members = this.closures.classes.get(cls).members;
      this.b.defineSum(
        id,
        members.map(({ def }) => ({
          name: variants.get(def) ?? bug("a member without a variant"),
          fields: this.environment(def).map(({ name, ty }) => ({ name, ty, boxed: false })),
        })),
      );
    }
    // A fact that was derived while a sum had no variants is out of date.
    if (pending.length > 0) this.facts.reset();
  }

  private map(id: TyId, classes: ClassTree, hint: string): TyId {
    const t = this.types;
    if (!this.hasFunction(id)) return id;
    const ty = t.get(id);
    const inner = (part: TyId) => this.map(part, classes.kind === "inner" ? classes.inner : NONE, hint);
    switch (ty.kind) {
      case "fn":
        return classes.kind === "fn" ? this.sumAt(classes.class, id, hint) : bug("a function type at a location without a closure class");
      case "option":
        return t.option(inner(ty.inner), ty.absent);
      case "array":
        return t.array(inner(ty.elem));
      case "fixed":
        return t.fixed(inner(ty.elem), ty.len);
      case "task":
        return t.task(inner(ty.result));
      case "tuple":
        return t.tuple(ty.elems.map((elem, i) => this.map(elem, classes.kind === "tuple" ? (classes.elems[i] ?? NONE) : NONE, `${hint}${i}`)));
      case "cap":
        return t.cap(this.map(ty.inner, classes, hint), ty.capacity);
      case "object":
        return this.shape(ty.shape);
      case "union": {
        const { discriminant, variants, names } = t.unionDef(ty.def);
        const members = variants.map(({ tag, shape }) => ({ tag, shape: expectKind(t.get(this.shape(shape)), "object").shape }));
        return t.unionOf(t.internUnion(discriminant, members, names[0]));
      }
      case "newtype":
        return this.map(t.newtype(ty.def).base, classes, hint);
      case "cell":
        return unsupported("a reactive reference as a value");
      case "error":
      case "never":
      case "unit":
      case "null":
      case "bool":
      case "int":
      case "usize":
      case "float":
      case "str":
      case "enum":
      case "view":
      case "noderef":
      case "param":
      case "sum":
      case "unitref":
      case "instance":
      case "unitdata":
        return bug(`a type of kind "${ty.kind}" has no function inside`);
      default:
        return unreachable(ty, "type");
    }
  }

  private shape(id: ShapeId): TyId {
    const t = this.types;
    const known = this.shapes.get(id);
    if (known !== undefined) return known;
    if (!this.hasFunction(t.object(id))) return t.object(id);
    const { declOrder, decl, names, origin } = t.shape(id);
    const fields = () =>
      declOrder.map((name) => {
        const field = t.fieldOf(id, name) ?? bug(`shape ${id} has no property ${name}`);
        // `internShape` takes the option off an optional field.
        return { ...field, ty: this.map(t.valueType(field), this.fieldClasses(id, name), pascalCase(names[0] ?? "") + pascalCase(name)) };
      });
    if (decl === undefined) {
      const [name] = names;
      const [span] = origin;
      const lowered = t.object(t.internShape(fields(), { ...(name !== undefined ? { name } : {}), ...(span !== undefined ? { origin: span } : {}) }));
      this.shapes.set(id, lowered);
      return lowered;
    }
    // The fields can mention the shape, so it gets its id first. The sums below it make
    // the identity differ from that of the HIR shape, and from the lowered shape of
    // another program in the same interner.
    const reserved = t.reserveShape({ ...decl, args: [...decl.args, ...this.sumsBelow(id)] });
    this.shapes.set(id, t.object(reserved));
    if (!t.isShapeDefined(reserved)) t.defineShape(reserved, fields());
    return t.object(reserved);
  }

  /** The sums of the function types in the properties of a shape and of every shape below it, in a fixed order. */
  private sumsBelow(root: ShapeId): readonly TyId[] {
    const t = this.types;
    const sums: TyId[] = [];
    const visit = (id: TyId, classes: ClassTree): void => {
      const ty = t.get(id);
      if (ty.kind === "fn" && classes.kind === "fn") sums.push(this.sumAt(classes.class, id, "Closure"));
      else if (ty.kind === "tuple") ty.elems.forEach((elem, i) => visit(elem, classes.kind === "tuple" ? (classes.elems[i] ?? NONE) : NONE));
      else if (ty.kind === "cap") visit(ty.inner, classes);
      else if (ty.kind !== "object" && ty.kind !== "union" && ty.kind !== "fn") for (const part of t.children(id)) visit(part, classes.kind === "inner" ? classes.inner : NONE);
    };
    for (const id of t.reachable(t.object(root))) {
      const ty = t.get(id);
      if (ty.kind !== "object") continue;
      for (const field of t.shape(ty.shape).fields) visit(t.valueType(field), this.fieldClasses(ty.shape, field.name));
    }
    return [...new Set(sums)];
  }

  private fieldClasses(shape: ShapeId, name: string): ClassTree {
    const field = this.types.fieldOf(shape, name) ?? bug(`shape ${shape} has no property ${name}`);
    return this.hasFunction(field.ty) ? this.closures.classesAt({ kind: "field", shape, name }) : NONE;
  }

  private sumAt(cls: ClosureId, fn: TyId, hint: string): TyId {
    const known = this.sums.get(cls);
    if (known !== undefined) return this.types.sum(known.id);
    // An open class has the variants of its members too. What can bring another value in is
    // not lowered: extern functions and dialect operations stop where they are used, and an
    // exported function that takes or gives a function is no export of the output.
    const { members } = this.closures.classes.get(cls);
    const names = distinctNames(members.map(({ def }) => this.variantHint(this.program.defs.get(def))));
    const variants = new Map(members.map(({ def }, i) => [def, names[i] ?? bug("a member without a name")]));
    const id = this.b.declareSum(`${hint}Fn`, "closure-set");
    this.sums.set(cls, { id, fn, variants });
    this.undefinedSums.push({ cls, hint: `${hint}Fn` });
    return this.types.sum(id);
  }

  private classSum(cls: ClosureId): ClassSum {
    return this.sums.get(cls) ?? bug(`class ${cls} has no sum: no location of it was lowered`);
  }

  /** Whether a function or a reactive reference is inside the type. Both have no form of their own in MIR. */
  private hasFunction(id: TyId): boolean {
    let known = this.withFunctions.get(id);
    if (known === undefined) {
      known = [...this.types.reachable(id)].some((part) => {
        const { kind } = this.types.get(part);
        return kind === "fn" || kind === "cell";
      });
      this.withFunctions.set(id, known);
    }
    return known;
  }

  // Names

  private variantHint(def: HirDef): string {
    return def.name === "" ? "lambda" : def.name;
  }

  /** The name a location in a function starts with: that of the nearest named function, empty in a module initialiser. */
  private scopeHint(id: DefId): string {
    const def = this.program.defs.get(id);
    if (def.kind !== "fn") return pascalCase(def.name);
    if (def.role === "module-init") return "";
    const anonymous = def.role === "thunk" || def.name === "" || def.name === "lambda";
    return anonymous && def.parent !== null ? this.scopeHint(def.parent) : pascalCase(def.name);
  }
}

/** Whether the environment has a field for the capture. */
function isStored({ storage }: LambdaCapture): boolean {
  switch (storage) {
    case "copy":
    case "own":
      return true;
    case "cell":
      return false;
    case "variable":
      return bug("a static lambda has no environment");
    case "rejected":
      return bug("a program with a rejected capture is lowered");
    default:
      return unreachable(storage, "capture storage");
  }
}
