// Which writes end the narrowing of a place. The value of a place is what its slot holds, or
// for an accessor property what the getter returns. A write ends the narrowing when it can
// give the slot, or a slot around it, another value; for a getter, when it can change
// something the getter reads.

import { walkFn } from "../hir/visit.ts";
import { bug, unreachable } from "../support/assert.ts";
import type { DefId } from "../support/ids.ts";
import { runsCode } from "./alias-build-exprs.ts";
import type { Context, WriteRecord } from "./alias-context.ts";
import { movesElements } from "./alias-edits.ts";
import { replay } from "./alias-flow.ts";
import { type Place, prefixesOf, refAt, refStep } from "./alias-narrow-places.ts";
import { mapIndices, type Path, relate, type Root, rootPath, type Tail } from "./alias-paths.ts";
import { addStep, resolve } from "./alias-resolve.ts";
import type { Solution } from "./alias-solve.ts";
import type { State } from "./alias-state.ts";

export type Ending =
  | { readonly kind: "no" }
  | { readonly kind: "yes" }
  /** Only when the element at the place can be absent: the write can add it. */
  | { readonly kind: "absent"; readonly element: Place };

const NO: Ending = { kind: "no" };
const YES: Ending = { kind: "yes" };

/** What decides the result of a getter, in the getter's names. */
interface Reads {
  /** The value or the object at the path decides which result it is. */
  readonly used: readonly Path[];
  /** The object at the path is the result. */
  readonly returned: readonly Path[];
  /** The getter runs code that can read any module-level binding. */
  readonly anyShared: boolean;
}

export class Endings {
  private readonly context: Context;
  private readonly reads = new Map<DefId, Reads>();
  private readonly running: ReadonlySet<DefId>;
  private readonly unstable: ReadonlySet<DefId>;

  constructor(private readonly solution: Solution) {
    this.context = solution.context;
    this.running = this.reaching((expr) => runsCode(expr), false);
    this.unstable = this.reaching((expr) => expr.kind === "intrinsic" && (expr.op === "host.random" || expr.op === "host.now"), true);
  }

  /** A call of the function runs an operation that can run any code. */
  runsAnyCode(def: DefId): boolean {
    return this.running.has(def);
  }

  /** The getter on the way to the place that can return another value each time, if there is one. */
  unstableGetter(place: Place): DefId | null {
    for (const { step } of prefixesOf(place)) if (step?.kind === "getter" && this.unstable.has(step.def)) return step.def;
    return null;
  }

  /** `state` is the one before the operation that writes. */
  of(place: Place, record: WriteRecord, state: State): Ending {
    const write = { ...record, path: this.ownName(record.path) };
    for (const at of prefixesOf(place)) {
      const { step, parent } = at;
      if (step?.kind === "getter" && parent !== null && this.changesGetter(step.def, parent, at !== place, write, state)) return YES;
    }
    const path = this.pathOf(place, state);
    const above = path === null ? null : (relate(write.path, path)?.above ?? null);
    return above === null ? NO : endingOf(place, write, above);
  }

  /** A variable that a function argument and this function both captured has two roots. */
  private ownName(path: Path): Path {
    const { paths, closures } = this.context;
    const { root } = path;
    return root.kind === "foreign" ? { ...path, root: paths.roots.ofLocal(closures.isPromoted(root.local) ? "cell" : "local", root.local) } : path;
  }

  private changesGetter(def: DefId, receiver: Place, isPrefix: boolean, { path: written, effect }: WriteRecord, state: State): boolean {
    const isShared = written.root.kind !== "local";
    const object = this.pathOf(receiver, state);
    // A part of an object that the getter made, or an object no path leads to.
    const isNew = isPrefix && this.context.summary(def)?.returned.kind !== "place";
    if (isNew || (object === null && receiver.root !== null)) return isShared || object === null || relate(written, object) !== null;
    const { used, returned, anyShared } = this.readsOf(def);
    if (anyShared && isShared) return true;
    const overlap = (read: Path): ReturnType<typeof relate> => {
      const path = this.inCaller(read, object);
      return path === null ? null : relate(written, path);
    };
    if (used.some((read) => overlap(read) !== null)) return true;
    return returned.some((read) => {
      const above = overlap(read)?.above ?? null;
      return above !== null && (effect === "slot" || above.deep || above.steps.length > 0);
    });
  }

