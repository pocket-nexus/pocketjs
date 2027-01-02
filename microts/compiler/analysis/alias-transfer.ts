// The effect of each operation on the state, and the record of what it reads and writes.

import { bug, unreachable } from "../support/assert.ts";
import type { LocalId } from "../support/ids.ts";
import type { Span } from "../support/span.ts";
import { applyCall } from "./alias-call-effects.ts";
import { passArgument } from "./alias-calls.ts";
import type { CallWrite, Context, FnInfo, Sink, Stale, WriteRecord } from "./alias-context.ts";
import { changeOf, removedElement } from "./alias-edit-places.ts";
import { type Change, movesElements } from "./alias-edits.ts";
import type { Event } from "./alias-events.ts";
import { END, isExact, term, termOf, UNKNOWN, withTerm } from "./alias-index.ts";
import type { EditOp, Op, Ref, StoreOp } from "./alias-ops.ts";
import type { PathSpace } from "./alias-path-space.ts";
import { contains, isExactPath, isSameSlot, isStrict, mapIndices, type Path, relate, type Root, rootPath, SOME_ELEMENT } from "./alias-paths.ts";
import { resolve, type Resolved, valueOf } from "./alias-resolve.ts";
import type { SharedNames } from "./alias-sharing.ts";
import { type Cause, causeAt, following, MANY_IN_BLOCK, type Share } from "./alias-pairs.ts";
import type { State } from "./alias-state.ts";
import { type Effect, type Returned, sameSteps } from "./alias-summary.ts";

export class Transfer {
  readonly paths: PathSpace;
  /** What the function returns, from the `return`s seen so far. */
  returned: Returned = { kind: "none" };
  /** Some `return` yielded a place; when `returned` is a value in spite of that, the function has to be analysed again as one that returns values. */
  sawPlace = false;
  private block = 0;
  private index = 0;

  constructor(
    readonly context: Context,
    readonly fn: FnInfo,
    /** Null while the states are still changing. */
    private readonly sink: Sink | null,
  ) {
    this.paths = context.paths;
  }

  run(block: number, index: number, op: Op, state: State): void {
    this.block = block;
    this.index = index;
    switch (op.kind) {
      case "mark":
        return;
      case "read":
        return this.readPlace(state, op.place, op.span);
      case "fresh":
        this.begin(state, op.local);
        // A variable that begins has a new value: what was relative to it in the round before is not relative to it now.
        if (this.context.isPosition(op.local)) this.setIndex(state, op.local, UNKNOWN, null);
        return;
      case "copy": {
        const slot = this.slotOf(op.local);
        state.aliases.delete(op.local);
        return this.assign(state, slot, op.src, causeAt(op.span, op.origin));
      }
      case "bind":
        return this.bind(state, op.local, op.src, op.span);
      case "store":
        return this.store(state, op);
      case "capture": {
        const slot = this.paths.step(this.slotOf(op.closure), { kind: "capture", local: op.captured });
        return this.assign(state, slot, op.src, causeAt(op.span, "captured"));
      }
      case "setIndex": {
        const { value, local } = op;
        const length = value.kind === "length" ? { array: this.resolve(state, value.array).path, offset: value.offset } : value.kind === "affine" && value.base !== null && value.base !== local ? state.lengths.get(value.base) : undefined;
        const moved = length !== undefined && value.kind === "affine" ? { ...length, offset: length.offset + value.offset } : (length ?? null);
        return this.setIndex(state, local, valueOf(state, value), moved);
      }
      case "snapshot":
        state.snapshot(op.local, this.resolve(state, op.place).path);
        // What is relative to the temporary in a loop is so to its value of the round before.
        return this.log({ kind: "index", local: op.local, value: UNKNOWN });
      case "bound":
        return state.bound(op.local, op.bound);
      case "element":
        return state.setElement(op.local, valueOf(state, op.position));
      case "present":
        return state.hasElement(op.local);
      case "hold": {
        // A converted object is a new value, also where its parts are used: a loop over `xs as S[]` runs over another array.
        if (!this.context.isAlias(op.local) || op.place.conversion === "narrower" || op.place.conversion === "other") {
          this.begin(state, op.local);
          return this.assign(state, this.slotOf(op.local), op.place, causeAt(op.span, "initialised", op.local));
        }
        const place = this.name(state, op.place, op.span);
        this.log({ kind: "bind", local: op.local });
        state.aliases.set(op.local, place);
        return;
      }
      case "edit":
        return this.edit(state, op);
      case "arg":
        return passArgument(this, state, op);
      case "call":
        return applyCall(this, state, op);
      case "return":
        return this.return(state, op.src, op.span);
      case "sorting":
        if (op.begins) state.sorting.push(op.array);
        else state.sorting = state.sorting.filter((array) => array !== op.array);
        return;
      default:
        return unreachable(op, "operation");
    }
  }

