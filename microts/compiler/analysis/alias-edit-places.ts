// An edit of an array in one state: the change of its positions, and the element it takes out.

import { unreachable } from "../support/assert.ts";
import { type Change, LAST_INDEX, REMOVE_FIRST, REMOVE_LAST } from "./alias-edits.ts";
import { isNotNegative } from "./alias-index.ts";
import type { EditOp } from "./alias-ops.ts";
import type { PathSpace } from "./alias-path-space.ts";
import { type Path, SOME_ELEMENT } from "./alias-paths.ts";
import { elementIndex } from "./alias-resolve.ts";
import type { State } from "./alias-state.ts";

/** The slot whose object the operation takes out of the array. */
export function removedElement(paths: PathSpace, state: State, { edit, result }: EditOp, array: Path): Path | null {
  if (result === null) return null;
  switch (edit.kind) {
    case "pop":
      return paths.step(array, { kind: "elem", index: LAST_INDEX });
    case "shift":
      return paths.step(array, { kind: "elem", index: REMOVE_FIRST.at });
    case "remove":
      return paths.step(array, edit.range ? SOME_ELEMENT : { kind: "elem", index: elementIndex(paths, state, array, edit.at) });
    case "append":
    case "insert":
    case "clear":
    case "truncate":
    case "reverse":
    case "permute":
      // Their result is no element of the array.
      return null;
    default:
      return unreachable(edit, "edit");
  }
}

/** The change of the array with the positions of the state. */
export function changeOf(paths: PathSpace, state: State, { edit }: EditOp, array: Path): Change {
  switch (edit.kind) {
    case "append":
    case "clear":
    case "truncate":
    case "reverse":
    case "permute":
      return edit;
    case "pop":
      return REMOVE_LAST;
    case "shift":
      return REMOVE_FIRST;
    case "insert":
      return { kind: "insert", at: elementIndex(paths, state, array, edit.at), count: edit.count };
    case "remove": {
      const at = elementIndex(paths, state, array, edit.at);
      return { kind: "remove", at, count: edit.count, inserted: edit.inserted, mayMiss: !edit.range && !isNotNegative(at) };
    }
    default:
      return unreachable(edit, "edit");
  }
}
