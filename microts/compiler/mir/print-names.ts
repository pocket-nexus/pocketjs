// How the text form refers to the entries of the program tables.

import type {
  AnyId,
  CapId,
  CellId,
  EnumId,
  FnId,
  HandlerId,
  IndexVec,
  NewtypeId,
  ReactionId,
  ShapeId,
  StaticId,
  SumId,
  TaskDefId,
  UnionId,
  UnitId,
} from "../support/ids.ts";
import type { MirProgram } from "./nodes.ts";

interface Named {
  readonly name: string;
}

/** The tables a reference can lead to. A `MirProgram` and a `MirBuilder` both qualify. */
export interface PrintTables
  extends Pick<MirProgram, "types" | "caps" | "cells" | "reactions" | "tasks" | "handlers" | "fns" | "statics"> {
  readonly units: IndexVec<UnitId, Named>;
}

export type NominalKind = "struct" | "enum" | "union" | "newtype" | "sum";

const IDENTIFIER = /^[\p{ID_Start}$_][\p{ID_Continue}$]*$/u;

/**
 * Words with a meaning where a type, an operand or an rvalue starts. A nominal type with
 * such a name is referred to in the long form.
 */
export const RESERVED_TYPE_NAMES: ReadonlySet<string> = new Set([
  // Types
  "error", "never", "unit", "null", "bool", "i8", "i16", "i32", "i64", "u8", "u16", "u32", "u64", "usize", "f32", "f64", "str",
  "cap", "unitref", "unitdata", "instance", "task", "noderef", "view", "fn", "async", "cellref", "param", "struct", "enum", "union", "newtype", "sum",
  // Bindings: `&mut` comes before a type
  "mut",
  // Operands
  "read", "copy", "move", "true", "false", "none", "nan", "inf", "singleton",
  // Rvalues
  "not", "neg", "bitNot", "add", "sub", "mul", "div", "rem", "bitAnd", "bitOr", "bitXor", "shl", "shr", "ushr",
  "eq", "ne", "lt", "le", "gt", "ge", "cast", "make", "array", "call", "rt", "await", "ref", "take", "replace", "clone",
]);

/** A name as an identifier, or in quotes when it is not one. */
export function nameText(name: string): string {
  return IDENTIFIER.test(name) ? name : quote(name);
}

/** Function names may be dotted: nothing that follows a function reference starts with a ".". */
function pathText(name: string): string {
  return name.split(".").every((part) => IDENTIFIER.test(part)) ? name : quote(name);
}

/** JSON string syntax: every line break is escaped, including the two JSON allows in a string. */
export function quote(text: string): string {
  return JSON.stringify(text).replaceAll("\u2028", "\\u2028").replaceAll("\u2029", "\\u2029");
}

/** References to the entries of one table. */
class RefTable<I extends AnyId> {
  private readonly names = new Map<I, string>();
  /** In a dense table the position is the id. An interner id says nothing to a reader of the text. */
  private readonly positions = new Map<I, number>();
  private readonly uses = new Map<string, number>();

  constructor(
    entries: Iterable<readonly [I, Named]>,
    private readonly text: (name: string) => string = nameText,
  ) {
    for (const [id, { name }] of entries) {
      this.positions.set(id, this.names.size);
      this.names.set(id, name);
      this.uses.set(name, (this.uses.get(name) ?? 0) + 1);
    }
  }

  /** The name, with the position when another entry has the same name. An id outside the table is `_#id`. */
  ref(id: I): string {
    return this.isUnique(id) ? this.name(id) : this.long(id);
  }

  long(id: I): string {
    return `${this.name(id)}#${this.positions.get(id) ?? id}`;
  }

  isUnique(id: I): boolean {
    const name = this.names.get(id);
    return name !== undefined && this.uses.get(name) === 1;
  }

  rawNames(): Iterable<string> {
    return this.names.values();
  }

  rawName(id: I): string | undefined {
    return this.names.get(id);
  }

  private name(id: I): string {
    return this.text(this.names.get(id) ?? "_");
  }
}