  // Names and reads

  log(event: Event): void {
    this.sink?.log.add(this.block, event);
  }

  /** The temporary of an argument is a name of the caller's place. */
  passed(local: LocalId): void {
    this.sink?.passed.add(local);
  }

  get issues(): Sink["issues"] | null {
    return this.sink?.issues ?? null;
  }

  resolve(state: State, ref: Ref): Resolved {
    return resolve(this.paths, state, ref);
  }

  /** The place, which is used at this point without its value being copied. */
  name(state: State, ref: Ref, span: Span): Resolved {
    const resolved = this.resolve(state, ref);
    const [alias] = resolved.chain;
    if (alias !== undefined) this.log({ kind: "use", local: alias });
    if (ref.root.kind !== "local" || !state.sorting.includes(ref.root.local)) this.checkSorting(state, resolved, span);
    return resolved;
  }

  private readPlace(state: State, ref: Ref, span: Span): void {
    this.log({ kind: "read", path: this.name(state, ref, span).path, isPart: ref.steps.at(-1)?.kind === "presence" });
  }

  /**
   * While a comparator runs, the elements of its array are reached through its parameters, and
   * the array is not used in any other way: in the output they are on their way, and no element
   * can be added. Whose code uses the array has no influence, so the places a callee uses are
   * checked at its call.
   */
  checkSorting(state: State, { path, chain }: { readonly path: Path; readonly chain: readonly LocalId[] }, span: Span): void {
    if (this.sink === null) return;
    for (const held of state.sorting) {
      const array = state.aliases.get(held);
      if (array === undefined || chain.includes(held) || relate(array.path, path) === null) continue;
      this.sink.issues.push({ kind: "sorting", span, array: array.path, sort: this.sortOf(held) });
    }
  }

  private sortOf(held: LocalId): Span {
    for (const { ops } of this.fn.body.blocks) for (const op of ops) if (op.kind === "sorting" && op.array === held) return op.span;
    return bug("a comparator has no sort");
  }

  slotOf(local: LocalId): Path {
    return rootPath(this.rootOf(local));
  }

  private rootOf(local: LocalId): Root {
    return this.paths.roots.ofLocal(this.context.closures.isPromoted(local) ? "cell" : "local", local);
  }

  /** Whether the caller knows the root. */
  isOuter(root: Root): boolean {
    return root.kind === "local" ? this.fn.outer.has(root.local) : root.kind !== "ret" && root.kind !== "old" && root.kind !== "opaque";
  }

  /** The names of the object at a path; for a slot of the caller also what the slot held at the entry. */
  namesOf(state: State, path: Path): Share[] {
    const shares = state.shares(path);
    if (!this.isOuter(path.root) || !this.context.isCalled(this.fn.def.id) || state.isReplaced(path)) return shares;
    // A position tells which element an array had at the entry only until elements move.
    const old = mapIndices(path, (index, prefix) => {
      const array = prefix();
      return state.moved.some((other) => relate(other, array) !== null) ? UNKNOWN : termOf(index, END) === undefined ? index : index.filter((t) => t.base !== END);
    });
    const cause = causeAt(this.fn.def.span, "passed");
    return [...shares, { at: { steps: [], deep: false }, other: { ...old, root: this.paths.roots.old(path.root) }, inner: null, cause, when: null }];
  }

