// The Rust names of everything the tables of a program declare. Names are given in table
// order, so the output of one program is always the same. Locals have a scope per function.

import type { CapId, CellId, EnumId, FnId, NewtypeId, ShapeId, StaticId, SumId, TyId, UnionId, UnitId } from "../../support/ids.ts";
import { bug } from "../../support/assert.ts";
import type { HostExport, MirProgram } from "../../mir/nodes.ts";
import type { LinkGroup } from "./link-groups.ts";
import { camelCase, NameScope, screamingCase, snakeCase } from "./names.ts";

/** What generated code refers to by a bare name, in the namespace of types. */
const TYPE_NAMES: readonly string[] = [
  "App", "H", "Option", "Some", "None", "Ok", "Err", "Result", "String", "Vec",
  "Clone", "Copy", "PartialEq", "Drop", "Fn", "FnMut", "FnOnce", "Iterator", "IntoIterator",
];

/** A variant of an enum, union or sum, and the fields of a variant of a sum. */
export interface VariantNames {
  readonly type: string;
  /** By the name of the variant in the layout. */
  readonly variants: ReadonlyMap<string, string>;
  readonly fields: ReadonlyMap<string, ReadonlyMap<string, string>>;
}

export class ProgramNames {
  private readonly structs = new Map<ShapeId, { readonly type: string; readonly fields: ReadonlyMap<string, string> }>();
  private readonly enums = new Map<EnumId, { readonly type: string; readonly variants: readonly string[] }>();
  private readonly unions = new Map<UnionId, VariantNames>();
  private readonly newtypes = new Map<NewtypeId, string>();
  private readonly sums = new Map<SumId, VariantNames>();
  private readonly storages = new Map<UnitId, string>();
  private readonly cells = new Map<CellId, string>();
  private readonly caps = new Map<CapId, string>();
  private readonly fns = new Map<FnId, string>();
  private readonly statics = new Map<StaticId, string>();
  private readonly methods = new Map<HostExport, string>();
  private readonly tuples = new Map<TyId, string>();
  private readonly linkGroups = new Map<LinkGroup, string>();
  private readonly typeScope = new NameScope(TYPE_NAMES, "camel");

  constructor(program: MirProgram) {
    const { types } = program;
    const scope = this.typeScope;
    for (const { shape, name, fields } of types.structs.values()) {
      this.structs.set(shape, { type: scope.unique(camelCase(name)), fields: snakeNames(fields.map((field) => field.name)) });
    }
    for (const { def, name, variantNames } of types.enums.values()) {
      const variants = new NameScope([], "camel");
      this.enums.set(def, { type: scope.unique(camelCase(name)), variants: variantNames.map((variant) => variants.unique(camelCase(variant))) });
    }
    for (const { def, name, variantNames } of types.unions.values()) {
      this.unions.set(def, { type: scope.unique(camelCase(name)), variants: camelNames(variantNames), fields: new Map() });
    }
    for (const { def, name } of types.newtypes.values()) this.newtypes.set(def, scope.unique(camelCase(name)));
    for (const { id, name, variants } of types.sums) {
      this.sums.set(id, {
        type: scope.unique(camelCase(name)),
        variants: camelNames(variants.map((variant) => variant.name)),
        fields: new Map(variants.map((variant) => [variant.name, snakeNames(variant.fields.map((field) => field.name))])),
      });
    }
    for (const { id, name, cells } of program.units) {
      this.storages.set(id, scope.unique(camelCase(`${name}-state`)));
      const fields = new NameScope();
      for (const cell of cells) this.cells.set(cell, fields.unique(snakeCase(program.cells.get(cell).name)));
    }
    // One scope for what a body names without a path: the parameter that lends a capability
    // would hide a function or a static with its name. `host` is the field of `App` that holds
    // the host, and the parameter that lends it.
    const values = new NameScope(["host"]);
    for (const { id, name } of program.fns) this.fns.set(id, values.unique(snakeCase(name)));
    for (const { id, name } of program.statics) this.statics.set(id, values.unique(screamingCase(name)));
    for (const { id, name, kind } of program.caps) this.caps.set(id, kind.kind === "host" ? "host" : values.unique(snakeCase(name)));
    const methods = new NameScope(["new", "unmount"]);
    for (const item of program.exports) if (item.kind === "fn") this.methods.set(item, methods.unique(snakeCase(item.name)));
  }

  struct(shape: ShapeId): string {
    return known(this.structs.get(shape), "struct", shape).type;
  }
  /** The field of a struct by its source name. */
  field(shape: ShapeId, name: string): string {
    return known(known(this.structs.get(shape), "struct", shape).fields.get(name), "field", name);
  }
  enum(def: EnumId): string {
    return known(this.enums.get(def), "enum", def).type;
  }
  enumVariant(def: EnumId, index: number): string {
    return known(known(this.enums.get(def), "enum", def).variants[index], "variant", index);
  }
  union(def: UnionId): VariantNames {
    return known(this.unions.get(def), "union", def);
  }
  newtype(def: NewtypeId): string {
    return known(this.newtypes.get(def), "newtype", def);
  }
  sum(def: SumId): VariantNames {
    return known(this.sums.get(def), "sum", def);
  }
  /** The struct of a tuple that is declared. No table lists the tuples: each is named when it is first mentioned. */
  tuple(id: TyId, length: number): string {
    let name = this.tuples.get(id);
    if (name === undefined) this.tuples.set(id, (name = this.typeScope.unique(`Tuple${length}`)));
    return name;
  }
  /** The struct with the lists of a group of types that hold each other, named when it is first mentioned. `owner` is a type of the group. */
  links(group: LinkGroup, owner: string): string {
    let name = this.linkGroups.get(group);
    if (name === undefined) this.linkGroups.set(group, (name = this.typeScope.unique(`${owner}Links`)));
    return name;
  }
  /** The struct that holds the cells of one instance. */
  storage(unit: UnitId): string {
    return known(this.storages.get(unit), "unit", unit);
  }
  cell(cell: CellId): string {
    return known(this.cells.get(cell), "cell", cell);
  }
  /** The field of `App` and the parameter of every function that uses the capability. */
  cap(cap: CapId): string {
    return known(this.caps.get(cap), "capability", cap);
  }
  fn(fn: FnId): string {
    return known(this.fns.get(fn), "function", fn);
  }
  static(id: StaticId): string {
    return known(this.statics.get(id), "static", id);
  }
  allStatics(): Iterable<string> {
    return this.statics.values();
  }
  /** The method of `App` for an exported function. */
  method(item: HostExport): string {
    return known(this.methods.get(item), "exported function", item.name);
  }
}

export function known<T>(value: T | undefined, what: string, id: string | number): T {
  return value ?? bug(`the ${what} ${id} has no Rust name`);
}

function snakeNames(names: readonly string[]): ReadonlyMap<string, string> {
  const scope = new NameScope();
  return new Map(names.map((name) => [name, scope.unique(snakeCase(name))]));
}

function camelNames(names: readonly string[]): ReadonlyMap<string, string> {
  const scope = new NameScope([], "camel");
  return new Map(names.map((name) => [name, scope.unique(camelCase(name))]));
}