export class MirNames {
  private readonly caps: RefTable<CapId>;
  private readonly fns: RefTable<FnId>;
  private readonly units: RefTable<UnitId>;
  private readonly cells: RefTable<CellId>;
  private readonly reactions: RefTable<ReactionId>;
  private readonly tasks: RefTable<TaskDefId>;
  private readonly handlers: RefTable<HandlerId>;
  private readonly statics: RefTable<StaticId>;
  private readonly structs: RefTable<ShapeId>;
  private readonly enums: RefTable<EnumId>;
  private readonly unions: RefTable<UnionId>;
  private readonly newtypes: RefTable<NewtypeId>;
  private readonly sums: RefTable<SumId>;
  /** How many nominal types of any kind have a name. */
  private readonly nominalUses = new Map<string, number>();

  constructor(private readonly tables: PrintTables) {
    this.caps = new RefTable(tables.caps.entries());
    this.fns = new RefTable(tables.fns.entries(), pathText);
    this.units = new RefTable(tables.units.entries());
    this.cells = new RefTable(tables.cells.entries());
    this.reactions = new RefTable(tables.reactions.entries());
    this.tasks = new RefTable(tables.tasks.entries());
    this.handlers = new RefTable(tables.handlers.entries());
    this.statics = new RefTable(tables.statics.entries());
    this.structs = new RefTable(tables.types.structs.entries());
    this.enums = new RefTable(tables.types.enums.entries());
    this.unions = new RefTable(tables.types.unions.entries());
    this.newtypes = new RefTable(tables.types.newtypes.entries());
    this.sums = new RefTable(tables.types.sums.entries());
    for (const table of [this.structs, this.enums, this.unions, this.newtypes, this.sums]) {
      for (const name of table.rawNames()) this.nominalUses.set(name, (this.nominalUses.get(name) ?? 0) + 1);
    }
  }

  cap(id: CapId): string {
    return `%${this.caps.ref(id)}`;
  }

  fn(id: FnId): string {
    return `@${this.fns.ref(id)}`;
  }

  unit(id: UnitId): string {
    return this.units.ref(id);
  }

  cell(id: CellId): string {
    return this.cells.ref(id);
  }

  reaction(id: ReactionId): string {
    return this.reactions.ref(id);
  }

  task(id: TaskDefId): string {
    return this.tasks.ref(id);
  }

  handler(id: HandlerId): string {
    return this.handlers.ref(id);
  }

  static(id: StaticId): string {
    return this.statics.ref(id);
  }

  struct(id: ShapeId): string {
    return this.nominal("struct", this.structs, id);
  }

  enum(id: EnumId): string {
    return this.nominal("enum", this.enums, id);
  }

  union(id: UnionId): string {
    return this.nominal("union", this.unions, id);
  }

  newtype(id: NewtypeId): string {
    return this.nominal("newtype", this.newtypes, id);
  }

  sum(id: SumId): string {
    return this.nominal("sum", this.sums, id);
  }

  /** The name of an enum variant; null when the layout is missing or gives the name twice. */
  enumVariant(id: EnumId, variant: number): string | null {
    const names = this.tables.types.enums.tryGet(id)?.variantNames ?? [];
    const name = names[variant];
    return name !== undefined && names.indexOf(name) === names.lastIndexOf(name) ? name : null;
  }

  /** In a declaration the keyword gives the kind, so the position appears only when the name repeats. */
  structDecl(id: ShapeId, withPosition: boolean): string {
    return withPosition ? this.structs.long(id) : this.structs.ref(id);
  }

  enumDecl(id: EnumId): string {
    return this.enums.ref(id);
  }

  unionDecl(id: UnionId): string {
    return this.unions.ref(id);
  }

  newtypeDecl(id: NewtypeId): string {
    return this.newtypes.ref(id);
  }

  sumDecl(id: SumId): string {
    return this.sums.ref(id);
  }

  /** The name alone when no other nominal type and no keyword has it, else `kind name#position`. */
  private nominal<I extends AnyId>(kind: NominalKind, table: RefTable<I>, id: I): string {
    const name = table.rawName(id);
    const short = name !== undefined && this.nominalUses.get(name) === 1 && !RESERVED_TYPE_NAMES.has(name);
    return short ? nameText(name) : `${kind} ${table.long(id)}`;
  }
}
