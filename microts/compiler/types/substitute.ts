import { assert, bug, unreachable } from "../support/assert.ts";
import type { DefId, ShapeId, TyId } from "../support/ids.ts";
import type { FieldDef } from "./defs.ts";
import type { TypeInterner } from "./interner.ts";
import type { ShapeDecl } from "./keys.ts";
import { expectKind } from "./ty.ts";

/** One simultaneous replacement of type parameters. Results are shared within it. */
export class Substitution {
  private readonly done = new Map<TyId, TyId>();

  constructor(
    private readonly types: TypeInterner,
    private readonly mapping: ReadonlyMap<DefId, TyId>,
  ) {}

  ty(id: TyId): TyId {
    const known = this.done.get(id);
    if (known !== undefined) return known;
    const result = this.types.containsParam(id) ? this.rebuild(id) : id;
    this.done.set(id, result);
    return result;
  }

  private rebuild(id: TyId): TyId {
    const t = this.types;
    const ty = t.get(id);
    switch (ty.kind) {
      case "error":
      case "never":
      case "unit":
      case "bool":
      case "int":
      case "usize":
      case "float":
      case "str":
      case "enum":
      case "view":
      case "noderef":
      case "sum":
      case "unitref":
      case "instance":
      case "unitdata":
        return id;
      case "param":
        return this.mapping.get(ty.def) ?? id;
      case "newtype": {
        const { name, base, unit } = t.newtype(ty.def);
        return t.newtypeOf(t.internNewtype(name, this.ty(base), unit));
      }
      case "array":
        return t.array(this.ty(ty.elem));
      case "fixed":
        return t.fixed(this.ty(ty.elem), ty.len);
      case "tuple":
        return t.tuple(ty.elems.map((e) => this.ty(e)));
      case "option":
        return t.option(this.ty(ty.inner));
      case "object":
        return this.object(id, ty.shape);
      case "union": {
        const { discriminant, variants } = t.unionDef(ty.def);
        return t.unionOf(t.internUnion(discriminant, variants.map((v) => ({ tag: v.tag, shape: this.shape(v.shape) }))));
      }
      case "cap":
        return t.cap(this.ty(ty.inner), ty.capacity);
      case "fn":
        return t.fn(ty.params.map((p) => this.ty(p)), this.ty(ty.ret), ty.async);
      case "cell":
        return t.cell(this.ty(ty.inner), ty.access, ty.flavor);
      case "task":
        return t.task(this.ty(ty.result));
      default:
        return unreachable(ty, "type");
    }
  }

  private shape(id: ShapeId): ShapeId {
    const t = this.types;
    return expectKind(t.get(this.ty(t.object(id))), "object").shape;
  }

  private object(id: TyId, shape: ShapeId): TyId {
    const t = this.types;
    const { decl, origin } = t.shape(shape);
    if (decl !== undefined) return this.instance(id, shape, decl);
    const [first] = origin;
    return t.object(t.internShape(this.fields(shape), first === undefined ? {} : { origin: first }));
  }

  /** The same declaration with other arguments. */
  private instance(id: TyId, shape: ShapeId, decl: ShapeDecl): TyId {
    const t = this.types;
    const inArgs = new Set(decl.args.flatMap((arg) => [...t.paramsOf(arg)]));
    for (const param of t.paramsOf(id)) {
      // Two instances would share one identity otherwise.
      assert(inArgs.has(param), `the recursive shape ${decl.name} uses a type parameter that is not among its arguments`);
    }
    const target = t.reserveShape({ ...decl, args: decl.args.map((arg) => this.ty(arg)) });
    const result = t.object(target);
    // The fields may mention the type itself: they find the answer here.
    this.done.set(id, result);
    if (t.isShapeDefined(target)) return result;
    const fields = this.fields(shape);
    // Two instances that become one may mention each other: the inner one is first.
    if (!t.isShapeDefined(target)) t.defineShape(target, fields);
    return result;
  }

  private fields(shape: ShapeId): FieldDef[] {
    return this.types.shape(shape).declOrder.map((name) => {
      const field = this.types.fieldOf(shape, name) ?? bug(`the shape lists a field "${name}" it does not have`);
      return { ...field, ty: this.ty(field.ty) };
    });
  }
}