  /** The slot of the place; null when no path of the graph leads to it. */
  private pathOf(place: Place, state: State): Path | null {
    const { paths } = this.context;
    if (place.parent === null || place.step === null) return place.root === null ? null : resolve(paths, state, refAt(place.root, [])).path;
    const object = this.pathOf(place.parent, state);
    const { step } = place;
    if (step.kind === "getter") {
      const returned = this.context.summary(step.def)?.returned;
      return returned?.kind === "place" ? this.inCaller(returned.path, object) : null;
    }
    const next = refStep(step);
    return object === null || next === null ? null : addStep(paths, state, object, next);
  }

  /** A path of a getter, whose only parameter is the receiver. Null when it starts at a variable of the getter. */
  private inCaller(path: Path, receiver: Path | null): Path | null {
    const moved = mapIndices(path, (index) => index.filter(({ base }) => base < 0));
    if (path.root.kind !== "local") return moved;
    return receiver === null ? null : this.context.paths.extend(receiver, moved);
  }

  private readsOf(id: DefId): Reads {
    let reads = this.reads.get(id);
    if (reads === undefined) this.reads.set(id, (reads = this.collectReads(id)));
    return reads;
  }

  private collectReads(id: DefId): Reads {
    const { fn, result } = this.solution.functions.find((solved) => solved.fn.def.id === id) ?? bug("a getter was not analysed");
    const { program, closures, paths } = this.context;
    const used: Path[] = [];
    const returned: Path[] = [];
    let anyShared = false;
    replay(this.context, fn, result.starts, ({ op, events }) => {
      for (const event of events) {
        if (event.kind === "call") anyShared = true;
        else if (event.kind === "read" && (event.path.root.kind !== "local" || fn.outer.has(event.path.root.local))) (op.kind === "return" ? returned : used).push(event.path);
      }
    });
    // The graph does not have the reads of variables that hold no object.
    const shared = (root: Root): void => void used.push(rootPath(root));
    for (const owner of fn.body.owners) {
      const def = program.defs.get(owner);
      if (def.kind !== "fn") continue;
      walkFn(def, {
        enterExpr(expr) {
          if (expr.kind === "global" && !paths.holdsObjects(expr.ty)) shared(paths.roots.global(expr.def));
          else if (expr.kind === "local" && closures.isPromoted(expr.local)) shared(paths.roots.ofLocal("cell", expr.local));
          else if (expr.kind.startsWith("vue.")) anyShared = true;
        },
      });
    }
    return { used, returned, anyShared };
  }

  /** The functions in which, or in a function they call, an expression passes the test. */
  private reaching(test: (expr: Parameters<typeof runsCode>[0]) => boolean, withExterns: boolean): ReadonlySet<DefId> {
    const { program } = this.context;
    const out = new Set<DefId>();
    const isIn = (id: DefId): boolean => {
      const def = program.defs.get(id);
      let isFound = withExterns && def.kind === "externFn";
      if (def.kind === "fn") walkFn(def, { enterExpr: (expr) => void (test(expr) && (isFound = true)) });
      return isFound;
    };
    const { functions } = this.solution;
    for (const { fn } of functions) if ([...fn.body.owners, ...fn.callees].some(isIn)) out.add(fn.def.id);
    for (let size = -1; size !== out.size; ) {
      size = out.size;
      for (const { fn } of functions) if (fn.callees.some((callee) => out.has(callee))) out.add(fn.def.id);
    }
    return out;
  }
}

/** `above` leads from the slot or array that is written to the slot of the place. */
function endingOf(place: Place, { effect, change }: WriteRecord, above: Tail): Ending {
  const [first] = above.steps;
  switch (effect) {
    case "slot":
      return YES;
    case "move":
      return above.deep || (first?.kind === "elem" && movesElements(change, first.index)) ? YES : NO;
    case "append": {
      if (above.deep) return YES;
      if (first?.kind !== "elem") return NO;
      // The steps behind a getter are not those of the place.
      if (prefixesOf(place).some(({ step }) => step?.kind === "getter")) return YES;
      // The prefix of the place that is the element. A name of the element itself was made while the element was there.
      let element: Place | null = place;
      for (let i = 1; i < above.steps.length && element !== null; i++) element = element.parent;
      return element === null || element.parent === null ? NO : { kind: "absent", element };
    }
    default:
      return unreachable(effect, "effect");
  }
}
