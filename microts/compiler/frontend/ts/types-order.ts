// The order in which the sets of a program are written in its source.
//
// The first member of an enum or union is its default value, and the same set can be
// written in two orders. The first place of the program that writes the set decides, not
// the type that is lowered first. `ts.UnionType.types` has no usable order: the checker
// sorts members by the order in which it created them, which depends on what it was asked.
import ts from "typescript";
import { aliasDeclarationOf } from "../../syntax/ts-util.ts";
import { type LiteralValue, sortLiterals } from "../../types/keys.ts";
import type { TypeEnv } from "./types-form.ts";
import { rankIn, symbolsOf, withoutParentheses, WrittenSets, type WrittenUnion } from "./types-written.ts";

export interface UnionOrder {
  /** Negative when `a` is written before `b`. Zero when the source has no order for the two. */
  compare(a: ts.Type, b: ts.Type): number;
  /** The position in the order of the program. Infinite for a union that is written nowhere. */
  readonly declaredAt: number;
}

const UNWRITTEN: UnionOrder = { compare: () => 0, declaredAt: Infinity };

export class SourceOrder {
  private readonly application: WrittenSets;
  private readonly applicationEnd: number;
  /** Searched when a set is met that the application does not write. */
  private libraries: WrittenSets | undefined;

  constructor(private readonly env: TypeEnv) {
    const files = this.files(true);
    this.application = new WrittenSets(files, 0, env.checker);
    this.applicationEnd = files.reduce((end, file) => end + file.end + 1, 0);
  }

  /**
   * The values of a literal set in the order of the first place that writes the set, in an
   * application file if there is one. The order of `compareLiterals` for a set that is
   * written nowhere, such as the type of `flag ? "a" : "b"`.
   */
  literals(values: readonly LiteralValue[]): readonly LiteralValue[] {
    const sorted = sortLiterals(values);
    if (sorted.length < 2) return sorted;
    return this.application.literals.get(sorted) ?? this.searchLibraries().literals.get(sorted) ?? sorted;
  }

  /** The order of a union of object types. */
  union(type: ts.UnionType): UnionOrder {
    const written = this.writtenUnion(type);
    if (written === undefined) return UNWRITTEN;
    return { compare: (a, b) => rankIn(written, a) - rankIn(written, b), declaredAt: written.declaredAt };
  }

  private writtenUnion(type: ts.UnionType): WrittenUnion | undefined {
    const body = type.aliasSymbol === undefined ? undefined : aliasDeclarationOf(type.aliasSymbol)?.type;
    if (body !== undefined) {
      const sets = this.env.program.isApplicationFile(body.getSourceFile()) ? this.application : this.searchLibraries();
      const own = sets.byNode.get(withoutParentheses(body));
      if (own !== undefined) return own;
    }
    return findUnion(this.application, type) ?? findUnion(this.searchLibraries(), type);
  }

  private searchLibraries(): WrittenSets {
    return (this.libraries ??= new WrittenSets(this.files(false), this.applicationEnd, this.env.checker));
  }

  private files(application: boolean): readonly ts.SourceFile[] {
    const { program } = this.env;
    return program.program
      .getSourceFiles()
      .filter((file) => !program.program.isSourceFileDefaultLibrary(file) && program.isApplicationFile(file) === application);
  }
}

/**
 * The first place that writes the type. For an instance of a generic declaration, whose
 * members share the symbols of the written ones, the first union over these symbols. For a
 * part of a union that is left by a comparison, the first union that has all its members.
 */
function findUnion({ byType, byMember }: WrittenSets, type: ts.UnionType): WrittenUnion | undefined {
  const exact = byType.get(type);
  if (exact !== undefined) return exact;
  const [symbol] = type.types.flatMap(symbolsOf);
  const candidates = ((symbol === undefined ? undefined : byMember.get(symbol)) ?? []).filter((written) =>
    type.types.every((member) => rankIn(written, member) < written.groups.length),
  );
  return candidates.find((written) => written.size === type.types.length) ?? candidates[0];
}
