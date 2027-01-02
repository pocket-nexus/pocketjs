import { unreachable } from "../support/assert.ts";
import type { DefId, ShapeId, SumId, TyId, UnitId } from "../support/ids.ts";
import type { FieldDef } from "./defs.ts";
import type { TypeInterner } from "./interner.ts";
import type { LiteralValue } from "./keys.ts";
import type { TyOf } from "./ty.ts";

export interface PrintTyOptions {
  /** Shows the structure of the printed type itself even when it has a name. */
  readonly expand?: boolean;
  /**
   * Nesting of object, tuple and function types without a name that is shown; deeper
   * ones are `{ … }`, `[…]` and `(…) => …`. Type arguments count too. Default 4.
   */
  readonly maxDepth?: number;
  /** The source name of a type parameter. Default `T<id>`. */
  readonly paramName?: (def: DefId) => string;
  /** The name of a generated sum type. Default `sum#<id>`. */
  readonly sumName?: (def: SumId) => string;
  /** The text for a reference to an instance of a unit, and the name inside `unitdata<…>`. Default `unit#<id>`. */
  readonly unitName?: (unit: UnitId) => string;
}

/** A longer list of literals or equal elements is cut off. */
const MAX_ITEMS = 12;
const IDENTIFIER = /^[\p{ID_Start}$_][\p{ID_Continue}$]*$/u;

/** How tightly the text of a type binds: `X[]` needs a primary, `X | Y` a member. */
type Binding = "primary" | "union" | "function";

interface Printed {
  readonly text: string;
  readonly binding: Binding;
}

/**
 * The type in TypeScript notation, for diagnostics. A named definition is printed as its
 * first name. Every cycle of types goes through a nominal shape, which has a name, and
 * its type arguments are older than it is, so printing ends.
 */
export function printTy(types: TypeInterner, id: TyId, options: PrintTyOptions = {}): string {
  return new TyPrinter(types, options).print(id, options.expand === true).text;
}

class TyPrinter {
  /** Types counted by `maxDepth` that enclose the current position. */
  private depth = 0;
  private readonly maxDepth: number;

  constructor(
    private readonly types: TypeInterner,
    private readonly options: PrintTyOptions,
  ) {
    this.maxDepth = options.maxDepth ?? 4;
  }

  print(id: TyId, expand = false): Printed {
    const t = this.types;
    const ty = t.get(id);
    switch (ty.kind) {
      case "error":
        return primary("<error>");
      case "never":
        return primary("never");
      case "unit":
        return primary("undefined");
      case "null":
        return primary("null");
      case "bool":
        return primary("boolean");
      case "int":
        return primary(`${ty.signed ? "i" : "u"}${ty.bits}`);
      case "usize":
        return primary("usize");
      case "float":
        return primary(`f${ty.bits}`);
      case "str":
        return primary("string");
      case "view":
        return primary("JSX.Element");
      case "noderef":
        return primary("NodeRef");
      case "enum": {
        const { variants, names } = t.enumDef(ty.def);
        return named(names, expand) ?? union(clip(variants.map(literalText), variants.length));
      }
      case "union": {
        const { variants, names } = t.unionDef(ty.def);
        return named(names, expand) ?? union(variants.map((v) => this.shape(v.shape, false).text));
      }
      case "newtype":
        return primary(t.newtype(ty.def).name);
      case "object":
        return this.shape(ty.shape, expand);
      case "array":
        return primary(`${this.operand(ty.elem, "primary")}[]`);
      case "fixed":
        return primary(
          this.nested("[…]", () => {
            const elem = this.print(ty.elem).text;
            const shown = Array.from({ length: Math.min(ty.len, MAX_ITEMS) }, () => elem);
            return `[${clip(shown, ty.len).join(", ")}]`;
          }),
        );
      case "tuple":
        return primary(this.nested("[…]", () => `[${this.list(ty.elems)}]`));
      case "option":
        return { text: `${this.operand(ty.inner, "union")} | ${ty.absent}`, binding: "union" };
      case "cap":
        return primary(`Cap<${this.print(ty.inner).text}, ${ty.capacity}>`);
      case "fn":
        return { text: this.nested("(…) => …", () => this.fn(ty)), binding: "function" };
      case "cell":
        return primary(`${cellName(ty)}<${this.print(ty.inner).text}>`);
      case "task":
        return primary(`Task<${this.result(ty.result)}>`);
      case "param":
        return primary(this.options.paramName?.(ty.def) ?? `T${ty.def}`);
      case "sum":
        return primary(this.options.sumName?.(ty.def) ?? `sum#${ty.def}`);
      case "unitref":
        return primary(this.unit(ty.unit));
      case "instance":
        return primary("instance");
      case "unitdata":
        return primary(`unitdata<${this.unit(ty.unit)}>`);
      default:
        return unreachable(ty, "type");
    }
  }

