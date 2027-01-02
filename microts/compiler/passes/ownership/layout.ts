// Where the statements of a body are: their order, and the block each is in.

import type { MirLocalId } from "../../support/ids.ts";
import type { MirBlock, MirFn, MirStmt } from "../../mir/nodes.ts";
import { forEachDeclaredLocal, forEachNestedBlock, forEachPlace } from "../../mir/visit.ts";

export interface Position {
  readonly stmt: MirStmt;
  readonly block: MirBlock;
  /** The position in the block. */
  readonly at: number;
  /** The statement the block belongs to. Null for the block of the function. */
  readonly parent: Position | null;
  /** The number of the statement in the order of the text. */
  readonly first: number;
  /** The number of the last statement inside it. */
  readonly last: number;
}

/** Valid as long as the statements stay where they are. */
export class Layout {
  /** In the order of the text, a statement before its blocks. */
  readonly statements: readonly MirStmt[];
  private readonly positions = new Map<MirStmt, Position>();
  private readonly declaring = new Map<MirLocalId, Position>();
  /** The last statement in the order of the text that names the local. */
  private lastUses: ReadonlyMap<MirLocalId, Position> | null = null;

  constructor(private readonly fn: MirFn, block: MirBlock) {
    const found: MirStmt[] = [];
    this.visit(block, null, found);
    this.statements = found;
  }

  of(stmt: MirStmt): Position | undefined {
    return this.positions.get(stmt);
  }

  /** The statement that declares the local. Undefined for a parameter. */
  declarationOf(local: MirLocalId): Position | undefined {
    return this.declaring.get(local);
  }

  /** The statement has the block around it, or is in it. */
  isIn(position: Position, block: MirBlock): boolean {
    for (let at: Position | null = position; at !== null; at = at.parent) if (at.block === block) return true;
    return false;
  }

  /** The local is declared in a block around the statement, in the text before or after it. A parameter always is. */
  isAround(local: MirLocalId, position: Position): boolean {
    const declaration = this.declaring.get(local);
    if (declaration === undefined) return true;
    if (declaration.stmt.kind === "let" || declaration.stmt.kind === "unwrap") return this.isIn(position, declaration.block);
    // A match declares locals for the one arm the statement is in, and the others name nothing it can see.
    return declaration.first < position.first && position.first <= declaration.last;
  }

  /** The statement before this one in the same block. */
  before(stmt: MirStmt): MirStmt | undefined {
    const position = this.positions.get(stmt);
    return position?.block.stmts[position.at - 1];
  }

  /**
   * The statements from the declaration by a `let` to the last use. A use in a loop after the
   * declaration can come again, so the statements reach to the end of the loop. Nowhere else
   * is the local live.
   */
  span(local: MirLocalId): readonly MirStmt[] {
    const declaration = this.declaring.get(local);
    if (declaration === undefined) return this.statements;
    this.lastUses ??= this.findUses();
    let end = this.lastUses.get(local) ?? declaration;
    while (end.block !== declaration.block && end.parent !== null) end = end.parent;
    return this.statements.slice(declaration.first, end.last + 1);
  }

  private visit(block: MirBlock, parent: Position | null, found: MirStmt[]): void {
    for (const [at, stmt] of block.stmts.entries()) {
      const position = { stmt, block, at, parent, first: found.length, last: found.length };
      found.push(stmt);
      this.positions.set(stmt, position);
      forEachDeclaredLocal(stmt, (local) => void this.declaring.set(local, position));
      forEachNestedBlock(stmt, (nested) => this.visit(nested, position, found));
      position.last = found.length - 1;
    }
  }

  private findUses(): ReadonlyMap<MirLocalId, Position> {
    const last = new Map<MirLocalId, Position>();
    for (const stmt of this.statements) {
      const position = this.positions.get(stmt);
      forEachPlace(stmt, this.fn, ({ base }) => void (base.kind === "local" && position !== undefined && last.set(base.local, position)));
    }
    return last;
  }
}
