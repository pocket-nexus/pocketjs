/**
 * An estimate of what the copies of a body cost, to compare two forms of it. The unit is one
 * allocation. A copy in a loop counts for several, and of the blocks of a branch one runs.
 */

import type { MirLocalId, TyId } from "../../support/ids.ts";
import type { TypeInterner } from "../../types/interner.ts";
import type { MirBlock, MirStmt } from "../../mir/nodes.ts";
import { forEachNestedBlock, rvalueOf } from "../../mir/visit.ts";
import { type Body, type OwnershipContext, rootLocal } from "./context.ts";
import type { Flow } from "./flow.ts";
import { usesOf } from "./uses.ts";

export interface Cost {
  /** On the path with the most copies. */
  readonly most: number;
  readonly least: number;
  /** The copies in the text of the function. */
  readonly sites: number;
}

const NOTHING: Cost = { most: 0, least: 0, sites: 0 };

export function isCheaper(a: Cost, b: Cost): boolean {
  return a.most < b.most || (a.most === b.most && a.least <= b.least && a.sites < b.sites);
}

/** The copies the body makes of a value of the locals, of a part of it, or because one of them keeps a value in its place. */
export function copiesBecauseOf(cx: OwnershipContext, { fn, block }: Body, flow: Flow, locals: ReadonlySet<MirLocalId>): Cost {
  const ofStatement = (stmt: MirStmt): Cost => {
    let own = 0;
    let sites = 0;
    for (const { operand, role, index } of usesOf(cx, fn, stmt)) {
      if (role !== "consume" || operand.kind === "const" || flow.give(operand.place, { kind: "after", stmt }, { index }) !== null) continue;
      const storages = flow.aliases.at(operand.place, stmt);
      const keepers = flow.keepers(operand.place, stmt, index);
      const named = [...storages.flatMap(({ place, via }) => [...via, rootLocal(place)]), ...keepers.flatMap(({ local, storage }) => [local, ...storage.via])];
      const value = rvalueOf(stmt);
      if (value?.kind === "use" && (stmt.kind === "let" || stmt.kind === "assign")) named.push(stmt.kind === "let" ? stmt.local : stmt.place.proj.length === 0 ? rootLocal(stmt.place) : null);
      if (!named.some((local) => local !== null && locals.has(local))) continue;
      own += cx.allocations.of(operand.place.ty);
      sites++;
    }
    return { most: own, least: own, sites };
  };
  const ofBlock = ({ stmts }: MirBlock): Cost => stmts.reduce((all, stmt) => inSequence(all, inSequence(ofStatement(stmt), inside(stmt, ofBlock))), NOTHING);
  return ofBlock(block);
}

function inSequence(a: Cost, b: Cost): Cost {
  return { most: a.most + b.most, least: a.least + b.least, sites: a.sites + b.sites };
}

/** A copy in a loop, and one of each element of an array, counts for this many. */
const SEVERAL = 8;

function inside(stmt: MirStmt, ofBlock: (block: MirBlock) => Cost): Cost {
  const blocks: Cost[] = [];
  forEachNestedBlock(stmt, (nested) => void blocks.push(ofBlock(nested)));
  if (blocks.length === 0) return NOTHING;
  const sites = blocks.reduce((all, each) => all + each.sites, 0);
  const most = Math.max(...blocks.map((each) => each.most));
  if (stmt.kind === "loop" || stmt.kind === "forRange" || stmt.kind === "forEach" || stmt.kind === "sortBy") return { most: most * SEVERAL, least: 0, sites };
  return { most, least: Math.min(...blocks.map((each) => each.least)), sites };
}

const LARGEST = 1 << 20;

/** What a copy of a value of the type allocates. */
export class Allocations {
  private readonly known = new Map<TyId, number>();

  constructor(
    private readonly types: TypeInterner,
    private readonly copyable: (ty: TyId) => boolean,
  ) {}

  of(ty: TyId): number {
    const known = this.known.get(ty);
    if (known !== undefined) return known;
    if (this.copyable(ty)) return 0;
    const { kind } = this.types.get(ty);
    // A type that is inside itself counts like the elements of an array.
    this.known.set(ty, SEVERAL);
    const sum = Math.min(this.types.children(ty).reduce((all, part) => all + this.of(part), 0), LARGEST);
    // A type without a part that allocates, such as the environment of a function, can still own memory.
    // The elements of an array are copied also where they are plain bits.
    const found = kind === "array" ? 2 + sum * SEVERAL : Math.max(sum, 1);
    this.known.set(ty, found);
    return found;
  }
}
