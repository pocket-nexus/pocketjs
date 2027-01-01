// Access paths: a root and the steps from it to one storage slot.
//
// A path names storage of the output. The payload of an option and of a union member is
// stored in the option or the union itself, so a path has no step for either; the element
// of a tuple is an element with a constant index.
//
// A type that contains itself has paths of any length. A path passes one type at most
// twice; where a third occurrence would begin, the path ends and is `deep`: it stands for
// the slot it names and for every slot below it. This bounds the number of paths of a
// program, and a deep path is never used where the exact slot matters.

import { unreachable } from "../support/assert.ts";
import type { DefId, LocalId, TyId } from "../support/ids.ts";
import type { HirProgram } from "../hir/nodes.ts";
import type { TypeInterner } from "../types/interner.ts";
import { hull, type Index, mayEqual, mustEqual, sameBases, sameTerms, UNKNOWN, widened } from "./alias-index.ts";

// ------------------------------------------------------------------------------------
// Roots
// ------------------------------------------------------------------------------------

export type Root = { readonly id: number } & RootKind;

type RootKind =
  /** A variable or a temporary of the function; in a lambda also a captured variable. */
  | { readonly kind: "local"; readonly local: LocalId }
  /** A variable that is a cell of its setup scope (`ClosureFacts.isPromoted`). */
  | { readonly kind: "cell"; readonly local: LocalId }
  /** A variable a function argument captured, as the function that calls the argument sees it. */
  | { readonly kind: "foreign"; readonly local: LocalId }
  | { readonly kind: "global"; readonly def: DefId }
  /** The result of a function. */
  | { readonly kind: "ret"; readonly def: DefId }
  /** What a root of the caller held when the function was entered. No code reads it by this name. */
  | { readonly kind: "old"; readonly of: Root }
  /** Storage the analysis knows nothing about: what a dialect operation or a host keeps. */
  | { readonly kind: "opaque" };

/** One object per root, so that roots compare by identity. */
export class Roots {
  readonly opaque: Root = { kind: "opaque", id: 0 };
  private count = 1;
  private readonly tables = {
    local: new Map<LocalId, Root>(),
    cell: new Map<LocalId, Root>(),
    foreign: new Map<LocalId, Root>(),
  };
  private readonly globals = new Map<DefId, Root>();
  private readonly results = new Map<DefId, Root>();
  private readonly snapshots = new Map<Root, Root>();

  ofLocal(kind: "local" | "cell" | "foreign", local: LocalId): Root {
    return this.intern(this.tables[kind], local, (id) => ({ kind, local, id }));
  }

  global(def: DefId): Root {
    return this.intern(this.globals, def, (id) => ({ kind: "global", def, id }));
  }

  old(of: Root): Root {
    return this.intern(this.snapshots, of, (id) => ({ kind: "old", of, id }));
  }

  ret(def: DefId): Root {
    return this.intern(this.results, def, (id) => ({ kind: "ret", def, id }));
  }

  private intern<K>(table: Map<K, Root>, key: K, make: (id: number) => Root): Root {
    let root = table.get(key);
    if (root === undefined) table.set(key, (root = make(this.count++)));
    return root;
  }
}

// ------------------------------------------------------------------------------------
// Paths
// ------------------------------------------------------------------------------------

export type Step =
  | { readonly kind: "field"; readonly name: string }
  | { readonly kind: "elem"; readonly index: Index }
  /** A property selected by an enum value; the key is an index relative to the variable that holds it. */
  | { readonly kind: "keyed"; readonly key: Index }
  /** A variable in the environment of a closure value. */
  | { readonly kind: "capture"; readonly local: LocalId }
  /** The length of an array: no object, and disjoint from the elements. */
  | { readonly kind: "length" };

export interface Path {
  readonly root: Root;
  readonly steps: readonly Step[];
  /** The path stands for its slot and for every slot below it. */
  readonly deep: boolean;
}

export function rootPath(root: Root): Path {
  return { root, steps: [], deep: false };
}

/** What is left of the longer of two paths. */
export interface Tail {
  readonly steps: readonly Step[];
  readonly deep: boolean;
}

export interface Relation {
  /** The common part is the same slot in every execution, and neither path is deep. */
  readonly must: boolean;
  /** The first path can be the second one or contain it: the steps from the first to the second. */
  readonly above: Tail | null;
  /** The second path can be the first one or contain it: the steps from the second to the first. */
  readonly below: Tail | null;
}

/** How two paths overlap; null when they are disjoint in every execution. */
export function relate(a: Path, b: Path): Relation | null {
  if (a.root !== b.root) return null;
  const shared = Math.min(a.steps.length, b.steps.length);
  let must = !a.deep && !b.deep;
  for (let i = 0; i < shared; i++) {
    const s = a.steps[i];
    const t = b.steps[i];
    if (s === undefined || t === undefined) break;
    const same = compareSteps(s, t);
    if (same === "no") return null;
    if (same === "may") must = false;
  }
  const above = a.steps.length <= b.steps.length ? { steps: b.steps.slice(a.steps.length), deep: a.deep || b.deep } : b.deep ? ANYTHING : null;
  const below = b.steps.length <= a.steps.length ? { steps: a.steps.slice(b.steps.length), deep: a.deep || b.deep } : a.deep ? ANYTHING : null;
  return { must, above, below };
}

