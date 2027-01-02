// Loops and sorts that hold a reference to an array while their body needs the storage
// the array is in.

import { unreachable } from "../../support/assert.ts";
import { op, rv } from "../../mir/construct.ts";
import type { MirStmt, Operand, Rvalue } from "../../mir/nodes.ts";
import type { MirLocalId } from "../../support/ids.ts";
import { project } from "../../mir/place.ts";
import { forEachPlace, forEachStmt } from "../../mir/visit.ts";
import { type Body, localPlace, newLocal, type OwnershipContext } from "./context.ts";
import { Edits, letValue } from "./edit.ts";

/**
 * A loop over positions, which names the element anew in each turn. The body of the loop
 * neither adds nor removes elements, so the length stays what it is before the loop. The
 * result takes the place of the loop, whose body it has.
 */
export function loopOverPositions(cx: OwnershipContext, { fn }: Pick<Body, "fn">, loop: Extract<MirStmt, { readonly kind: "forEach" }>): readonly MirStmt[] {
  const { source, item, index, span, label, body } = loop;
  if (source.kind === "const") return cx.fail("a loop over a constant", fn, loop);
  const { usize } = cx.types;
  const ty = cx.types.get(source.place.ty);
  const length = letValue(fn, "length", usize, ty.kind === "fixed" ? rv.use(op.int(ty.len, usize)) : rv.rt("seq.length", [op.read(source.place)], usize), span);
  const position = newLocal(fn, { name: "position", ty: usize, span });
  const at = op.read(localPlace(fn, position));

  const element = project(cx.env(fn), source.place, { kind: "index", index: at });
  const named: MirStmt = { kind: "let", local: item, value: elementValue(cx, { fn }, loop, element), span };
  // The array can be inside a payload, which the length has looked at, and the position is below the length.
  cx.setPresent(named);
  const declared: MirStmt[] = [named];
  if (index !== null) {
    const { ty: wanted } = fn.locals.get(index);
    declared.push({ kind: "let", local: index, value: wanted === usize ? rv.use(at) : rv.cast(at, wanted), span });
  }
  body.stmts.unshift(...declared);
  return [length, { kind: "forRange", label, local: position, from: op.int(0, usize), to: op.read(localPlace(fn, length.local)), reverse: false, body, span }];
}

function elementValue(cx: OwnershipContext, { fn }: Pick<Body, "fn">, loop: Extract<MirStmt, { readonly kind: "forEach" }>, element: Extract<Operand, { readonly kind: "read" }>["place"]): Rvalue {
  const { binding, ty } = fn.locals.get(loop.item);
  switch (binding) {
    case "ref":
    case "mut":
      return rv.ref(element, binding === "mut");
    case "value":
      return cx.copyable(ty) ? rv.use(op.read(element)) : cx.fail("a loop that owns its array holds no reference to it", fn, loop);
    default:
      return unreachable(binding, "binding");
  }
}

/** The names of elements that a loop over positions has given and nothing uses. */
export function dropUnusedElements(cx: OwnershipContext, { fn, block }: Body): void {
  const used = new Set<MirLocalId>();
  const named: MirStmt[] = [];
  forEachStmt(block, (stmt) => {
    if (cx.isPresent(stmt)) named.push(stmt);
    forEachPlace(stmt, fn, ({ base }) => void (base.kind === "local" && used.add(base.local)));
  });
  const edits = new Edits();
  for (const stmt of named) if (stmt.kind === "let" && stmt.value?.kind === "ref" && !used.has(stmt.local)) edits.replace(stmt, []);
  edits.apply(block);
}

/** The array is outside the storage while it is sorted. The body of a sort does not touch it there. */
export function sortOutside(cx: OwnershipContext, { fn }: Pick<Body, "fn">, sort: Extract<MirStmt, { readonly kind: "sortBy" }>, edits: Edits): void {
  const { target, span } = sort;
  if (!cx.defaultable(target.ty)) return cx.fail("the body of a sort needs storage that is lent to the sort", fn, sort);
  const held = letValue(fn, "sorted", target.ty, rv.take(target), span);
  const array = localPlace(fn, held.local);
  sort.target = array;
  edits.insertBefore(sort, held);
  edits.insertAfter(sort, { kind: "assign", place: target, value: rv.use(op.read(array)), span });
}
