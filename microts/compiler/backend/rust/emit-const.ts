// Constants, static data, and the value a storage slot holds before it is initialised.

import { bug, unreachable } from "../../support/assert.ts";
import type { StaticId, TyId } from "../../support/ids.ts";
import type { ConstTree, MirConst, MirStatic } from "../../mir/nodes.ts";
import { unionMember } from "../../mir/place.ts";
import { expectKind, type TyOf } from "../../types/ty.ts";
import type { Expr, Item, PatConst } from "./ast.ts";
import { array, call, init, lit, macroCall, path, ref, repeat, structLit, tuple, ty as rust, unit } from "./build.ts";
import { doc, staticItem } from "./build-item.ts";
import type { EmitContext } from "./emit-context.ts";
import { boundType, enumVariant, isWideTuple, nominalName, sumField, valueType, variantPath, wrapped } from "./emit-types.ts";
import { RUNTIME } from "./runtime-abi.ts";
import { emptyCapped, literal, STATIC_IS_LENT, staticText, textInStatic } from "./text-forms.ts";

/**
 * Where a number stands.
 * - "typed": the position gives the type, as the field of a struct does.
 * - "free": the position is generic. rustc infers `i32` and `f64` there; any other type is
 *   written at the literal.
 * - "receiver": a method is called on the number, or it is cast. The type is written.
 */
export type NumberForm = "typed" | "free" | "receiver";

/** A scalar constant as an owned value. */
export function constExpr(cx: EmitContext, value: MirConst, id: TyId, form: NumberForm): Expr {
  switch (value.kind) {
    case "bool":
      return lit.bool(value.value);
    case "int":
      return intExpr(cx, value.value, id, form);
    case "float": {
      const { bits } = expectKind(cx.types.get(id), "float");
      const plain = form === "typed" || (form === "free" && bits === 64);
      if (bits === 32 && Math.fround(value.value) !== value.value) return lit.f32(value.value);
      return plain && Number.isFinite(value.value) ? lit.float(value.value) : bits === 32 ? lit.f32(value.value) : lit.f64(value.value);
    }
    case "str":
      return literal(value.value, "owned");
    case "unit":
    case "singleton":
      return unit;
    case "none":
      return path("None");
    case "enum":
      return path(enumVariant(cx, id, value.variant));
    default:
      return unreachable(value, "constant");
  }
}

function intExpr(cx: EmitContext, value: bigint, id: TyId, form: NumberForm): PatConst {
  const ty = cx.types.get(id);
  const suffix = ty.kind === "usize" ? "usize" : intSuffix(expectKind(ty, "int"));
  return lit.int(value, form === "typed" || (form === "free" && suffix === "i32") ? null : suffix);
}

function intSuffix({ bits, signed }: TyOf<"int">) {
  return `${signed ? "i" : "u"}${bits}` as const;
}

/** A value of a tuple type. */
export function tupleValue(cx: EmitContext, id: TyId, elems: readonly Expr[]): Expr {
  if (isWideTuple(cx.types.get(id))) return call(nominalName(cx, id), ...elems);
  return elems.length === 0 ? unit : tuple(...elems);
}

/** A constant in a pattern. A text has a pattern of its own. */
export function constPattern(cx: EmitContext, value: MirConst, id: TyId): PatConst {
  switch (value.kind) {
    case "bool":
      return lit.bool(value.value);
    case "int":
      return intExpr(cx, value.value, id, "typed");
    case "enum":
      return path(enumVariant(cx, id, value.variant));
    case "str":
    case "float":
    case "unit":
    case "none":
    case "singleton":
      return bug(`a pattern cannot be a constant of the kind "${value.kind}"`, { pass: "emit-rust" });
    default:
      return unreachable(value, "constant");
  }
}

// ---------------------------------------------------------------- statics

/** A file whose bytes are in the program. Whoever writes the module to a crate copies the file there. */
export interface EmbeddedFile {
  /** The absolute path of the file. */
  readonly source: string;
  /** Where the module reads it, relative to the directory of its source file. */
  readonly target: string;
}

