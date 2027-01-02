// The order in which the sets of a program are written in its source.
//
// The first member of an enum or union is its default value, and the same set can be
// written in two orders. The first place of the program that writes the set decides, not
// the type that is lowered first. `ts.UnionType.types` has no usable order: the checker
// sorts members by the order in which it created them, which depends on what it was asked.
// The properties of a mapped type over a union have the order of that union.
import ts from "typescript";
import { aliasDeclarationOf } from "../../syntax/ts-util.ts";
import { compareLiterals, type LiteralValue, sortLiterals } from "../../types/keys.ts";
import type { FieldForm, TypeEnv } from "./types-form.ts";
import { type KeySource, keySourceOf } from "./types-internals.ts";
import { rankIn, symbolsOf, withoutParentheses, WrittenSets, type WrittenUnion } from "./types-written.ts";

export interface UnionOrder {
  /** Negative when `a` is written before `b`. Zero when the source has no order for the two. */
  compare(a: ts.Type, b: ts.Type): number;
  /** The position in the order of the program. Infinite for a union that is written nowhere. */
  readonly declaredAt: number;
}

interface Library {
  readonly file: ts.SourceFile;
  readonly start: number;
}

const UNWRITTEN: UnionOrder = { compare: () => 0, declaredAt: Infinity };

export class SourceOrder {
  private readonly application: WrittenSets;
  private readonly libraries: readonly Library[];
  /** The sets of the library files that were searched. */
  private readonly searched = new Map<ts.SourceFile, WrittenSets>();
  /** The texts a library file writes with an escape. */
  private readonly escaped = new Map<ts.SourceFile, ReadonlySet<string>>();

  constructor(private readonly env: TypeEnv) {
    const { program } = env;
    const files = program.program.getSourceFiles().filter((file) => !program.program.isSourceFileDefaultLibrary(file));
    const own = files.filter((file) => program.isApplicationFile(file));
    this.application = new WrittenSets(own, 0, env.checker);
    let start = own.reduce((end, file) => end + file.end + 1, 0);
    this.libraries = files.flatMap((file) => {
      if (program.isApplicationFile(file)) return [];
      const library = { file, start };
      start += file.end + 1;
      return [library];
    });
  }

  /**
   * The values of a literal set in the order of the first place that writes the set, in an
   * application file if there is one. The order of `compareLiterals` for a set that is
   * written nowhere, such as the type of `flag ? "a" : "b"`.
   */
  literals(values: readonly LiteralValue[]): readonly LiteralValue[] {
    const sorted = sortLiterals(values);
    if (sorted.length < 2) return sorted;
    const own = this.application.literals.get(sorted);
    if (own !== undefined) return own;
    const texts = sorted.filter((value) => typeof value === "string");
    for (const library of this.libraries) {
      if (!texts.every((text) => this.writes(library.file, text))) continue;
      const written = this.search(library).literals.get(sorted);
      if (written !== undefined) return written;
    }
    return sorted;
  }

  /** The order of a union of object types. */
  union(type: ts.UnionType): UnionOrder {
    const written = this.writtenUnion(type);
    if (written === undefined) return UNWRITTEN;
    return { compare: (a, b) => rankIn(written, a) - rankIn(written, b), declaredAt: written.declaredAt };
  }

  /** The properties of an object type in the order of the source. */
  fields(type: ts.Type, fields: readonly FieldForm[]): readonly FieldForm[] {
    if (fields.length < 2 || !hasKeysOfUnion(type)) return fields;
    const keys = this.keysOf(type);
    const rank = ({ name }: FieldForm): number => keys.indexOf(name);
    return [...fields].sort((a, b) => rank(a) - rank(b) || compareLiterals(a.name, b.name));
  }

  /** The names of the properties: for `Pick` in the order of the object they come from, for `Record` in that of the set of keys. */
  private keysOf(type: ts.Type): readonly LiteralValue[] {
    if (type.isIntersection()) return type.types.flatMap((part) => this.keysOf(part));
    const { checker } = this.env;
    const names = checker.getPropertiesOfType(type).map(({ name }) => name);
    const keys: KeySource | null = keySourceOf(type);
    if (keys === null) return names;
    return keys.object === null ? this.literals(names) : this.keysOf(keys.object).filter((name) => typeof name === "string" && names.includes(name));
  }

