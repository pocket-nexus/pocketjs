// The paths of one program: each step leads to a slot whose types are known, and the types say
// where a path ends (`alias-paths.ts` has what a path is).

import { unreachable } from "../support/assert.ts";
import type { DefId, LocalId, TyId } from "../support/ids.ts";
import type { HirProgram } from "../hir/nodes.ts";
import type { TypeInterner } from "../types/interner.ts";
import type { Ref } from "./alias-ops.ts";
import { type Path, type Root, Roots, type Step, type Tail } from "./alias-paths.ts";
import { hasStep, type SlotTypes, storageType, TypeGroups, typesBelow } from "./alias-slot-types.ts";

/**
 * How many objects a path may pass whose types contain each other. With three, the node two
 * steps behind one has a path of its own: code that builds a list or a tree writes
 * `node.next.next` and goes on to use `node.next`. The types are counted together, because
 * the number of paths that pass each of n types three times grows exponentially with n.
 */
const OCCURRENCES = 3;

/**
 * How many steps a shortened path has. An object that is a part of another one twice has
 * twice as many paths as that one, so a value of n types that each hold the one before in two
 * fields has 2^n paths, and no type contains itself.
 */
const MOST_STEPS = 3;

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
   * A path that stands for the same slots and for others, passes two objects of one group and
   * has at most `MOST_STEPS` steps.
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
    let end: number | null = null;
    for (let count = 2; end === null && count <= visited.length; count++) end = this.limitOf(visited.slice(0, count), 2);
    const length = Math.min(end ?? path.steps.length, MOST_STEPS);
    return length === path.steps.length ? path : { root: path.root, steps: path.steps.slice(0, length), deep: true };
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
