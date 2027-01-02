// Access paths: a root and the steps from it to one storage slot.
//
// A path names storage of the output. The payload of an option and of a union member is
// stored in the option or the union itself, so a path has no step for either. The element of
// a tuple is a part like a field, and is an element of unknown position where the tuple is used
// as an array.
//
// A type that contains itself has paths of any length. A path passes at most three objects of
// one type, or of several types that contain each other; where a fourth one would begin, the
// path ends and is `deep`: it stands for the slot it names and for every slot below it. This
// bounds the number of paths of a program, and a deep path is never used where the exact slot
// matters. Lists that are too long have paths with two such objects (`shortened`). Below a slot
// of unknown type no occurrence can be counted, so a path that leads there ends at that slot.

import { unreachable } from "../support/assert.ts";
import type { DefId, LocalId, TyId } from "../support/ids.ts";
import type { HirProgram } from "../hir/nodes.ts";
import type { Ref } from "./alias-ops.ts";
import type { TypeInterner } from "../types/interner.ts";
import { hasStep, type SlotTypes, storageType, TypeGroups, typesBelow } from "./alias-slot-types.ts";
import { hull, includes, type Index, mayEqual, mustEqual, ORIGIN, sameBases, sameTerms, term, UNKNOWN, widened } from "./alias-index.ts";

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
  | { readonly kind: "tupleField"; readonly index: number }
  | { readonly kind: "elem"; readonly index: Index }
  /** A property selected by an enum value; the key is an index relative to the variable that holds it. */
  | { readonly kind: "keyed"; readonly key: Index }
  /** A variable in the environment of a closure value. */
  | { readonly kind: "capture"; readonly local: LocalId }
  /** The length of an array: no object, and disjoint from the elements. */
  | { readonly kind: "length" }
  /** Whether the slot holds a value or an absent one: a write below the slot does not change it. */
  | { readonly kind: "presence" };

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
  return { must, above: tailBetween(a, b), below: tailBetween(b, a) };
}

/**
 * The steps from a path to another one that it can be or contain; null when the other one is
 * above it. A deep path can end at any step of the other one, so every end of the steps
 * between them is possible.
 */
function tailBetween(from: Path, to: Path): Tail | null {
  const missing = to.steps.length - from.steps.length;
  if (missing === 0 || (missing > 0 && !from.deep)) return { steps: to.steps.slice(from.steps.length), deep: to.deep };
  return missing > 0 || to.deep ? ANYTHING : null;
}

const ANYTHING: Tail = { steps: [], deep: true };

export function compareSteps(a: Step, b: Step): "must" | "may" | "no" {
  switch (a.kind) {
    case "field":
      return b.kind === "field" ? (a.name === b.name ? "must" : "no") : b.kind === "keyed" ? "may" : "no";
    case "keyed":
      return b.kind === "keyed" ? compareIndices(a.key, b.key) : b.kind === "field" ? "may" : "no";
    case "tupleField":
      return b.kind === "tupleField" ? (a.index === b.index ? "must" : "no") : b.kind === "elem" ? compareIndices([term(ORIGIN, a.index)], b.index) : "no";
    case "elem":
      return b.kind === "elem" ? compareIndices(a.index, b.index) : b.kind === "tupleField" ? compareSteps(b, a) : "no";
    case "capture":
      return b.kind === "capture" && a.local === b.local ? "must" : "no";
    case "length":
    case "presence":
      return b.kind === a.kind ? "must" : "no";
    default:
      return unreachable(a, "step");
  }
}

function compareIndices(a: Index, b: Index): "must" | "may" | "no" {
  return mustEqual(a, b) ? "must" : mayEqual(a, b) ? "may" : "no";
}