  /**
   * The root when the place is a whole temporary, whose value moves to its one use. A temporary
   * that is held stays: a loop names its array once and uses it in every round.
   */
  temporaryOf({ path, chain }: Resolved): Root | null {
    return !chain.some((local) => this.fn.held.has(local)) && path.root.kind === "local" && path.steps.length === 0 && !path.deep && this.paths.isTemporary(path.root.local) ? path.root : null;
  }

  // New values

  /** A variable begins: it names nothing yet. */
  begin(state: State, local: LocalId): void {
    const slot = this.slotOf(local);
    state.aliases.delete(local);
    state.replace(slot, false);
    this.log({ kind: "bind", local });
    this.log({ kind: "replace", path: slot });
  }

  /** The slot gets the value of `src` and is from then on a second name for its object. */
  assign(state: State, slot: Path, src: Ref, made: Cause, afterRead?: () => void): void {
    const source = this.name(state, src, made.span);
    const temporary = this.temporaryOf(source);
    const change = afterRead ?? ((): void => {});
    const isComputed = src.steps.some((step) => step.kind === "elem" && step.index.kind === "computed");
    const cause: Cause = { ...made, width: src.conversion === "narrower", isComputed };
    if (temporary !== null) {
      change();
      this.replace(state, slot);
      if (cause.width) state.dups = state.dups.map((dup) => (dup.a.root === temporary || dup.b.root === temporary ? { ...dup, cause: { ...dup.cause, width: true } } : dup));
      state.rename(temporary, slot);
      this.log({ kind: "rename", temporary, to: slot });
      return;
    }
    this.readValue(src, source);
    const shares = this.namesOf(state, source.path);
    const [from = null, ...others] = state.follow([{ path: source.path, when: null }, ...shares.map(({ other, when }) => ({ path: other, when }))], "before", change);
    const isGone = (path: Path): boolean => isExactPath(slot) && contains(slot, path);
    this.replace(state, slot);
    if (from !== null && !isGone(from.path)) state.addDup(slot, from.path, cause);
    const causeOf = (own: Cause): Cause => following(cause, own);
    shares.forEach((share, i) => {
      const other = others[i] ?? null;
      if (other !== null && !isGone(other.path)) state.addShares(slot, [{ ...share, other: other.path, when: other.when }], causeOf);
    });
    state.addInner(slot, shares, causeOf);
    state.limitPairs(MANY_IN_BLOCK);
  }

  private readValue(src: Ref, { path, chain }: Resolved): void {
    if (this.sink === null) return;
    this.log({ kind: "read", path, isPart: false });
    if (src.exprs.length > 0) this.sink.reads.push({ exprs: src.exprs, path, chain, position: this.sink.log.next(this.block), append: null });
  }

  replace(state: State, slot: Path): void {
    state.replace(slot, this.isOuter(slot.root));
    this.log({ kind: "replace", path: slot });
  }

  private bind(state: State, local: LocalId, src: Ref, span: Span): void {
    const source = this.resolve(state, src);
    this.log({ kind: "bind", local });
    if (this.temporaryOf(source) === null && source.conversion === "none" && this.context.isAlias(local)) {
      this.name(state, src, span);
      this.sink?.aliases.add(local);
      state.aliases.set(local, source);
      return;
    }
    state.aliases.delete(local);
    this.assign(state, this.slotOf(local), src, causeAt(span, "initialised", this.context.isAssigned(local) ? null : local));
  }

  setIndex(state: State, local: LocalId, value: ReturnType<typeof valueOf>, length: { readonly array: Path; readonly offset: number } | null): void {
    state.setIndex(local, value, length);
    this.log({ kind: "index", local, value });
  }

  // Writes

