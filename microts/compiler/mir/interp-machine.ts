// The state of a run and every access to it: unit instances, statics, the frames of the
// running functions, places and operands.
//
// All reads of storage go through `load` and all writes through `store`. This is where
// the reactive, view and task waves attach:
// - `cellLocation` accepts plain cells with the access "raw" alone. A scheduler gives a
//   `Location` the cell and the access mode it was reached with; `load` then records the
//   dependency and refreshes a memo, and `store` compares and notifies. A cell passed to a
//   `mut` parameter notifies when `Calls.call` returns.
// - A batch is the time between the entry and the exit of `Interpreter.call`, so queued
//   reactions run before that function returns.
// - `instanceOf` finds instances by slot. The instances of a pool or an arena come from the
//   runtime operation that allocates one, which adds them to `instances`.
// - A view host is a part of `InterpHost`, used by the operations of a new file in interp-rt/.
// - An async function is not run before the phase "tasks-lowered"; after it, a task is a
//   state sum and an ordinary function that resumes it.

import { bug, unreachable } from "../support/assert.ts";
import type { CellId, MirLocalId, NoteId, StaticId, UnitId } from "../support/ids.ts";
import type { TypeInterner } from "../types/interner.ts";
import { Identity } from "./interp-identity.ts";
import type { Named } from "./interp-js.ts";
import { describeLocation, type Location, readAt, Slot, slotLocation, type Step, UnitInstance, writeAt } from "./interp-memory.ts";
import { type Loan, Ownership, type Site } from "./interp-ownership.ts";
import { DEFAULT_STEP_LIMIT, StepBudget } from "./interp-steps.ts";
import { MirTrap, trap } from "./interp-trap.ts";
import { SINGLETON_SLOT, ValueTypes } from "./interp-types.ts";
import { expectIndex, expectValue, seq, type Value } from "./interp-value.ts";
import type { CellAccessMode, MirFn, MirProgram, MirStmt, NotedObject, Operand, Place, PlaceBase, Projection } from "./nodes.ts";
import { printStmt } from "./print.ts";

/** What a program reaches outside itself. */
export interface InterpHost {
  log(text: string): void;
  /** A float in [0, 1). */
  random(): number;
  /** The model clock in milliseconds. */
  now(): number;
}

export interface InterpOptions {
  /** Steps of one run. Default: `DEFAULT_STEP_LIMIT`; interp-steps.ts says what a step is. */
  readonly stepLimit?: number;
  /** Nested calls. Default: 1000. */
  readonly depthLimit?: number;
  /** The bytes of a file named by a static, with the path of the static. Needed when the program has one. */
  readonly readBytes?: (path: string) => Uint8Array;
  /**
   * Compares what the program reads with what JavaScript has there, in the phase "built": see
   * interp-identity.ts. A difference is a StaleReadError. The program has to be lowered with
   * notes: without them an object that MIR has no name for is not compared, and a copy that
   * is a new object in the source is taken for the old one. Default: off.
   */
  readonly checkIdentity?: boolean;
}

const DEFAULT_DEPTH_LIMIT = 1000;

/**
 * The references a declaration keeps until its scope ends: its own, and for a local that is
 * bound in an inner scope also those it was derived from, which are in use as long as it is.
 * Empty before the binding.
 */
export type HeldLoans = Loan[];

/** One activation of a function. */
export class Frame {
  /**
   * The storage of a "value" local, or the location a reference local names. Absent
   * before the declaration runs. A declaration in a loop makes new storage in each turn.
   */
  readonly locals: (Location | undefined)[] = [];
  /** The activation that called this one. Null for a call from outside. */
  caller: Frame | null = null;
  /** The references of the open scopes, innermost last. */
  readonly loans: HeldLoans[] = [];
  /** What each reference local that was declared without a value holds, from its last binding. Null while there is none, as in most frames. */
  bound: Map<MirLocalId, HeldLoans> | null = null;

  /** The objects of the notes, in a run that checks identity. Null while there is none. */
  notes: Map<NoteId, Named> | null = null;

  constructor(readonly fn: MirFn) {}
}