/** The place in the crate depends on the program alone, so the output is the same wherever the application is. */
export function embeddedFiles(statics: Iterable<MirStatic>, assetRoot: string | undefined): ReadonlyMap<StaticId, EmbeddedFile> {
  const files = new Map<StaticId, EmbeddedFile>();
  for (const { id, name, value } of statics) {
    if (value.kind !== "bytes") continue;
    const root = assetRoot ?? bug(`the static "${name}" embeds the file "${value.path}", and no application root is given`, { pass: "emit-rust" });
    // Two files of different directories can have one name.
    files.set(id, { source: `${root}/${value.path}`, target: `assets/${files.size}-${value.path.slice(value.path.lastIndexOf("/") + 1)}` });
  }
  return files;
}

/**
 * A static holds its value inline. An array is a slice: Rust allocates no `Vec` at compile
 * time, so an array with elements cannot be inside a static.
 */
export function staticDef(cx: EmitContext, { id, name, ty, value }: MirStatic, files: ReadonlyMap<StaticId, EmbeddedFile>): Item {
  const rustName = cx.names.static(id);
  if (value.kind === "bytes") {
    const { target } = files.get(id) ?? bug(`the file of the static "${name}" has no place in the crate`, { pass: "emit-rust" });
    return staticItem(rustName, rust.ref(rust.slice(rust.u8)), macroCall("include_bytes", lit.str(target)), { attrs: [doc(`The bytes of \`${value.path}\`.`)] });
  }
  const tree = value.value;
  const kind = cx.types.get(ty);
  if (kind.kind === "array" && tree.kind === "aggregate") {
    return staticItem(rustName, boundType(cx, ty, "ref"), ref(array(tree.items.map((item) => treeExpr(cx, item, kind.elem, name)))));
  }
  if (kind.kind === "str" && tree.kind === "scalar" && tree.value.kind === "str") {
    const text = staticText(tree.value.value);
    return staticItem(rustName, text.type, text.value);
  }
  return staticItem(rustName, valueType(cx, ty), treeExpr(cx, tree, ty, name));
}

/** The static is a reference, and a place based on it denotes the referent. */
export function isLentStatic(cx: EmitContext, { ty }: MirStatic): boolean {
  const { kind } = cx.types.get(ty);
  return kind === "array" || (kind === "str" && STATIC_IS_LENT);
}

function treeExpr(cx: EmitContext, tree: ConstTree, id: TyId, owner: string): Expr {
  const inStatic = (what: string): never => bug(`the static "${owner}" has ${what} inside, which Rust cannot build at compile time`, { pass: "emit-rust" });
  const ty = cx.types.get(id);
  if (tree.kind === "scalar") {
    if (tree.value.kind === "str") return textInStatic(tree.value.value) ?? inStatic("a text");
    return constExpr(cx, tree.value, id, "typed");
  }
  const { variant, items } = tree;
  const item = (index: number, part: TyId) => treeExpr(cx, items[index] ?? bug(`the static "${owner}" lacks a part`), part, owner);
  switch (ty.kind) {
    case "object": {
      const { fields } = cx.program.types.structs.get(ty.shape);
      return structLit(nominalName(cx, id), fields.map((field, i) => init(cx.names.field(ty.shape, field.name), field.boxed ? inStatic("a boxed field") : wrapped(cx.links.storage(id, field), item(i, field.ty)))));
    }
    case "tuple":
      return tupleValue(cx, id, ty.elems.map((elem, i) => item(i, elem)));
    case "fixed":
      return array(items.map((_, i) => item(i, ty.elem)));
    case "array":
      if (items.length > 0) return inStatic("an array that is not empty");
      cx.prelude.add("Vec");
      return call("Vec::new");
    case "option":
      return cx.boxedOption(id) ? inStatic("a boxed value") : call("Some", item(0, ty.inner));
    case "newtype":
      return call(nominalName(cx, id), item(0, cx.types.newtype(ty.def).base));
    case "union": {
      const name = variant ?? bug(`the static "${owner}" names no member of a union`);
      const member = unionMember(cx.types, cx.program.types, ty.def, name) ?? bug(`the union has no variant "${name}"`);
      return call(variantPath(cx, id, name), item(0, member));
    }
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
    case "cap":
    case "fn":
    case "cell":
    case "view":
    case "noderef":
    case "task":
    case "param":
    case "sum":
    case "unitref":
    case "instance":
    case "unitdata":
      return inStatic(`a value of the kind "${ty.kind}"`);
    default:
      return unreachable(ty, "type");
  }
}

// ---------------------------------------------------------------- storage before initialisation