  private store(state: State, op: StoreOp): void {
    const target = this.isWholeVariable(op.dst) ? { path: rootPath(op.dst.root), steps: null, chain: [] } : this.name(state, op.dst, op.span);
    const { array, slot } = appended(target.path);
    if (op.src !== null && array === null && isSameSlot(this.resolve(state, op.src).path, slot)) {
      for (const local of target.chain) this.sink?.rewritten.add(local);
      return this.readPlace(state, op.src, op.span);
    }
    const write = (): void => {
      if (op.init) return;
      if (array !== null) {
        this.recordWrite(state, { path: array, effect: "append", scalar: false, span: op.span, chain: target.chain, call: null, fills: false });
        this.change(state, array, { kind: "append" });
        return;
      }
      const made = { effect: "slot", span: op.span, chain: target.chain, call: null } as const;
      this.recordWrite(state, { ...made, path: slot, scalar: op.scalar, fills: op.fill });
      // At the length it appends, which every other name of the array shows.
      const grown = grownBy(slot);
      if (grown !== null && this.paths.isArray(grown)) this.recordWrite(state, { ...made, path: this.paths.step(grown, { kind: "length" }), scalar: true, fills: false });
    };
    if (op.src === null) {
      const number = op.number === undefined ? UNKNOWN : valueOf(state, op.number);
      write();
      this.replace(state, slot);
      state.setNumber(slot, number);
    } else if (!op.init && array === null) this.storeInside(state, op.src, slot, causeAt(op.span, op.origin), target.chain, write);
    else this.assign(state, slot, op.src, causeAt(op.span, op.origin), write);
    if (array === null && !op.init && this.mayAppend(state, slot)) this.readToReplace(op.src);
  }

  /**
   * `node.next = node`: the write changes the object that the slot gets. In the output the
   * slot has the value from before the write, so the slot inside its new value is old from
   * here on. The pair of the two names exists after the write only, and no later write shows
   * this one.
   */
  private storeInside(state: State, src: Ref, slot: Path, cause: Cause, chain: readonly LocalId[], write: () => void): void {
    const { sink, paths } = this;
    const source = this.resolve(state, src);
    const names = sink === null || this.temporaryOf(source) !== null ? [] : [source.path, ...this.namesOf(state, source.path).map(({ other }) => other)];
    this.assign(state, slot, src, cause, write);
    const stale = names.flatMap((name): Stale[] => {
      const inside = relate(name, slot)?.above ?? null;
      if (inside === null || !isStrict(inside)) return [];
      const other = paths.extend(slot, inside);
      return paths.exists(other) ? [{ other, cause }] : [];
    });
    if (sink !== null && stale.length > 0) sink.writes.push({ position: sink.log.next(this.block), path: slot, effect: "slot", change: ANY_ORDER, scalar: false, span: cause.span, chain, stale, ended: [], call: null });
  }

  /** A write to the variable itself does not go through what it names. */
  private isWholeVariable({ root, steps }: Ref): boolean {
    return root.kind === "local" && steps.length === 0;
  }

  /** A write at the length of an array appends. False where the position cannot be the length. */
  private mayAppend(state: State, slot: Path): boolean {
    const array = grownBy(slot);
    const last = slot.steps.at(-1);
    if (array === null || last?.kind !== "elem") return false;
    state.mayAppend(array, last.index);
    this.log({ kind: "change", array, change: { kind: "grow", most: 1 } });
    return true;
  }

  /** The append of the store is the last event; the read of the stored value is the last read. */
  private readToReplace(src: Ref | null): void {
    const read = this.sink?.reads.at(-1);
    if (this.sink === null || read === undefined || src === null || read.exprs !== src.exprs) return;
    const { block, event } = this.sink.log.next(this.block);
    read.append = { block, event: event - 1 };
  }

  change(state: State, array: Path, change: Change): void {
    state.change(array, change);
    this.log({ kind: "change", array, change });
  }

