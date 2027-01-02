// The first step of the parser: which declarations the text has, in which order and
// where. The position of a declaration among those of its kind is its id, so every
// reference resolves from this index, whether the declaration comes before or after it.

import { unreachable } from "../support/assert.ts";
import {
  type AnyId,
  type CapId,
  type CellId,
  type FnId,
  type HandlerId,
  type Id,
  idOf,
  IndexVec,
  type ReactionId,
  type StaticId,
  type SumId,
  type TaskDefId,
  type UnitId,
} from "../support/ids.ts";
import type { ShapeDeclKind } from "../types/keys.ts";
import type { Token } from "./lex.ts";
import { type Cursor, isKey } from "./parse-cursor.ts";
import { NOMINAL_WORDS, SHAPE_DECL_KINDS } from "./parse-words.ts";

/** A type declaration whose id the TypeInterner issues later. */
export type StructPos = Id<"StructPos">;
export type EnumPos = Id<"EnumPos">;
export type UnionPos = Id<"UnionPos">;
export type NewtypePos = Id<"NewtypePos">;

export interface DeclSite {
  readonly name: string;
  /** The first token of the declaration. */
  readonly head: Token;
  /** Token position after the name. */
  readonly rest: number;
  /** What declares the shape of a struct that has a word of NOMINAL_WORDS. Null for any other declaration. */
  readonly nominal: ShapeDeclKind | null;
}

/** The declarations of one kind, in text order. */
export class DeclTable<I extends AnyId> {
  readonly sites = new IndexVec<I, DeclSite>();
  private readonly byName = new Map<string, I[]>();

  constructor(
    /** What an error message calls an entry. */
    readonly what: string,
  ) {}

  add(site: DeclSite): void {
    const id = this.sites.push(site);
    const same = this.byName.get(site.name);
    if (same === undefined) this.byName.set(site.name, [id]);
    else same.push(id);
  }

  named(name: string): readonly I[] {
    return this.byName.get(name) ?? [];
  }
}

export class DeclIndex {
  readonly structs = new DeclTable<StructPos>("struct");
  readonly enums = new DeclTable<EnumPos>("enum");
  readonly unions = new DeclTable<UnionPos>("union");
  readonly newtypes = new DeclTable<NewtypePos>("newtype");
  readonly sums = new DeclTable<SumId>("sum");
  readonly caps = new DeclTable<CapId>("capability");
  readonly units = new DeclTable<UnitId>("unit");
  readonly cells = new DeclTable<CellId>("cell");
  readonly reactions = new DeclTable<ReactionId>("reaction");
  readonly tasks = new DeclTable<TaskDefId>("task");
  readonly handlers = new DeclTable<HandlerId>("handler");
  readonly statics = new DeclTable<StaticId>("static");
  readonly fns = new DeclTable<FnId>("function");
  /** Token positions after the keyword. Nothing refers to these by name. */
  readonly externs: number[] = [];
  readonly exports: number[] = [];
  readonly entries: number[] = [];
}

const KEYWORDS = {
  struct: true, enum: true, union: true, newtype: true, sum: true, cap: true, unit: true, cell: true, reaction: true,
  task: true, handler: true, static: true, fn: true, extern: true, export: true, entry: true,
} as const;

/** Indexes the declarations from the cursor to the end. `recover` reports a failure and goes on. */
export function indexDecls(cursor: Cursor, recover: (run: () => void) => void): DeclIndex {
  const index = new DeclIndex();
  for (cursor.skipNewlines(); cursor.peek().kind !== "end"; cursor.skipNewlines()) {
    const start = cursor.position;
    recover(() => indexDecl(cursor, index));
    // Starts over from the keyword: a failure can stop anywhere in the head.
    const end = cursor.at(start, () => declEnd(cursor));
    while (cursor.position < end) cursor.next();
  }
  return index;
}