export class Machine {
  readonly types: ValueTypes;
  /** Null before the phase "owned". */
  readonly ownership: Ownership | null;
  /** Null unless the run checks identity. */
  readonly identity: Identity | null;
  private readonly instances = new Map<UnitId, UnitInstance[]>();
  private readonly statics = new Map<StaticId, Location>();
  /** The objects of the shared notes. */
  private readonly notes = new Map<NoteId, Named>();
  readonly steps: StepBudget;
  private readonly depthLimit: number;
  private depth = 0;
  private site: Site | null = null;
  /** The innermost activation, in a run that checks identity. */
  private running: Frame | null = null;

  constructor(
    readonly program: MirProgram,
    interner: TypeInterner,
    readonly host: InterpHost,
    private readonly options: InterpOptions,
  ) {
    this.types = new ValueTypes(program, interner);
    this.ownership = program.phase === "owned" ? new Ownership(() => this.site, (site) => this.showSite(site)) : null;
    this.identity = options.checkIdentity === true ? this.checkIdentity() : null;
    this.steps = new StepBudget(options.stepLimit ?? DEFAULT_STEP_LIMIT);
    this.depthLimit = options.depthLimit ?? DEFAULT_DEPTH_LIMIT;
    for (const unit of program.units) {
      const singleton = unit.storage.kind === "singleton" ? [this.newInstance(unit.id)] : [];
      this.instances.set(unit.id, singleton);
    }
  }

  private checkIdentity(): Identity {
    // From the next phases on, constants can be statics that several objects share.
    if (this.program.phase !== "built") return bug(`identity is checked in the phase built, not in "${this.program.phase}"`);
    return new Identity({ here: () => this.site, slots: () => this.slots(), show: (site) => this.showSite(site) });
  }

  /** The storage of the running functions, the innermost first, and of the units. */
  private *slots(): Iterable<Slot> {
    for (let frame = this.running; frame !== null; frame = frame.caller) {
      for (const at of frame.locals) if (at !== undefined && at.root instanceof Slot) yield at.root;
    }
    for (const instances of this.instances.values()) for (const { cells } of instances) yield* cells.values();
  }

  // Progress

  /** Starts a run from outside the program. The run before may have ended in a trap. */
  reset(): void {
    this.steps.reset();
    this.depth = 0;
    this.site = null;
    this.running = null;
    for (const instances of this.instances.values()) {
      for (const { loans, cells } of instances) {
        loans.length = 0;
        for (const cell of cells.values()) cell.loans.length = 0;
      }
    }
    for (const { root } of this.statics.values()) root.loans.length = 0;
  }

  tick(): void {
    this.steps.spend(1);
  }

  begin(fn: MirFn, stmt: MirStmt): void {
    this.returnTo(fn, stmt);
    this.tick();
  }

  /** The statement runs on after the body it has. */
  returnTo(fn: MirFn, stmt: MirStmt): void {
    this.site = { fn, stmt };
  }

  /** Enters a call and returns the calling statement, which `leave` makes the running one again. */
  enter(): Site | null {
    this.tick();
    this.depth += 1;
    if (this.depth > this.depthLimit) trap("recursion-limit", `more than ${this.depthLimit} nested calls`);
    return this.site;
  }

  /** The end of a call. A call that stops with an error does not come here: `reset` starts the next run. */
  leave(caller: Site | null): void {
    this.depth -= 1;
    this.site = caller;
  }

  /** Says which activation runs, for the messages of the identity check. */
  enterFrame(frame: Frame): void {
    if (this.identity === null) return;
    frame.caller = this.running;
    this.running = frame;
  }

  leaveFrame(frame: Frame): void {
    if (this.identity !== null) this.running = frame.caller;
  }

  locateTrap(caught: MirTrap): void {
    if (this.site === null || caught.fn !== null) return;
    caught.fn = this.site.fn.name;
    caught.span = this.site.stmt.span;
  }

  /** The running statement, for messages. */
  where(): string {
    return this.site === null ? "before the first statement" : this.showSite(this.site);
  }

  private showSite({ fn, stmt }: Site): string {
    const text = printStmt(stmt, fn, this.program, this.types.interner);
    const end = text.indexOf("\n");
    return `in "${fn.name}" at \`${end < 0 ? text : text.slice(0, end)}\``;
  }

  // Storage

  private newInstance(unit: UnitId): UnitInstance {
    const { name, cells } = this.program.units.get(unit);
    const instance = new UnitInstance(unit, this.instances.get(unit)?.length ?? SINGLETON_SLOT, name);
    for (const id of cells) instance.cells.set(id, new Slot("cell", `the cell "${this.program.cells.get(id).name}"`, undefined, instance));
    return instance;
  }