  /** Records a write with the names it makes stale and the aliases it ends. Comes before the change of the state. */
  recordWrite(state: State, write: { readonly path: Path; readonly effect: Effect; readonly scalar: boolean; readonly span: Span; readonly chain: readonly LocalId[]; readonly call: CallWrite | null; readonly fills: boolean; readonly change?: Change }): WriteRecord | null {
    const { sink } = this;
    if (sink === null) return null;
    const { path, effect, scalar, span, chain, call, change = ANY_ORDER } = write;
    const record: WriteRecord = {
      position: sink.log.next(this.block),
      path,
      effect,
      change,
      scalar,
      span,
      chain,
      stale: this.staleAfter(state, path, effect),
      // A write through a name is below the object it names, so it leaves the name its place. A path that is deep does not tell.
      ended: scalar || effect === "append" ? [] : endedBy(state, path, effect, change, write.fills).filter((local) => !chain.includes(local) && (call === null || !call.temporaries.has(local))),
      call,
    };
    sink.writes.push(record);
    const object = effect === "slot" && !path.deep ? objectOf(path) : path;
    if (object !== null) this.log({ kind: "into", path: object });
    return record;
  }

  /** Records that an argument the callee only reads cannot be the caller's place, because the callee writes a part of it that it reads. */
  recordOverlap(argument: LocalId, write: WriteRecord): void {
    this.sink?.overlapped.push({ local: argument, write });
  }

  recordShared(names: SharedNames | null): void {
    if (names !== null) this.sink?.shared.push(names);
  }

  /** Records that a callee writes an object through one name and that `stale` are others of the caller. */
  recordDemand(stale: readonly Stale[], call: CallWrite, span: Span, path: Path): void {
    this.sink?.writes.push({ position: this.sink.log.next(this.block), path, effect: "slot", change: ANY_ORDER, scalar: false, span, chain: [], stale, ended: [], call });
  }

  /** The other names of the object that a write changes: the one around the slot, or the array. */
  private staleAfter(state: State, path: Path, effect: Effect): readonly Stale[] {
    const out: Stale[] = [];
    for (const { a, b, cause } of state.dups) {
      for (const [own, other] of [[a, b], [b, a]] as const) {
        const above = relate(own, path)?.above ?? null;
        if (above === null || (effect === "slot" && !isStrict(above))) continue;
        const slot = this.paths.extend(other, above);
        if (this.paths.exists(slot)) out.push({ other: slot, cause });
      }
    }
    return out;
  }

  private edit(state: State, op: EditOp): void {
    const { path: array, chain } = this.name(state, op.array, op.span);
    const change = changeOf(this.paths, state, op, array);
    const removed = removedElement(this.paths, state, op, array);
    if (removed !== null && op.result !== null && this.fn.live.after(this.block, this.index).has(op.result)) this.log({ kind: "read", path: removed, isPart: false });
    this.recordWrite(state, { path: array, effect: change.kind === "append" ? "append" : "move", scalar: false, span: op.span, chain, call: null, fills: false, change });
    const isGone = (path: Path): boolean => removed !== null && isSameSlot(path, removed);
    const all = removed === null ? [] : this.namesOf(state, removed);
    const names = all.filter(({ other }) => !isGone(other));
    const others = state.follow(names.map(({ other, when }) => ({ path: other, when })), "before", () => this.change(state, array, change));
    if (op.result === null) return;
    this.begin(state, op.result);
    const slot = this.slotOf(op.result);
    const target = op.edit.kind === "remove" && op.edit.range ? this.paths.step(slot, SOME_ELEMENT) : slot;
    const causeOf = (own: Cause): Cause => following(causeAt(op.span, "copied"), own);
    names.forEach((share, i) => {
      const other = others[i] ?? null;
      if (other !== null) state.addShares(target, [{ ...share, other: other.path, when: other.when }], causeOf);
    });
    state.addInner(target, all, causeOf);
  }

  // Results