/** The first `length` steps of a path. */
export function upTo({ root, steps }: Path, length: number): Path {
  return { root, steps: steps.slice(0, length), deep: false };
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

/** Every slot that `b` can be, in some execution, is one that `a` can be. */
export function standsFor(a: Path, b: Path): boolean {
  if (a.root !== b.root || a.steps.length > b.steps.length || (!a.deep && (b.deep || a.steps.length < b.steps.length))) return false;
  return a.steps.every((step, i) => {
    const other = b.steps[i];
    if (other === undefined) return false;
    if (step.kind === "elem" && other.kind === "elem") return includes(step.index, other.index);
    if (step.kind === "keyed" && other.kind === "keyed") return includes(step.key, other.key);
    return compareSteps(step, other) === "must";
  });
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

/** A number that is the same for the same paths; for `sameSkeleton` without the offsets of the positions. */
export function hashPath({ root, steps, deep }: Path, withOffsets = true): number {
  let hash = root.id * 2 + (deep ? 1 : 0);
  for (const step of steps) {
    hash = withStep(hash, step);
    if (step.kind === "tupleField") hash = (Math.imul(hash, 31) + step.index) | 0;
    else if (step.kind === "elem") for (const t of step.index) hash = (Math.imul(hash, 31) + t.base * 64 + (withOffsets ? t.lo : 0)) | 0;
  }
  return hash;
}

/**
 * From the number of a path to that of the path with one more step. It leaves out positions,
 * and a part of a tuple is an element, so that a path and what stands for it have one number.
 */
export function withStep(hash: number, step: Step): number {
  switch (step.kind) {
    case "field": {
      let out = (Math.imul(hash, 31) + 1) | 0;
      for (let i = 0; i < step.name.length; i++) out = (Math.imul(out, 31) + step.name.charCodeAt(i)) | 0;
      return out;
    }
    case "elem":
    case "tupleField":
      return (Math.imul(hash, 31) + 2) | 0;
    case "keyed":
      return (Math.imul(hash, 31) + 3) | 0;
    case "capture":
      return (Math.imul(hash, 31) + 7 + step.local) | 0;
    case "length":
      return (Math.imul(hash, 31) + 4) | 0;
    case "presence":
      return (Math.imul(hash, 31) + 5) | 0;
    default:
      return unreachable(step, "step");
  }
}

export function samePath(a: Path, b: Path): boolean {
  return sameShape(a, b, sameTerms);
}

/** A set of pairs of paths. */
export class PathPairs {
  private readonly byHash = new Map<number, (readonly [Path, Path])[]>();

  /** False when the pair is in the set already. */
  add(a: Path, b: Path): boolean {
    const hash = (hashPath(a) * 31 + hashPath(b)) | 0;
    const known = this.byHash.get(hash);
    if (known === undefined) this.byHash.set(hash, [[a, b]]);
    else if (known.some(([c, d]) => samePath(a, c) && samePath(b, d))) return false;
    else known.push([a, b]);
    return true;
  }
}

/** What was found for a path, by the path. */
export class PathTable<T> {
  private readonly byHash = new Map<number, { readonly path: Path; readonly value: T }[]>();

  of(path: Path, find: () => T): T {
    const hash = hashPath(path);
    const known = this.byHash.get(hash) ?? [];
    const own = known.find((entry) => samePath(entry.path, path));
    if (own !== undefined) return own.value;
    const value = find();
    this.byHash.set(hash, [...known, { path, value }]);
    return value;
  }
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

/**
 * How many objects a path may pass whose types contain each other. With three, the node two
 * steps behind one has a path of its own: code that builds a list or a tree writes
 * `node.next.next` and goes on to use `node.next`. The types are counted together, because
 * the number of paths that pass each of n types three times grows exponentially with n.
 */
const OCCURRENCES = 3;

/** Builds the paths of one program. */
export class PathSpace {
  readonly roots = new Roots();
  private readonly groups: TypeGroups;
  /** The types of a field of a type, which most paths ask for again and again. */
  private readonly fieldTypes = new Map<TyId, Map<string, SlotTypes>>();
  private readonly temporaries = new Map<LocalId, TyId>();
  private nextTemporary: number;
  private readonly places = new Map<DefId, Ref>();
  /** The results of `shortened`: a list beyond its limit asks again for each change. */
  private readonly shorter = new WeakMap<Path, Path>();

  constructor(
    readonly program: HirProgram,
    readonly types: TypeInterner,
  ) {
    this.groups = new TypeGroups(types);
    this.nextTemporary = program.locals.length;
  }

  /** A variable of the analysis: a value in flight, a hidden loop counter. Its id follows those of the program. */
  temporary(ty: TyId): LocalId {
    // Ids from the length of the table on name no local of the program.
    const id = this.nextTemporary++ as LocalId;
    this.temporaries.set(id, ty);
    return id;
  }

  /** The module-level constant stands for the place from now on. */
  nameModulePlace(def: DefId, place: Ref): void {
    this.places.set(def, place);
  }

  modulePlace(def: DefId): Ref | null {
    return this.places.get(def) ?? null;
  }

  isTemporary(local: LocalId): boolean {
    return local >= this.program.locals.length;
  }

  localType(local: LocalId): TyId {
    return this.temporaries.get(local) ?? this.program.locals.get(local).ty;
  }

  extend(path: Path, tail: Tail): Path {
    const at = this.append(path, tail.steps);
    return tail.deep && !at.deep ? { ...at, deep: true } : at;
  }

  step(path: Path, step: Step): Path {
    return this.append(path, [step]);
  }

  private append(path: Path, added: readonly Step[]): Path {
    if (path.deep || added.length === 0) return path;
    const { root } = path;
    const steps = [...path.steps];
    const visited = [...this.typesAlong(path)];
    for (const step of added) {
      const above = visited.at(-1) ?? null;
      if (above === null) return { root, steps, deep: true };
      steps.push(step);
      visited.push(this.stepTypes(above, step));
      const end = this.limitOf(visited, OCCURRENCES);
      if (end !== null) return { root, steps: steps.slice(0, end), deep: true };
    }
    return { root, steps, deep: false };
  }

  /**
   * A path that stands for the same slots and for others, and passes two objects of one group.
   * With one, the path of a field would be the variable, whose assignment is no write below it.
   */
  shortened(path: Path): Path {
    const known = this.shorter.get(path);
    if (known !== undefined) return known;
    const made = this.shorten(path);
    this.shorter.set(path, made);
    return made;
  }

  private shorten(path: Path): Path {
    const visited = this.typesAlong(path);
    for (let count = 2; count <= visited.length; count++) {
      const end = this.limitOf(visited.slice(0, count), 2);
      if (end !== null) return { root: path.root, steps: path.steps.slice(0, end), deep: true };
    }
    return path;
  }

  /** Where a path with these types ends because its last object is one more of its group than `most`; null when it is none. */
  private limitOf(visited: readonly SlotTypes[], most: number): number | null {
    let end: number | null = null;
    for (const ty of visited.at(-1) ?? []) {
      if (!isNominal(this.types, ty)) continue;
      const group = this.groups.of(ty);
      const places = visited.flatMap((others, i) => (others?.some((other) => isNominal(this.types, other) && this.groups.of(other) === group) === true ? [i] : []));
      const last = places[most - 1];
      if (places.length > most && last !== undefined) end = Math.min(end ?? last, last);
    }
    return end;
  }

  /**
   * Whether the types along the path have its steps. A deep path stands for everything below
   * an object of several types, so what follows from a pair with one can name a field that the
   * object at the other end does not have. No execution has such a slot.
   */
  exists({ root, steps }: Path): boolean {
    let at = this.rootTypes(root);
    for (const step of steps) {
      if (at === null) return true;
      const below = this.stepTypes(at, step);
      if (below === null && !at.some((id) => hasStep(this.types, id, step))) return false;
      at = below;
    }
    return true;
  }

  /** The object at the path, or the one around it where the path leads to a number, a string or a length. */
  objectAt(path: Path): Path {
    const types = this.typesAlong(path);
    let count = path.steps.length;
    while (!path.deep && count > 0 && !this.isObject(types[count] ?? null, path.steps[count - 1])) count--;
    return count === path.steps.length ? path : { ...path, steps: path.steps.slice(0, count) };
  }

  /** Whether the path leads to an array that can grow. */
  isArray(path: Path): boolean {
    return (this.typesAlong(path).at(-1) ?? []).some((ty) => this.types.get(ty).kind === "array");
  }

  /** An element of unknown position in a tuple has no one type, and can be an object. */
  private isObject(at: SlotTypes, step: Step | undefined): boolean {
    return at === null ? step?.kind === "elem" : at.some((ty) => this.holdsObjects(ty));
  }

  /** The types of the root and of every prefix. */
  private typesAlong({ root, steps }: Path): readonly SlotTypes[] {
    let at = this.rootTypes(root);
    const out = [at];
    for (const step of steps) out.push((at = this.stepTypes(at, step)));
    return out;
  }

  private rootTypes(root: Root): SlotTypes {
    const ty = this.rootType(root);
    return ty === null ? null : [ty];
  }

  private stepTypes(at: SlotTypes, step: Step): SlotTypes {
    if (step.kind === "capture") return at === null ? null : [this.strip(this.localType(step.local))];
    const [only] = at ?? [];
    if (step.kind !== "field" || only === undefined || at?.length !== 1) return typesBelow(this.types, at, step);
    const fields = this.fieldTypes.get(only) ?? new Map<string, SlotTypes>();
    this.fieldTypes.set(only, fields);
    const known = fields.get(step.name);
    if (known !== undefined) return known;
    const found = typesBelow(this.types, at, step);
    fields.set(step.name, found);
    return found;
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

  strip(id: TyId): TyId {
    return storageType(this.types, id);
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