  instancesOf(unit: UnitId): readonly UnitInstance[] {
    return this.instances.get(unit) ?? [];
  }

  private instanceOf(value: Value, unit: UnitId): UnitInstance {
    const ref = expectValue(value, "unitref");
    const name = this.program.units.get(unit).name;
    if (ref.unit !== unit) return bug(`a reference of another unit selects an instance of "${name}"`);
    return this.instancesOf(unit)[ref.slot] ?? bug(`the unit "${name}" has no instance in the slot ${ref.slot}`);
  }

  cellOf(cell: CellId, slot: number): Location {
    const { unit } = this.program.cells.get(cell);
    return slotLocation(this.instanceOf({ kind: "unitref", unit, slot }, unit).cell(cell));
  }

  load(at: Location): Value {
    if (this.identity !== null) return this.identity.read(at);
    this.ownership?.read(at);
    return readAt(at);
  }

  /** The value of a location whose variant or presence is tested. */
  inspect(at: Location): Value {
    if (this.identity !== null) return this.identity.inspect(at);
    this.ownership?.inspect(at);
    return readAt(at);
  }

  store(at: Location, value: Value): void {
    this.assertWritable(at);
    if (this.identity !== null) return this.identity.write(at, value, this.pass);
    this.ownership?.write(at);
    this.write(at, value);
  }

  /** Takes the value out of a place and leaves the default of its type there. */
  take(at: Location, empty: Value): Value {
    if (this.identity === null) return this.exchange(at, empty);
    this.assertWritable(at);
    return this.identity.take(at, empty, this.pass);
  }

  /** Stores `value` and returns what was there. */
  exchange(at: Location, value: Value): Value {
    if (this.identity !== null) {
      const held = this.load(at);
      this.store(at, value);
      return held;
    }
    this.assertWritable(at);
    this.ownership?.exchange(at);
    const old = readAt(at);
    this.write(at, value);
    return old;
  }

  private write(at: Location, value: Value): void {
    writeAt(at, value, this.pass);
  }

  /** Counts the elements of an array that a write copies. */
  readonly pass = (elements: number): void => this.steps.pass(elements);

  assertWritable(at: Location): void {
    if (!at.writable) bug(`${describeLocation(at)} is written through a shared reference`);
  }

  // Locals

  /** What a local names: its own storage, or the place a reference local refers to. */
  local(frame: Frame, local: MirLocalId): Location {
    return frame.locals[local] ?? bug(`${localName(frame.fn, local)} is used before its declaration`);
  }

  /** Gives a "value" local new storage. */
  declareValue(frame: Frame, local: MirLocalId, value: Value | undefined): void {
    frame.locals[local] = slotLocation(new Slot("local", localName(frame.fn, local), value));
  }

  /**
   * Makes a reference local name a location. In the phase "owned" the local holds a
   * reference, which ends with the innermost open scope of the frame.
   */
  declareRef(frame: Frame, local: MirLocalId, at: Location): void {
    const { binding } = frame.fn.locals.get(local);
    if (binding === "value") bug(`the value local ${localName(frame.fn, local)} receives a reference`);
    frame.locals[local] = this.reference(frame, this.identity?.named(at, false) ?? at, binding === "mut");
  }

  /** Declares a reference local that a later statement binds. Until then a use of it finds nothing. */
  declareUnbound(frame: Frame, local: MirLocalId): void {
    const held: HeldLoans = [];
    frame.locals[local] = undefined;
    frame.loans.push(held);
    frame.bound ??= new Map();
    frame.bound.set(local, held);
  }

  /**
   * Gives a reference local that was declared without a value the location it names. The
   * reference lasts until the next binding of the local, or as long as the scope of the
   * declaration. The location can be reached through what the local named before.
   */
  bindRef(frame: Frame, local: MirLocalId, at: Location): void {
    const held = frame.bound?.get(local) ?? bug(`${localName(frame.fn, local)} is bound to a place, and was declared with one`);
    const named = this.lentLocation(at, false);
    const before = held.splice(0);
    frame.locals[local] = named;
    for (let loan = named.via; loan !== null; loan = loan.parent) hold(held, loan);
    for (const loan of before) this.ownership?.release(loan);
  }

  /** The location as it is seen through a new reference. */
  reference(frame: Frame, at: Location, mutable: boolean): Location {
    const lent = this.lentLocation(at, mutable);
    if (lent.via !== null) this.keep(frame, lent.via);
    return lent;
  }