  private return(state: State, src: Ref | null, span: Span): void {
    if (src === null) return;
    const { def } = this.fn;
    const source = this.resolve(state, src);
    const place = this.returnedPlace(source);
    if (place !== null && !this.context.isPinned(def.id) && (this.returned.kind === "none" || (this.returned.kind === "place" && this.returned.path.root === place.path.root && sameSteps(this.returned.steps, place.steps)))) {
      this.sawPlace = true;
      // The caller uses the place after the call; where it is the caller's, the caller checks the use.
      this.log({ kind: "pass", path: this.name(state, src, span).path });
      this.returned = { kind: "place", path: this.returned.kind === "place" ? widerPlace(this.returned.path, place.path) : place.path, steps: place.steps };
      return;
    }
    this.returned = { kind: "value" };
    this.assign(state, rootPath(this.paths.roots.ret(def.id)), src, causeAt(span, "returned"));
  }

  private returnedPlace({ path, steps, lifted, conversion }: Resolved): { readonly path: Path; readonly steps: NonNullable<Resolved["steps"]> } | null {
    const { def, detached } = this.fn;
    const { root } = path;
    const isNamed = root.kind === "global" || (root.kind === "local" && def.params.some(({ local }) => local === root.local) && !detached.has(root.local));
    if (!isNamed || steps === null || path.deep || conversion !== "none" || def.async) return null;
    const isOption = this.context.types.get(def.ret).kind === "option";
    return { path, steps: isOption && !lifted ? [...steps, { kind: "some" }] : steps };
  }
}

/** A callee's summary does not say how it moves elements. */
const ANY_ORDER: Change = { kind: "permute" };

/** One path for the places of two `return`s. */
function widerPlace(a: Path, b: Path): Path {
  return mapIndices(a, (index, prefix) => {
    const other = b.steps[prefix().steps.length];
    const next = other?.kind === "elem" ? other.index : other?.kind === "keyed" ? other.key : UNKNOWN;
    return index.filter((t) => isExact(t) && next.some((u) => u.base === t.base && isExact(u) && u.lo === t.lo));
  });
}

/** The object that has the slot; null for a whole variable. */
function objectOf(slot: Path): Path | null {
  return slot.steps.length === 0 ? null : { root: slot.root, steps: slot.steps.slice(0, -1), deep: false };
}

/** The array a write at the length appends to, and the slot the element then has. */
function appended(path: Path): { readonly array: Path | null; readonly slot: Path } {
  const last = path.steps.at(-1);
  const end = last?.kind === "elem" && !path.deep ? termOf(last.index, END) : undefined;
  if (end === undefined || !isExact(end) || end.lo !== -1) return { array: null, slot: path };
  const array: Path = { root: path.root, steps: path.steps.slice(0, -1), deep: false };
  return { array, slot: { ...array, steps: [...array.steps, { kind: "elem", index: withTerm(last?.kind === "elem" ? last.index : UNKNOWN, END, term(END, 0)) }] } };
}

/** The binding aliases that name the slot or something below it, or an element that moves. */
function endedBy(state: State, path: Path, effect: Effect, change: Change, fills: boolean): readonly LocalId[] {
  const out: LocalId[] = [];
  for (const [local, alias] of state.aliases) {
    // `place ??= value` gives an absent place a value. A name of the place was absent and has to
    // stay so; whether an element is there was decided when its name was made.
    if (fills && alias.lifted && isSameSlot(path, alias.path)) continue;
    if (endsPlace(path, effect, change, alias.path)) out.push(local);
  }
  return out;
}

/** Whether the write replaces, removes or moves the slot `place`, or one around it. */
export function endsPlace(path: Path, effect: Effect, change: Change, place: Path): boolean {
  const below = relate(path, place)?.above ?? null;
  if (below === null || effect === "append") return false;
  const [step] = below.steps;
  return effect === "slot" || (step === undefined ? below.deep : step.kind === "elem" && movesElements(change, step.index));
}

/** The array that a write of the element makes longer when its position is the length; null where it cannot be the length. */
function grownBy(slot: Path): Path | null {
  const last = slot.steps.at(-1);
  if (last?.kind !== "elem" || slot.deep) return null;
  const end = termOf(last.index, END);
  return end !== undefined && end.lo >= 0 ? null : { root: slot.root, steps: slot.steps.slice(0, -1), deep: false };
}