function indexDecl(cursor: Cursor, index: DeclIndex): void {
  const head = cursor.peek();
  const nominal = SHAPE_DECL_KINDS.find((kind) => cursor.takeWord(NOMINAL_WORDS[kind])) ?? null;
  const token = cursor.peek();
  const keyword = token.kind === "identifier" ? token.text : "";
  if (!isKey(KEYWORDS, keyword)) return cursor.expected("a declaration");
  if (nominal !== null && keyword !== "struct") return cursor.expected('"struct"');
  cursor.next();
  const add = <I extends AnyId>(table: DeclTable<I>, readName: () => string = () => cursor.name("a name")) => {
    const at = cursor.peek();
    const name = readName();
    const position = table.sites.length;
    if (cursor.takePunct("#") && cursor.count("the position of the declaration") !== position) {
      cursor.fail(`this is ${table.what} #${position}: a number after a name is the position among the declarations of its kind`, at);
    }
    table.add({ name, head, rest: cursor.position, nominal });
  };
  switch (keyword) {
    case "struct":
      return add(index.structs);
    case "enum":
      return add(index.enums);
    case "union":
      return add(index.unions);
    case "newtype":
      return add(index.newtypes);
    case "sum":
      return add(index.sums);
    case "cap":
      return add(index.caps, () => capName(cursor));
    case "unit":
      return add(index.units);
    case "cell":
      return add(index.cells);
    case "reaction":
      return add(index.reactions);
    case "task":
      return add(index.tasks);
    case "handler":
      return add(index.handlers);
    case "static":
      return add(index.statics);
    case "fn":
      return add(index.fns, () => fnName(cursor));
    case "extern":
      return void index.externs.push(cursor.position);
    case "export":
      return void index.exports.push(cursor.position);
    case "entry":
      return void index.entries.push(cursor.position);
    default:
      return unreachable(keyword, "declaration");
  }
}

/**
 * The position after the declaration at the cursor: behind the first line break outside
 * braces. Fails when the braces do not match, because every later declaration would be
 * taken for a part of this one.
 */
function declEnd(cursor: Cursor): number {
  const open: Token[] = [];
  for (;;) {
    const token = cursor.peek();
    const [outermost] = open;
    if (token.kind === "end") {
      return outermost === undefined ? cursor.position : cursor.fail('"{" has no matching "}"', outermost);
    }
    if (cursor.isPunct("{")) open.push(token);
    if (cursor.isPunct("}") && open.pop() === undefined) return cursor.expected("a declaration");
    cursor.next();
    if (token.kind !== "newline") continue;
    if (open.length === 0) return cursor.position;
    // No line inside braces starts like a function.
    if (cursor.isWord("fn") && cursor.isPunct("@", 1)) return cursor.expected('"}"');
  }
}

function capName(cursor: Cursor): string {
  cursor.punct("%");
  return cursor.name("the name of a capability");
}

function fnName(cursor: Cursor): string {
  cursor.punct("@");
  const quoted = cursor.peek().kind === "string";
  let name = cursor.name("the name of a function");
  while (!quoted && cursor.isPunct(".") && cursor.peek(1).kind === "identifier") {
    cursor.next();
    name += `.${cursor.name("a name")}`;
  }
  return name;
}

/** The `Ref`, `FnRef` and `CapRef` productions. */
export class RefParser {
  constructor(
    private readonly cursor: Cursor,
    readonly index: DeclIndex,
  ) {}

  ref<I extends AnyId>(table: DeclTable<I>): I {
    return this.resolve(table, () => this.cursor.name(`the name of a ${table.what}`));
  }

  fn(): FnId {
    return this.resolve(this.index.fns, () => fnName(this.cursor));
  }

  cap(): CapId {
    return this.resolve(this.index.caps, () => capName(this.cursor));
  }

  private resolve<I extends AnyId>(table: DeclTable<I>, readName: () => string): I {
    const { cursor } = this;
    const at = cursor.peek();
    const name = readName();
    const { what, sites } = table;
    if (cursor.takePunct("#")) {
      // The number is checked against the table below.
      const id = idOf<I>(cursor.count(`the position of a ${what}`));
      if (!sites.has(id)) return cursor.fail(`there is no ${what} #${id}`, at);
      const actual = sites.get(id).name;
      return actual === name ? id : cursor.fail(`${what} #${id} is named "${actual}", not "${name}"`, at);
    }
    const [id, second] = table.named(name);
    if (id === undefined) return cursor.fail(`unknown ${what} "${name}"`, at);
    if (second !== undefined) return cursor.fail(`more than one ${what} is named "${name}": add "#" and its position`, at);
    return id;
  }
}