  /** Keeps the reference until the innermost open scope ends. */
  keep(frame: Frame, loan: Loan): void {
    const held: HeldLoans = [];
    hold(held, loan);
    frame.loans.push(held);
  }

  private lentLocation(at: Location, mutable: boolean): Location {
    if (mutable) this.assertWritable(at);
    // The place has to exist when the reference is made.
    if (at.root instanceof Slot) readAt(at);
    return { ...at, writable: mutable, via: this.ownership?.lend(at, mutable) ?? null };
  }

  /** Ends the references declared since the frame had `height` of them. */
  closeScope(frame: Frame, height: number): void {
    while (frame.loans.length > height) {
      for (const loan of frame.loans.pop() ?? []) this.ownership?.release(loan);
    }
  }

  // Places

  /** Evaluates the operands of a place. Whether the place exists is tested by the access to it. */
  locate(frame: Frame, { base, proj, of }: Place): Location {
    const at = proj.length === 0 ? this.locateBase(frame, base) : this.project(frame, base, proj);
    return of === undefined || this.identity === null ? at : this.noted(frame, at, of, proj.length);
  }

  /** The location as it is seen from the object of a note, which is above the last of the `length` steps of its place. */
  private noted(frame: Frame, at: Location, { note, depth }: NotedObject, length: number): Location {
    const held = this.noteOf(frame, note);
    // A constant of a module is used before its declaration ran: JavaScript has no object there.
    return held === null ? at : { ...at, named: { held: held.held, depth: at.path.length - (length - depth) } };
  }

  /** What a note has; null for a shared one whose statement has not run. */
  noteOf(frame: Frame, note: NoteId): Named | null {
    return frame.notes?.get(note) ?? this.notes.get(note) ?? null;
  }

  /** Runs a statement "note". */
  note(frame: Frame, { id, shared, place }: Extract<MirStmt, { readonly kind: "note" }>): void {
    if (this.identity === null) return;
    const { named } = this.identity.named(this.locate(frame, place), false);
    if (named === undefined) return bug("a name without an object");
    if (shared) this.notes.set(id, named);
    else (frame.notes ??= new Map()).set(id, named);
  }

  private locateBase(frame: Frame, base: PlaceBase): Location {
    switch (base.kind) {
      case "local":
        return this.local(frame, base.local);
      case "cell":
        return this.cellLocation(frame, base.cell, base.instance, base.access);
      case "static":
        return this.staticLocation(base.static);
      case "cap":
        return bug("a place ends at a capability");
      default:
        return unreachable(base, "place base");
    }
  }

  private cellLocation(frame: Frame, cell: CellId, instance: Operand, access: CellAccessMode): Location {
    const { name, kind, unit } = this.program.cells.get(cell);
    if (kind.kind !== "plain") return laterWave(`the cell "${name}" of the kind "${kind.kind}"`, "reactive");
    if (access !== "raw") return laterWave(`the ${access} access to the cell "${name}"`, "reactive");
    return slotLocation(this.instanceOf(this.value(frame, instance), unit).cell(cell));
  }

  private project(frame: Frame, base: PlaceBase, proj: readonly Projection[]): Location {
    if (base.kind !== "cap") return this.follow(frame, this.locateBase(frame, base), proj);
    const [first, ...rest] = proj;
    const { kind, name } = this.program.caps.get(base.cap);
    if (first?.kind !== "unit" || kind.kind !== "unit") return bug(`the capability "${name}" is not followed by a unit instance`);
    const root = this.instanceOf(this.value(frame, first.instance), kind.unit);
    return this.follow(frame, { root, path: [], writable: true, via: null }, rest);
  }

  private follow(frame: Frame, from: Location, proj: readonly Projection[]): Location {
    let at = from;
    const path: Step[] = [...from.path];
    for (const step of proj) {
      if (step.kind !== "cell") path.push(this.step(frame, step));
      else if (at.root instanceof UnitInstance) at = { ...at, root: at.root.cell(step.cell) };
      else return bug(`a cell is selected in ${describeLocation(at)}`);
    }
    return { ...at, path };
  }

