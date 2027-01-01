// The effect of each operation on the state, and the record of what it reads and writes.

import { bug, unreachable } from "../support/assert.ts";
import type { LocalId } from "../support/ids.ts";
import type { Span } from "../support/span.ts";
import { applyCall, passArgument } from "./alias-calls.ts";
import type { CallWrite, Context, FnInfo, Sink, Stale, WriteRecord } from "./alias-context.ts";
import { type Change, LAST_INDEX, movesElements } from "./alias-edits.ts";
import type { Event } from "./alias-events.ts";
import { END, isExact, termOf, UNKNOWN } from "./alias-index.ts";
import type { EditOp, Op, Ref, StoreOp } from "./alias-ops.ts";
import { contains, isExactPath, isSameSlot, isStrict, mapIndices, type Path, type PathSpace, relate, type Root, rootPath, SOME_ELEMENT } from "./alias-paths.ts";
import { elementIndex, resolve, type Resolved, valueOf } from "./alias-resolve.ts";
import type { Cause, Share, State } from "./alias-state.ts";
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
      case "read":
        return this.readPlace(state, op.place, op.span);
      case "fresh":
        return this.begin(state, op.local);
      case "copy": {
        const slot = this.slotOf(op.local);
        state.aliases.delete(op.local);
        return this.assign(state, slot, op.src, { span: op.span, origin: op.origin, local: null, width: false, inside: null });
      }
      case "bind":
        return this.bind(state, op.local, op.src, op.span);
      case "store":
        return this.store(state, op);
      case "capture": {
        const slot = this.paths.step(this.slotOf(op.closure), { kind: "capture", local: op.captured });
        return this.assign(state, slot, op.src, { span: op.span, origin: "captured", local: null, width: false, inside: null });
      }
      case "setIndex": {
        const { value, local } = op;
        const length = value.kind === "length" ? { array: this.resolve(state, value.array).path, offset: value.offset } : value.kind === "affine" && value.base !== null && value.base !== local ? state.lengths.get(value.base) : undefined;
        const moved = length !== undefined && value.kind === "affine" ? { ...length, offset: length.offset + value.offset } : (length ?? null);
        return this.setIndex(state, local, valueOf(state, value), moved);
      }
      case "hold": {
        if (!this.context.isAlias(op.local)) {
          this.begin(state, op.local);
          return this.assign(state, this.slotOf(op.local), op.place, { span: op.span, origin: "initialised", local: op.local, width: false, inside: null });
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
    this.checkSorting(state, resolved, ref.root, span);
    return resolved;
  }

  private readPlace(state: State, ref: Ref, span: Span): void {
    this.log({ kind: "read", path: this.name(state, ref, span).path });
  }

  /** While a comparator runs, the elements of its array are reached through its parameters. */
  private checkSorting(state: State, { path, chain }: Resolved, root: Root, span: Span): void {
    if (this.sink === null) return;
    for (const held of state.sorting) {
      const array = state.aliases.get(held);
      if (array === undefined || chain.includes(held) || (root.kind === "local" && root.local === held) || relate(array.path, path) === null) continue;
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
    const cause: Cause = { span: this.fn.def.span, origin: "passed", local: null, width: false, inside: null };
    return [...shares, { at: { steps: [], deep: false }, other: { ...old, root: this.paths.roots.old(path.root) }, cause, when: null }];
  }

  /** The root when the place is a whole temporary, whose value moves to its one use. */
  temporaryOf({ path }: Resolved): Root | null {
    return path.root.kind === "local" && path.steps.length === 0 && !path.deep && this.paths.isTemporary(path.root.local) ? path.root : null;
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
    const cause: Cause = { ...made, width: src.conversion === "narrower" };
    if (temporary !== null) {
      afterRead?.();
      this.replace(state, slot);
      if (cause.width) state.dups = state.dups.map((dup) => (dup.a.root === temporary || dup.b.root === temporary ? { ...dup, cause: { ...dup.cause, width: true } } : dup));
      state.rename(temporary, slot);
      this.log({ kind: "rename", temporary, to: slot });
      return;
    }
    this.readValue(src, source);
    afterRead?.();
    const isGone = (path: Path): boolean => isExactPath(slot) && contains(slot, path);
    const shares = this.namesOf(state, source.path).filter(({ other }) => !isGone(other));
    this.replace(state, slot);
    if (!isGone(source.path)) state.addDup(slot, source.path, cause);
    state.addShares(slot, shares, (own) => ({ ...cause, width: cause.width || own.width }));
  }

  private readValue(src: Ref, { path, chain }: Resolved): void {
    if (this.sink === null) return;
    this.log({ kind: "read", path });
    if (src.exprs.length > 0) this.sink.reads.push({ exprs: src.exprs, path, chain, position: this.sink.log.next(this.block) });
  }

  replace(state: State, slot: Path): void {
    state.replace(slot, this.isOuter(slot.root));
    this.log({ kind: "replace", path: slot });
  }

  private bind(state: State, local: LocalId, src: Ref, span: Span): void {
    const source = this.resolve(state, src);
    this.log({ kind: "bind", local });
    if (this.temporaryOf(source) === null && src.conversion === "none" && this.context.isAlias(local)) {
      this.name(state, src, span);
      this.sink?.aliases.add(local);
      state.aliases.set(local, source);
      return;
    }
    state.aliases.delete(local);
    this.assign(state, this.slotOf(local), src, { span, origin: "initialised", local: this.context.isAssigned(local) ? null : local, width: false, inside: null });
  }

  setIndex(state: State, local: LocalId, value: ReturnType<typeof valueOf>, length: { readonly array: Path; readonly offset: number } | null): void {
    state.setIndex(local, value, length);
    this.log({ kind: "index", local, value });
  }

  // Writes

  private store(state: State, op: StoreOp): void {
    const target = this.isWholeVariable(op.dst) ? { path: rootPath(op.dst.root), steps: null, chain: [] } : this.name(state, op.dst, op.span);
    const { array, slot } = appended(target.path);
    if (op.src !== null && isSameSlot(this.resolve(state, op.src).path, slot)) {
      for (const local of target.chain) this.sink?.rewritten.add(local);
      return this.readPlace(state, op.src, op.span);
    }
    const write = (): void => {
      if (op.init) return;
      if (array !== null) {
        this.recordWrite(state, { path: array, effect: "append", scalar: false, span: op.span, chain: target.chain, call: null, fills: false });
        this.change(state, array, { kind: "append" });
      } else this.recordWrite(state, { path: slot, effect: "slot", scalar: op.scalar, span: op.span, chain: target.chain, call: null, fills: op.fill });
    };
    if (op.src === null) {
      write();
      this.replace(state, slot);
    } else this.assign(state, slot, op.src, { span: op.span, origin: op.origin, local: null, width: false, inside: null }, write);
    if (array === null && !op.init) this.mayAppend(state, slot);
  }

  /** A write to the variable itself does not go through what it names. */
  private isWholeVariable({ root, steps }: Ref): boolean {
    return root.kind === "local" && steps.length === 0;
  }

  /** A write at the length of an array appends. */
  private mayAppend(state: State, slot: Path): void {
    const last = slot.steps.at(-1);
    if (last?.kind !== "elem") return;
    const end = termOf(last.index, END);
    if (end !== undefined && end.lo >= 0) return;
    const array: Path = { root: slot.root, steps: slot.steps.slice(0, -1), deep: false };
    state.mayAppend(array, last.index);
    this.log({ kind: "change", array, change: { kind: "grow", most: 1 } });
  }

  change(state: State, array: Path, change: Change): void {
    state.change(array, change);
    this.log({ kind: "change", array, change });
  }

  /** Records a write with the names it makes stale and the aliases it ends. Comes before the change of the state. */
  recordWrite(state: State, write: { readonly path: Path; readonly effect: Effect; readonly scalar: boolean; readonly span: Span; readonly chain: readonly LocalId[]; readonly call: CallWrite | null; readonly fills: boolean; readonly change?: Change }): void {
    const { sink } = this;
    if (sink === null) return;
    const { path, effect, scalar, span, chain, call } = write;
    const record: WriteRecord = {
      position: sink.log.next(this.block),
      path,
      effect,
      scalar,
      span,
      chain,
      stale: this.staleAfter(state, path, effect),
      // A write through a name is below the object it names, so it leaves the name its place. A path that is deep does not tell.
      ended: scalar || effect === "append" || write.fills ? [] : endedBy(state, path, effect, write.change ?? { kind: "permute" }).filter((local) => !chain.includes(local) && (call === null || !call.temporaries.has(local))),
      call,
    };
    sink.writes.push(record);
  }

  /** Records that a callee writes an object through one name and that `stale` are others of the caller. */
  recordDemand(stale: readonly Stale[], call: CallWrite, span: Span, path: Path): void {
    this.sink?.writes.push({ position: this.sink.log.next(this.block), path, effect: "slot", scalar: false, span, chain: [], stale, ended: [], call });
  }

  /** The other names of the object that a write changes: the one around the slot, or the array. */
  private staleAfter(state: State, path: Path, effect: Effect): readonly Stale[] {
    const out: Stale[] = [];
    for (const { a, b, cause } of state.dups) {
      for (const [own, other] of [[a, b], [b, a]] as const) {
        const above = relate(own, path)?.above ?? null;
        if (above !== null && (effect !== "slot" || isStrict(above))) out.push({ other: this.paths.extend(other, above), cause });
      }
    }
    return out;
  }

  private edit(state: State, op: EditOp): void {
    const { path: array, chain } = this.name(state, op.array, op.span);
    const change = this.changeOf(state, op, array);
    const removed = this.removedElement(state, op, array);
    if (removed !== null && op.result !== null && this.fn.live.after(this.block, this.index).has(op.result)) this.log({ kind: "read", path: removed });
    this.recordWrite(state, { path: array, effect: change.kind === "append" ? "append" : "move", scalar: false, span: op.span, chain, call: null, fills: false, change });
    const names = removed === null ? [] : this.namesOf(state, removed);
    this.change(state, array, change);
    if (op.result === null) return;
    this.begin(state, op.result);
    const slot = this.slotOf(op.result);
    const isRange = op.edit.kind === "remove" && op.edit.range;
    const gone = (path: Path): boolean => removed !== null && isSameSlot(path, removed);
    state.addShares(isRange ? this.paths.step(slot, SOME_ELEMENT) : slot, names.filter(({ other }) => !gone(other)), ({ width }) => ({ span: op.span, origin: "copied", local: null, width, inside: null }));
  }

  /** The slot whose object the operation takes out of the array. */
  private removedElement(state: State, { edit, result }: EditOp, array: Path): Path | null {
    if (result === null) return null;
    switch (edit.kind) {
      case "pop":
        return this.paths.step(array, { kind: "elem", index: LAST_INDEX });
      case "shift":
        return this.paths.step(array, { kind: "elem", index: valueOf(state, { kind: "affine", base: null, offset: 0 }) });
      case "remove":
        return this.paths.step(array, edit.range ? SOME_ELEMENT : { kind: "elem", index: elementIndex(this.paths, state, array, edit.at) });
      default:
        return null;
    }
  }

  private changeOf(state: State, { edit }: EditOp, array: Path): Change {
    switch (edit.kind) {
      case "append":
      case "clear":
      case "truncate":
      case "reverse":
      case "permute":
        return edit;
      case "pop":
        return { kind: "remove", at: LAST_INDEX, count: 1 };
      case "shift":
        return { kind: "remove", at: valueOf(state, { kind: "affine", base: null, offset: 0 }), count: 1 };
      case "insert":
      case "remove":
        return { kind: edit.kind, at: elementIndex(this.paths, state, array, edit.at), count: edit.count };
      default:
        return unreachable(edit, "edit");
    }
  }

  // Results

  private return(state: State, src: Ref | null, span: Span): void {
    if (src === null) return;
    const { def } = this.fn;
    const source = this.resolve(state, src);
    const place = this.returnedPlace(source, src);
    if (place !== null && !this.context.isPinned(def.id) && (this.returned.kind === "none" || (this.returned.kind === "place" && this.returned.path.root === place.path.root && sameSteps(this.returned.steps, place.steps)))) {
      this.sawPlace = true;
      this.readPlace(state, src, span);
      this.returned = { kind: "place", path: this.returned.kind === "place" ? widerPlace(this.returned.path, place.path) : place.path, steps: place.steps };
      return;
    }
    this.returned = { kind: "value" };
    this.assign(state, rootPath(this.paths.roots.ret(def.id)), src, { span, origin: "returned", local: null, width: false, inside: null });
  }

  private returnedPlace({ path, steps, lifted }: Resolved, src: Ref): { readonly path: Path; readonly steps: NonNullable<Resolved["steps"]> } | null {
    const { def, detached } = this.fn;
    const { root } = path;
    const isNamed = root.kind === "global" || (root.kind === "local" && def.params.some(({ local }) => local === root.local) && !detached.has(root.local));
    if (!isNamed || steps === null || path.deep || src.conversion !== "none" || def.async) return null;
    const isOption = this.context.types.get(def.ret).kind === "option";
    return { path, steps: isOption && !lifted ? [...steps, { kind: "some" }] : steps };
  }
}

/** One path for the places of two `return`s. */
function widerPlace(a: Path, b: Path): Path {
  return mapIndices(a, (index, prefix) => {
    const other = b.steps[prefix().steps.length];
    const next = other?.kind === "elem" ? other.index : other?.kind === "keyed" ? other.key : UNKNOWN;
    return index.filter((t) => isExact(t) && next.some((u) => u.base === t.base && isExact(u) && u.lo === t.lo));
  });
}

/** The array a write at the length appends to, and the slot the element then has. */
function appended(path: Path): { readonly array: Path | null; readonly slot: Path } {
  const last = path.steps.at(-1);
  const end = last?.kind === "elem" && !path.deep ? termOf(last.index, END) : undefined;
  if (end === undefined || !isExact(end) || end.lo !== -1) return { array: null, slot: path };
  const array: Path = { root: path.root, steps: path.steps.slice(0, -1), deep: false };
  return { array, slot: { ...array, steps: [...array.steps, { kind: "elem", index: LAST_INDEX }] } };
}

/** The binding aliases that name the slot or something below it, or an element that moves. */
function endedBy(state: State, path: Path, effect: Effect, change: Change): readonly LocalId[] {
  const out: LocalId[] = [];
  for (const [local, alias] of state.aliases) {
    const below = relate(path, alias.path)?.above ?? null;
    if (below === null) continue;
    const [step] = below.steps;
    if (effect === "slot" || (step === undefined ? below.deep : step.kind === "elem" && movesElements(change, step.index))) out.push(local);
  }
  return out;
}
