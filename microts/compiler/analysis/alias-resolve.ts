// From the places of the graph (`Ref`) to access paths, in one state.

import { bug, unreachable } from "../support/assert.ts";
import type { LocalId } from "../support/ids.ts";
import type { PlaceStep } from "./alias-facts.ts";
import { atLeast, END, fromEitherEnd, type Index, indexOf, ORIGIN, shiftTerm, term, termOf, UNKNOWN } from "./alias-index.ts";
import type { Conversion, IndexExpr, Ref, RefStep } from "./alias-ops.ts";
import type { PathSpace } from "./alias-path-space.ts";
import { isSameSlot, type Path, rootPath } from "./alias-paths.ts";
import type { Alias, State } from "./alias-state.ts";

export interface Resolved {
  readonly path: Path;
  /** From the root of the path; null when a step has no form in the facts. */
  readonly steps: readonly PlaceStep[] | null;
  /** The steps lead to the payload of an option, as `Ref.lifted` and `Alias.lifted`. */
  readonly lifted: boolean;
  /** That of the `Ref`; "other" for an option of an option whose inner option is no storage either. */
  readonly conversion: Conversion;
  /** The binding aliases the place goes through, the last one first. */
  readonly chain: readonly LocalId[];
}

export function resolve(paths: PathSpace, state: State, ref: Ref): Resolved {
  const place = ref.root.kind === "global" ? paths.modulePlace(ref.root.def) : null;
  const alias = place !== null ? resolve(paths, state, place) : ref.root.kind === "local" ? state.aliases.get(ref.root.local) : undefined;
  let path = alias === undefined ? rootPath(ref.root) : alias.path;
  for (const step of ref.steps) path = addStep(paths, state, path, step);
  const own = ref.steps.flatMap((step) => placeStep(step) ?? []);
  const isComplete = ref.steps.every((step) => placeStep(step) !== null);
  const root = ref.root.kind === "local" && alias !== undefined ? [ref.root.local] : [];
  const steps = alias === undefined ? own : stepsBelow(alias, own);
  const isAliasLifted = ref.steps.length === 0 && (alias?.lifted ?? false);
  const conversion = ref.lifted && isAliasLifted ? "other" : ref.conversion;
  return { path, steps: isComplete ? steps : null, lifted: ref.lifted || isAliasLifted, conversion, chain: [...root, ...(alias?.chain ?? [])] };
}

/** The steps of a place that starts at an alias. */
export function stepsBelow({ steps, lifted }: Alias, own: readonly PlaceStep[]): readonly PlaceStep[] | null {
  return steps === null ? null : [...steps, ...(lifted && own[0]?.kind === "some" ? own.slice(1) : own)];
}

export function addStep(paths: PathSpace, state: State, path: Path, step: RefStep): Path {
  switch (step.kind) {
    case "field":
      return paths.step(path, { kind: "field", name: step.name });
    case "tupleField":
      return paths.step(path, { kind: "tupleField", index: step.index });
    case "elem":
      return paths.step(path, { kind: "elem", index: elementIndex(paths, state, path, step.index) });
    case "keyed":
      return paths.step(path, { kind: "keyed", key: elementIndex(paths, state, path, step.key) });
    case "length":
    case "presence":
      return paths.step(path, { kind: step.kind });
    case "some":
    case "variant":
      // The payload is stored in the option or the union.
      return path;
    default:
      return unreachable(step, "step");
  }
}

function placeStep(step: RefStep): PlaceStep | null {
  switch (step.kind) {
    case "field":
    case "tupleField":
    case "some":
    case "variant":
      return step;
    case "elem":
      return { kind: "elem" };
    case "keyed":
      return { kind: "keyed" };
    case "length":
    case "presence":
      return null;
    default:
      return unreachable(step, "step");
  }
}

/** The position in the array at `array`. */
export function elementIndex(paths: PathSpace, state: State, array: Path, index: IndexExpr): Index {
  const atEnd = (of: Path, offset: number): Index => (isSameSlot(of, array) ? [term(END, -1 - offset)] : UNKNOWN);
  switch (index.kind) {
    case "affine": {
      const value = intValue(state, index.base, index.offset);
      const length = index.base === null ? undefined : state.lengths.get(index.base);
      const end = length === undefined ? undefined : atEnd(length.array, length.offset + index.offset)[0];
      return end === undefined || termOf(value, END) !== undefined ? value : indexOf(...value, end);
    }
    case "length":
      return atEnd(resolve(paths, state, index.array).path, index.offset);
    case "end":
      return [term(END, index.offset)];
    case "least":
      return atLeast(index.value);
    case "eitherEnd":
      return fromEitherEnd(elementIndex(paths, state, array, index.position));
    case "computed":
    case "unknown":
      return UNKNOWN;
    default:
      return unreachable(index, "index");
  }
}

/** The value of an integer expression that is not relative to an array. */
export function valueOf(state: State, index: IndexExpr): Index {
  return index.kind === "affine" ? intValue(state, index.base, index.offset) : index.kind === "least" ? atLeast(index.value) : UNKNOWN;
}

function intValue(state: State, base: LocalId | null, offset: number): Index {
  if (!Number.isSafeInteger(offset)) return UNKNOWN;
  if (base === null) return [term(ORIGIN, offset)];
  const known = (state.ints.get(base) ?? UNKNOWN).filter((t) => t.base !== base).map((t) => (t.base === END ? bug("a variable is relative to the end of an array") : shiftTerm(t, offset)));
  return indexOf(...known, term(base, offset));
}