  private unit(unit: UnitId): string {
    return this.options.unitName?.(unit) ?? `unit#${unit}`;
  }

  private operand(id: TyId, position: "primary" | "union"): string {
    const { text, binding } = this.print(id);
    const fits = binding === "primary" || binding === position;
    return fits ? text : `(${text})`;
  }

  private shape(id: ShapeId, expand: boolean): Printed {
    const name = named(this.types.shapeNames(id), expand);
    if (name !== undefined) {
      const args = this.types.shapeDecl(id)?.args ?? [];
      return args.length === 0 ? name : primary(name.text + this.nested("<…>", () => `<${this.list(args)}>`));
    }
    const { fields, declOrder } = this.types.shape(id);
    if (fields.length === 0) return primary("{}");
    const byName = new Map(fields.map((f) => [f.name, f]));
    const body = () => {
      const members = declOrder.flatMap((name) => {
        const field = byName.get(name);
        return field === undefined ? [] : [this.field(field, this.types.isPrivate(id, field.name))];
      });
      return `{ ${members.join("; ")} }`;
    };
    return primary(this.nested("{ … }", body));
  }

  /** One more level of a type that can have several parts, which multiply with depth. */
  private nested(elided: string, print: () => string): string {
    if (this.depth >= this.maxDepth) return elided;
    this.depth++;
    const text = print();
    this.depth--;
    return text;
  }

  private list(ids: readonly TyId[]): string {
    return ids.map((id) => this.print(id).text).join(", ");
  }

  private field({ name, ty, optional, readonly }: FieldDef, isPrivate: boolean): string {
    const key = isPrivate || IDENTIFIER.test(name) ? name : literalText(name);
    return `${readonly ? "readonly " : ""}${key}${optional ? "?" : ""}: ${this.print(ty).text}`;
  }

  /** Function types do not record parameter names; positions are named `a`, `b`, … */
  private fn(ty: TyOf<"fn">): string {
    const params = ty.params.map((p, i) => `${positionName(i)}: ${this.print(p).text}`);
    const ret = this.result(ty.ret);
    return `(${params.join(", ")}) => ${ty.async ? `Promise<${ret}>` : ret}`;
  }

  private result(id: TyId): string {
    return id === this.types.unit ? "void" : this.print(id).text;
  }
}

function primary(text: string): Printed {
  return { text, binding: "primary" };
}

function union(members: readonly string[]): Printed {
  return { text: members.join(" | "), binding: members.length === 1 ? "primary" : "union" };
}

function named(names: readonly string[], expand: boolean): Printed | undefined {
  const name = names[0];
  return expand || name === undefined ? undefined : primary(name);
}

/** The source text of a literal type: a string is quoted, a number or boolean is not. */
export function literalText(value: LiteralValue): string {
  // JSON and TypeScript agree on string literal syntax.
  return typeof value === "string" ? JSON.stringify(value) : String(value);
}

function positionName(index: number): string {
  return index < 26 ? String.fromCharCode("a".charCodeAt(0) + index) : `p${index}`;
}

/** The first items of a list of `count`, and how many are left out. */
function clip(items: readonly string[], count: number): string[] {
  const shown = items.slice(0, MAX_ITEMS);
  return count > shown.length ? [...shown, `… ${count - shown.length} more`] : shown;
}

function cellName(ty: TyOf<"cell">): string {
  switch (ty.flavor) {
    case "solid-signal":
      return ty.access === "read" ? "Accessor" : ty.access === "write" ? "Setter" : "Signal";
    case "solid-memo":
      return "Accessor";
    case "vue-ref":
      return "Ref";
    case "vue-shallow-ref":
      return "ShallowRef";
    case "vue-computed":
      return ty.access === "read" ? "ComputedRef" : "WritableComputedRef";
    case "vue-reactive":
      return "Reactive";
    case "context":
      return "Context";
    default:
      return unreachable(ty.flavor, "cell flavor");
  }
}