const ANYTHING: Tail = { steps: [], deep: true };

function compareSteps(a: Step, b: Step): "must" | "may" | "no" {
  switch (a.kind) {
    case "field":
      return b.kind === "field" ? (a.name === b.name ? "must" : "no") : b.kind === "keyed" ? "may" : "no";
    case "keyed":
      return b.kind === "keyed" ? compareIndices(a.key, b.key) : b.kind === "field" ? "may" : "no";
    case "elem":
      return b.kind === "elem" ? compareIndices(a.index, b.index) : "no";
    case "capture":
      return b.kind === "capture" && a.local === b.local ? "must" : "no";
    case "length":
      return b.kind === "length" ? "must" : "no";
    default:
      return unreachable(a, "step");
  }
}

function compareIndices(a: Index, b: Index): "must" | "may" | "no" {
  return mustEqual(a, b) ? "must" : mayEqual(a, b) ? "may" : "no";
}

export function isStrict({ steps, deep }: Tail): boolean {
  return steps.length > 0 || deep;
}

/** The paths are one slot in every execution. */
export function isSameSlot(a: Path, b: Path): boolean {
  const relation = a.steps.length === b.steps.length ? relate(a, b) : null;
  return relation !== null && relation.must;
}

/** `b` is the slot `a` or below it in every execution. */
export function contains(a: Path, b: Path): boolean {
  if (a.steps.length > b.steps.length || a.deep) return false;
  const relation = relate(a, { ...b, deep: false });
  return relation !== null && relation.must;
}

/** Every index on the path is exact. */
export function isExactPath({ steps, deep }: Path): boolean {
  return !deep && steps.every((step) => relateToItself(step));
}

function relateToItself(step: Step): boolean {
  return step.kind === "elem" ? mustEqual(step.index, step.index) : step.kind === "keyed" ? mustEqual(step.key, step.key) : true;
}

// ------------------------------------------------------------------------------------
// Structure
// ------------------------------------------------------------------------------------

/** The paths have the same steps when the values of their indices are left out. */
function sameShape(a: Path, b: Path, indices: (a: Index, b: Index) => boolean): boolean {
  if (a === b) return true;
  if (a.root !== b.root || a.deep !== b.deep || a.steps.length !== b.steps.length) return false;
  for (let i = a.steps.length - 1; i >= 0; i--) {
    const s = a.steps[i];
    const t = b.steps[i];
    if (s === t) continue;
    if (s === undefined || t === undefined || s.kind !== t.kind) return false;
    if (s.kind === "elem" && t.kind === "elem") {
      if (!indices(s.index, t.index)) return false;
    } else if (s.kind === "keyed" && t.kind === "keyed") {
      if (!indices(s.key, t.key)) return false;
    } else if (compareSteps(s, t) !== "must") return false;
  }
  return true;
}

/** A number that is the same for the same paths. */
export function hashPath({ root, steps, deep }: Path): number {
  let hash = root.id * 2 + (deep ? 1 : 0);
  for (const step of steps) {
    hash = (Math.imul(hash, 31) + step.kind.length) | 0;
    if (step.kind === "field") hash = (Math.imul(hash, 31) + step.name.length * 256 + step.name.charCodeAt(0)) | 0;
    else if (step.kind === "elem") for (const t of step.index) hash = (Math.imul(hash, 31) + t.base * 64 + t.lo) | 0;
  }
  return hash;
}

export function samePath(a: Path, b: Path): boolean {
  return sameShape(a, b, sameTerms);
}

/** The paths differ at most in the offsets of their indices. */
export function sameSkeleton(a: Path, b: Path): boolean {
  return sameShape(a, b, sameBases);
}

/** One path for both, which must have the same steps. Null when they do not. */
export function mergePaths(a: Path, b: Path, widen: boolean): Path | null {
  if (!sameShape(a, b, () => true)) return null;
  const merge = widen ? widened : hull;
  const steps = a.steps.map((s, i): Step => {
    const t = b.steps[i];
    if (s.kind === "elem" && t?.kind === "elem") return { kind: "elem", index: merge(s.index, t.index) };
    if (s.kind === "keyed" && t?.kind === "keyed") return { kind: "keyed", key: merge(s.key, t.key) };
    return s;
  });
  return { root: a.root, steps, deep: a.deep };
}

/** Rewrites every index of a path. `prefix` is the path up to the array of the index. */
export function mapIndices(path: Path, map: (index: Index, prefix: () => Path) => Index): Path {
  let changed = false;
  const steps = path.steps.map((step, i): Step => {
    const index = step.kind === "elem" ? step.index : step.kind === "keyed" ? step.key : null;
    if (index === null) return step;
    const next = map(index, () => ({ root: path.root, steps: path.steps.slice(0, i), deep: false }));
    if (next === index) return step;
    changed = true;
    return step.kind === "elem" ? { kind: "elem", index: next } : { kind: "keyed", key: next };
  });
  return changed ? { ...path, steps } : path;
}

