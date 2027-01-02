// What the parts of the emitter share for one program: its tables, the facts of its
// types, the names, and the record of what the emitted code refers to. Types and trait
// implementations are written for what is on record alone.

import { bug } from "../../support/assert.ts";
import { recursiveFns } from "../../mir/call-cycles.ts";
import type { MirFn, MirProgram, MirStmt } from "../../mir/nodes.ts";
import { printStmt } from "../../mir/print.ts";
import type { FnId, TyId } from "../../support/ids.ts";
import { OWNED_REPR, TypeFacts } from "../../types/facts.ts";
import type { TypeInterner } from "../../types/interner.ts";
import { isPlaceOnly } from "../../types/ty.ts";
import type { Block } from "./ast.ts";
import { ProgramNames } from "./emit-names.ts";
import { TraitNeeds } from "./emit-traits.ts";
import { type LinkGroup, LinkGroups } from "./link-groups.ts";
import { forEachRoot } from "./rust-walk.ts";

/** Names generated code imports from the runtime crate. */
export const PRELUDE = ["Vec", "vec"] as const;
export type Prelude = (typeof PRELUDE)[number];

export class EmitContext {
  readonly facts: TypeFacts;
  readonly names: ProgramNames;
  readonly needs: TraitNeeds;
  readonly prelude = new Set<Prelude>();
  /** The structs, enums, unions, newtypes and sums the output names. Grows while types are written. */
  readonly nominal = new Set<TyId>();
  /** The types that hold themselves. */
  readonly links: LinkGroups;
  /** The groups of them that the output names. Grows while types are written. */
  readonly linked = new Set<LinkGroup>();
  /** The functions that check the stack when they start. */
  readonly recursive: ReadonlySet<FnId>;
  /**
   * The option types whose values are behind a link: those of the boxed fields. Every value
   * of such a type is, so that a reference to a field and one to a local have one type.
   */
  private readonly boxed = new Set<TyId>();

  constructor(
    readonly program: MirProgram,
    readonly types: TypeInterner,
  ) {
    const { sums, structs } = program.types;
    this.facts = new TypeFacts(types, OWNED_REPR, {
      fields: (id) => sums.get(id).variants.flatMap((variant) => variant.fields.map((field) => field.ty)),
    });
    this.names = new ProgramNames(program);
    this.recursive = recursiveFns(program);
    this.needs = new TraitNeeds(program, types, this.facts);
    const fields = [...[...structs.values()].flatMap((def) => def.fields), ...[...sums].flatMap((def) => def.variants.flatMap((variant) => variant.fields))];
    for (const { ty, boxed } of fields) if (boxed && types.get(ty).kind === "option") this.boxed.add(ty);
    this.links = new LinkGroups(this);
  }

  /** The option type holds its value behind a link. */
  boxedOption(ty: TyId): boolean {
    return this.boxed.has(ty);
  }

  /** The value can be copied bit by bit in the output. */
  copy(ty: TyId): boolean {
    return !isPlaceOnly(this.types.get(ty)) && this.facts.copy(ty);
  }

  /**
   * Writes the body of a function. What it imports is read from the body: a type that only
   * the declaration of a temporary named is gone with it.
   */
  body(write: () => Block): Block {
    const outside = new Set(this.prelude);
    const body = write();
    this.prelude.clear();
    for (const name of outside) this.prelude.add(name);
    forEachRoot(body, (root, isMacro) => {
      // A variable and a function can have the name of the macro.
      const name = PRELUDE.find((each) => each === root);
      if (name !== undefined && isMacro === (name === "vec")) this.prelude.add(name);
    });
    return body;
  }

  /** Stops at a statement the emitter has no Rust for. */
  fail(message: string, fn: MirFn, stmt: MirStmt | null): never {
    const where = stmt === null ? `in "${fn.name}"` : `at "${this.statement(stmt, fn)}" in "${fn.name}"`;
    return bug(`${message}, ${where}`, { pass: "emit-rust" });
  }

  /** The first line of a statement: its blocks are left out. */
  private statement(stmt: MirStmt, fn: MirFn): string {
    const text = printStmt(stmt, fn, this.program, this.types).trim();
    const end = text.indexOf("\n");
    return end < 0 ? text : text.slice(0, end);
  }
}