  private step(frame: Frame, step: Exclude<Projection, { readonly kind: "cell" }>): Step {
    switch (step.kind) {
      case "field":
      case "variant":
      case "variantField":
      case "some":
      case "inner":
        return step;
      case "tupleField":
        return { kind: "elem", index: step.index, fixed: true };
      case "index":
        return { kind: "elem", index: expectIndex(this.value(frame, step.index)), fixed: step.index.kind === "const" };
      case "unit":
        return bug("a unit instance is selected below a value");
      default:
        return unreachable(step, "projection");
    }
  }

  private staticLocation(id: StaticId): Location {
    const known = this.statics.get(id);
    if (known !== undefined) return known;
    const { name, ty, value } = this.program.statics.get(id);
    const held = value.kind === "const" ? this.types.tree(value.value, ty) : this.bytes(value.path);
    const at = slotLocation(new Slot("static", `the static "${name}"`, this.identity?.adopted(held) ?? held));
    this.statics.set(id, at);
    return at;
  }

  private bytes(path: string): Value {
    const read = this.options.readBytes ?? bug(`the program embeds the file ${path}, and the interpreter has no option "readBytes"`);
    return seq([...read(path)]);
  }

  // Operands

  /** The value of an operand in a position that owns it. */
  value(frame: Frame, operand: Operand): Value {
    switch (operand.kind) {
      case "const":
        return this.types.constant(operand.value, operand.ty);
      case "read":
        if (this.ownership !== null) return bug('an operand "read" in the phase owned');
        return this.readValue(this.locate(frame, operand.place));
      case "copy": {
        const { place } = operand;
        if (!this.types.copyable(place.ty)) this.discipline().violation("a value that is not bitwise copyable is copied");
        return this.load(this.locate(frame, place));
      }
      case "move":
        return this.move(frame, operand.place);
      case "borrow":
      case "borrowMut":
        return this.discipline().violation("a position that owns its value receives a reference: the output would need a clone");
      default:
        return unreachable(operand, "operand");
    }
  }

  private readValue(at: Location): Value {
    const value = this.load(at);
    // JavaScript makes a new object where the source names a constant.
    return this.identity !== null && at.root instanceof Slot && at.root.kind === "static" ? this.identity.fresh(value) : value;
  }

  move(frame: Frame, { base, proj }: Place): Value {
    const ownership = this.discipline();
    const owned = base.kind === "local" && frame.fn.locals.get(base.local).binding === "value";
    if (!owned) ownership.violation("a move starts from a place that is not rooted at a value local");
    return this.moveFrom(this.follow(frame, this.locateBase(frame, base), proj));
  }

  /** The caller has shown that the location is part of a value local. */
  moveFrom(at: Location): Value {
    const value = this.load(at);
    this.ownership?.move(at);
    return value;
  }

  /** The value of an operand in a position that only inspects it. */
  lent(frame: Frame, operand: Operand): Value {
    return operand.kind === "borrow" ? this.load(this.locate(frame, operand.place)) : this.value(frame, operand);
  }

  /** The argument for a parameter or operand that is passed by reference, as the callee sees it. */
  referent(frame: Frame, operand: Operand, mutable: boolean): Location {
    const wanted = this.ownership === null ? "read" : mutable ? "borrowMut" : "borrow";
    if (operand.kind === wanted) return this.reference(frame, this.locate(frame, operand.place), mutable);
    if (mutable) return bug(`the operand for a mutable reference has the mode "${operand.kind}"`);
    // A constant and a copied scalar have no place: the reference is to a temporary.
    if (operand.kind !== "const" && operand.kind !== "copy") return bug(`the operand for a shared reference has the mode "${operand.kind}"`);
    return this.temporary(this.value(frame, operand), false);
  }

  /** A location for a value that has no place. */
  temporary(value: Value, writable: boolean): Location {
    return { ...slotLocation(new Slot("temporary", "a temporary", value)), writable };
  }

  /** The rules of the phase "owned", for forms that exist in that phase alone. */
  discipline(): Ownership {
    return this.ownership ?? bug(`a form of the phase owned in the phase ${this.program.phase}`);
  }
}

function hold(held: HeldLoans, loan: Loan): void {
  loan.scopes += 1;
  held.push(loan);
}

export function localName(fn: MirFn, local: MirLocalId): string {
  const { name } = fn.locals.get(local);
  return name === "" ? `_${local}` : `_${local}:${name}`;
}

/** A construct a later wave of the interpreter runs. */
export function laterWave(feature: string, wave: string): never {
  return bug(`${feature} is not supported by the interpreter yet: it belongs to the ${wave} wave`);
}