// ------------------------------------------------------------------------------------
// Types along a path
// ------------------------------------------------------------------------------------

/** How often a path may pass one type. */
const OCCURRENCES = 2;

/** Builds the paths of one program. */
export class PathSpace {
  readonly roots = new Roots();
  private readonly temporaries = new Map<LocalId, TyId>();
  private nextTemporary: number;

  constructor(
    readonly program: HirProgram,
    readonly types: TypeInterner,
  ) {
    this.nextTemporary = program.locals.length;
  }

  /** A variable of the analysis: a value in flight, a hidden loop counter. Its id follows those of the program. */
  temporary(ty: TyId): LocalId {
    // Ids from the length of the table on name no local of the program.
    const id = this.nextTemporary++ as LocalId;
    this.temporaries.set(id, ty);
    return id;
  }

  isTemporary(local: LocalId): boolean {
    return local >= this.program.locals.length;
  }

  localType(local: LocalId): TyId {
    return this.temporaries.get(local) ?? this.program.locals.get(local).ty;
  }

  extend(path: Path, tail: Tail): Path {
    let at = path;
    for (const step of tail.steps) at = this.step(at, step);
    return tail.deep && !at.deep ? { ...at, deep: true } : at;
  }

  step(path: Path, step: Step): Path {
    if (path.deep) return path;
    const next: Path = { root: path.root, steps: [...path.steps, step], deep: false };
    const visited = this.typesAlong(next);
    const ty = visited.at(-1);
    if (ty === undefined || ty === null || !isNominal(this.types, ty)) return next;
    const places = visited.flatMap((other, i) => (other === ty ? [i] : []));
    const last = places[OCCURRENCES - 1];
    return places.length <= OCCURRENCES || last === undefined ? next : { root: path.root, steps: path.steps.slice(0, last), deep: true };
  }

  /** The type of the root and of every prefix, without options and newtypes; null where it is unknown. */
  private typesAlong({ root, steps }: Path): readonly (TyId | null)[] {
    let at = this.rootType(root);
    const out = [at];
    for (const step of steps) out.push((at = at === null ? null : this.stepType(at, step)));
    return out;
  }

  private rootType(root: Root): TyId | null {
    switch (root.kind) {
      case "local":
      case "cell":
      case "foreign":
        return this.strip(this.localType(root.local));
      case "global":
      case "ret": {
        const def = this.program.defs.get(root.def);
        return def.kind === "global" || def.kind === "externGlobal" ? this.strip(def.ty) : def.kind === "fn" || def.kind === "externFn" ? this.strip(def.ret) : null;
      }
      case "old":
        return this.rootType(root.of);
      case "opaque":
        return null;
      default:
        return unreachable(root, "root");
    }
  }

  private stepType(id: TyId, step: Step): TyId | null {
    const { types } = this;
    const ty = types.get(id);
    switch (step.kind) {
      case "capture":
        return this.strip(this.localType(step.local));
      case "length":
        return null;
      case "elem": {
        if (ty.kind === "array" || ty.kind === "fixed") return this.strip(ty.elem);
        const at = step.index[0];
        const elem = ty.kind === "tuple" && at !== undefined ? ty.elems[at.lo] : undefined;
        return elem === undefined ? null : this.strip(elem);
      }
      case "field": {
        const shapes = ty.kind === "object" ? [ty.shape] : ty.kind === "union" ? types.unionDef(ty.def).variants.map((v) => v.shape) : [];
        for (const shape of shapes) {
          const field = types.fieldOf(shape, step.name);
          if (field !== undefined) return this.strip(field.ty);
        }
        return null;
      }
      case "keyed": {
        const field = ty.kind === "object" ? types.shape(ty.shape).fields[0] : undefined;
        return field === undefined ? null : this.strip(field.ty);
      }
      default:
        return unreachable(step, "step");
    }
  }

  /** The type whose storage an option, a newtype or a capacity buffer is. */
  strip(id: TyId): TyId {
    const ty = this.types.get(id);
    switch (ty.kind) {
      case "option":
      case "cap":
        return this.strip(ty.inner);
      case "newtype":
        return this.strip(this.types.newtype(ty.def).base);
      default:
        return id;
    }
  }

  /**
   * Whether a value of the type holds objects: it is one, or it is a function value, whose
   * environment can hold some.
   */
  holdsObjects(id: TyId): boolean {
    const { kind } = this.types.get(this.strip(id));
    return kind === "object" || kind === "union" || kind === "array" || kind === "fixed" || kind === "tuple" || kind === "fn";
  }
}

/** The types through which a type can contain itself: every cycle of types passes one of them. */
function isNominal(types: TypeInterner, id: TyId): boolean {
  const { kind } = types.get(id);
  return kind === "object" || kind === "union" || kind === "fn";
}

/** An element of which nothing is known. */
export const SOME_ELEMENT: Step = { kind: "elem", index: UNKNOWN };