  private writtenUnion(type: ts.UnionType): WrittenUnion | undefined {
    const body = type.aliasSymbol === undefined ? undefined : aliasDeclarationOf(type.aliasSymbol)?.type;
    if (body !== undefined) {
      const file = body.getSourceFile();
      const library = this.libraries.find((other) => other.file === file);
      const sets = this.env.program.isApplicationFile(file) ? this.application : library && this.search(library);
      const own = sets?.byNode.get(withoutParentheses(body));
      if (own !== undefined) return own;
    }
    const own = findUnion([this.application], type);
    if (own !== undefined) return own;
    // A file that writes the union declares a member, or has the names of the declarations of all of them.
    const declared = type.types.map((member) => symbolsOf(member).flatMap((symbol) => symbol.declarations ?? []));
    if (declared.some((nodes) => nodes.length === 0)) return undefined;
    const writes = (file: ts.SourceFile): boolean =>
      declared.every((nodes) => nodes.some((node) => node.getSourceFile() === file || nameAround(node).some((name) => file.text.includes(name))));
    return findUnion(this.libraries.filter(({ file }) => writes(file)).map((library) => this.search(library)), type);
  }

  /**
   * Whether the file can hold a literal of this text. The search of a file asks the checker
   * for the type of every set in it, so a file without one of the texts is left out.
   */
  private writes(file: ts.SourceFile, text: string): boolean {
    if (file.text.includes(text)) return true;
    let escaped = this.escaped.get(file);
    if (escaped === undefined) {
      escaped = escapedTexts(file);
      this.escaped.set(file, escaped);
    }
    return escaped.has(text);
  }

  private search({ file, start }: Library): WrittenSets {
    const known = this.searched.get(file);
    if (known !== undefined) return known;
    const sets = new WrittenSets([file], start, this.env.checker);
    this.searched.set(file, sets);
    return sets;
  }
}

/**
 * The first place that writes the type. For an instance of a generic declaration, whose
 * members share the symbols of the written ones, the first union over these symbols. For a
 * part of a union that is left by a comparison, the first union that has all its members.
 */
function findUnion(sets: readonly WrittenSets[], type: ts.UnionType): WrittenUnion | undefined {
  for (const { byType } of sets) {
    const exact = byType.get(type);
    if (exact !== undefined) return exact;
  }
  const [symbol] = type.types.flatMap(symbolsOf);
  if (symbol === undefined) return undefined;
  const candidates = sets
    .flatMap(({ byMember }) => byMember.get(symbol) ?? [])
    .filter((written) => type.types.every((member) => rankIn(written, member) < written.groups.length));
  return candidates.find((written) => written.size === type.types.length) ?? candidates[0];
}

/** The values of the string literals whose source text is not their value: `"caf\\u00e9"`. */
function escapedTexts(file: ts.SourceFile): ReadonlySet<string> {
  const out = new Set<string>();
  if (!file.text.includes("\\")) return out;
  const visit = (node: ts.Node): void => {
    if (ts.isStringLiteralLike(node) && !node.getText(file).includes(node.text)) out.add(node.text);
    ts.forEachChild(node, visit);
  };
  visit(file);
  return out;
}

/** The name of the declaration, or of the one around an object type without a name. */
function nameAround(node: ts.Node): readonly string[] {
  for (let at: ts.Node | undefined = node; at !== undefined; at = at.parent) {
    if ((ts.isTypeAliasDeclaration(at) || ts.isInterfaceDeclaration(at) || ts.isClassDeclaration(at)) && at.name !== undefined) return [at.name.text];
  }
  return [];
}

function hasKeysOfUnion(type: ts.Type): boolean {
  return type.isIntersection() ? type.types.some(hasKeysOfUnion) : keySourceOf(type) !== null;
}