/**
 * Some value of a type, for a storage slot no code has written yet. The module
 * initialisers write every slot before the source program can read it, so the choice is
 * not observable; the values that allocate nothing are taken. Null for a type without values.
 */
export function anyValue(cx: EmitContext, id: TyId): Expr | null {
  return new Inhabitants(cx, "with links").of(id);
}

/**
 * The value that stays at a place whose own value is moved out. It allocates nothing unless
 * every value of the type has a link; so the walks over nested values end at it. Null for a
 * type without values.
 */
export function hollowValue(cx: EmitContext, id: TyId): Expr | null {
  return new Inhabitants(cx, "without links").of(id) ?? anyValue(cx, id);
}

class Inhabitants {
  /** The types around the one that is built: a value of one of them inside itself has no end. */
  private readonly open = new Set<TyId>();

  constructor(
    private readonly cx: EmitContext,
    private readonly mode: "with links" | "without links",
  ) {}

  of(id: TyId): Expr | null {
    if (this.open.has(id)) return null;
    this.open.add(id);
    const value = this.build(id);
    this.open.delete(id);
    return value;
  }

  private build(id: TyId): Expr | null {
    const { cx } = this;
    const ty = cx.types.get(id);
    switch (ty.kind) {
      case "never":
        return null;
      case "unit":
      case "null":
      case "unitref":
        return unit;
      case "bool":
        return lit.bool(false);
      case "int":
      case "usize":
        return lit.int(0);
      case "float":
        return lit.float(0);
      case "str":
        return literal("", "owned");
      case "array":
        cx.prelude.add("Vec");
        return call("Vec::new");
      case "option":
        return path("None");
      case "enum":
        return path(enumVariant(cx, id, 0));
      case "cap":
        return cx.types.elementType(ty.inner) === undefined ? emptyCapped : call(`${RUNTIME.capVec}::new`);
      case "newtype": {
        const base = this.of(cx.types.newtype(ty.def).base);
        return base && call(nominalName(cx, id), base);
      }
      case "fixed": {
        const elem = this.of(ty.elem);
        if (elem === null) return null;
        return cx.copy(ty.elem) ? repeat(elem, lit.int(ty.len)) : array(Array.from({ length: ty.len }, () => elem));
      }
      case "tuple": {
        const elems = this.all(ty.elems);
        return elems && tupleValue(cx, id, elems);
      }
      case "object": {
        const { fields } = cx.program.types.structs.get(ty.shape);
        const values = this.fields(id, fields);
        return values && structLit(nominalName(cx, id), fields.map((field, i) => init(cx.names.field(ty.shape, field.name), values[i])));
      }
      case "union": {
        const { variants } = cx.types.unionDef(ty.def);
        for (const [i, name] of cx.program.types.unions.get(ty.def).variantNames.entries()) {
          const shape = variants[i]?.shape;
          const payload = shape === undefined ? null : this.of(cx.types.object(shape));
          if (payload !== null) return call(variantPath(cx, id, name), payload);
        }
        return null;
      }
      case "sum": {
        for (const { name, fields } of cx.program.types.sums.get(ty.def).variants) {
          const values = this.fields(id, fields);
          if (values === null) continue;
          const target = variantPath(cx, id, name);
          return fields.length === 0 ? path(target) : structLit(target, fields.map((field, i) => init(sumField(cx, id, name, field.name), values[i])));
        }
        return null;
      }
      case "error":
      case "fn":
      case "cell":
      case "view":
      case "noderef":
      case "task":
      case "param":
      case "instance":
      case "unitdata":
        return bug(`a storage slot has a type of the kind "${ty.kind}"`, { pass: "emit-rust" });
      default:
        return unreachable(ty, "type");
    }
  }

  private fields(owner: TyId, fields: readonly { readonly ty: TyId; readonly boxed: boolean }[]): readonly Expr[] | null {
    const storages = fields.map((field) => this.cx.links.storage(owner, field));
    if (this.mode === "without links" && storages.some(({ kind }) => kind === "link")) return null;
    return this.all(fields.map((field) => field.ty))?.map((value, i) => wrapped(storages[i] ?? { kind: "plain" }, value)) ?? null;
  }

  private all(types: readonly TyId[]): readonly Expr[] | null {
    const values: Expr[] = [];
    for (const ty of types) {
      const value = this.of(ty);
      if (value === null) return null;
      values.push(value);
    }
    return values;
  }
}
