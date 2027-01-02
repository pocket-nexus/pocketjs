/**
 * The identity check of the phase "built".
 *
 * An object of the source is a reference; in MIR it is an owned value of one place. The alias
 * analysis proves that a program cannot tell the two apart, or rejects it. This file tests
 * that claim while a program runs: a read that finds something else than JavaScript would
 * find is the internal error "alias-stale-read", whether or not the program shows it.
 *
 * The model. Each struct, sequence and sum carries the object of JavaScript it stands for
 * (`js`), and the object holds what JavaScript has in it. An option, a union and a newtype
 * have no identity of their own in JavaScript, so they are looked through. The invariant: for
 * each storage slot of the program that JavaScript has too, the value there stands for what
 * JavaScript has there. Where the two differ, the slot either belongs to a copy whose object
 * was written through another copy, which shows as a difference between the value and its
 * object, or the value says so itself (`meant`).
 *
 * How an aggregate reaches a place at "built", and what it does to identity:
 * - An `aggregate` or `array` rvalue, and a runtime operation that gives a new sequence, make
 *   an object. The parts are the operands, which keep theirs. A spread of an object is such a
 *   literal whose operands are reads of the fields; `map`, `filter` and the like are loops
 *   that push to a new array.
 * - A `use` keeps the object, unless the lowering says what JavaScript makes there (`Makes`).
 *   So does an aggregate that stands for a conversion: it has the object of the value it was
 *   made from, as long as the two have the same parts.
 * - An argument, a result, a capture of a closure and the element a removal gives are values
 *   that are passed on with what they carry.
 * - A `ref` rvalue, the item of a loop over places and a parameter passed by reference are
 *   names of the source. Each remembers what it holds (`Named`), because JavaScript's name
 *   keeps the object when the place gets another one. The names that pass one variable on
 *   from call to call share this, so that an assignment of a captured variable by one of
 *   them is seen by all.
 * - An object that the source has in its hands and MIR has no local for is in a note: see
 *   `NotedObject` in nodes.ts. A place with the mark of a note is a place with such a name.
 * - A `take` leaves a value that says what JavaScript still has there. It can be passed on,
 *   overwritten or dropped. Nothing may look at it.
 * - A value from outside, a constant and a default are made into objects of their own.
 *
 * Why a stale read does not pass: a program sees an aggregate through its scalars, lengths,
 * presences and variants alone. Each such read goes through `read`, `inspect`, `length`,
 * `whole` or `deep`. They compare the value with its object at every step below the name the
 * place starts from, and the step itself with what JavaScript has there: a scalar by its
 * value, an aggregate by its object. A part that differs is an error at once when it is a
 * scalar or when something below it is read, and goes on marked when it is passed on.
 *
 * Writes. A write goes to the object the value around the place carries, which is the object
 * JavaScript writes: the steps to it were compared. Every other copy that carries the object
 * now differs from it in this part. A change of an array in place is applied to the value and
 * to the object.
 *
 * Cost: a value and its object share the content (`fields`, `items`) until a write through
 * another copy separates them, so a comparison is mostly that of two pointers.
 *
 * What is not seen:
 * - A conversion that changes the form of a part, such as a union of texts to a text, gives a
 *   value that is taken for a new object.
 * - A variable that a closure keeps a copy of and that is assigned afterwards: the closure
 *   analysis rejects such a program.
 */

import { bug, CompilerBug, unreachable } from "../support/assert.ts";
import { renewed } from "./interp-identity-copy.ts";
import { describe, namesOf, objectIn, placeText } from "./interp-identity-text.ts";
import { type AnyJsObject, type Cause, isSame, JsArray, JsRecord, meaningOf } from "./interp-js.ts";
import { describeLocation, type Location, partOf, type Slot, type Step, UnitInstance } from "./interp-memory.ts";
import type { Site } from "./interp-ownership.ts";
import type { Update } from "./interp-rt/op.ts";
import { expectValue, type SeqValue, type Value } from "./interp-value.ts";

/** What the check needs from the run. */
export interface IdentityHost {
  /** The running statement. */
  here(): Site | null;
  /** The storage a message can name. */
  slots(): Iterable<Slot>;
  show(site: Site): string;
}

/** A read of a value that JavaScript does not have at that place. */
export class StaleReadError extends CompilerBug {
  constructor(
    message: string,
    /** The statement that reads; null for a read from outside the program. */
    readonly read: Site | null,
    readonly origin: Cause,
  ) {
    super(message, { pass: "interp" });
  }
}

/** Counts the elements of an array that is copied. */
type Pass = (elements: number) => void;

/** What a write of MIR does to the object around the place. */
type Effect =
  /** JavaScript writes the same part. */
  | "write"
  /** JavaScript writes nothing here: the new value stands for what was there. */
  | "keep"
  /** JavaScript writes nothing here, and the new value does not say so. */
  | "apart";

export class Identity {
  constructor(private readonly host: IdentityHost) {}

  // Objects

  /** A value that was made here, as a new object. Its parts have theirs. */
  made(value: Value): Value {
    if (typeof value !== "object") return value;
    if (value.kind === "seq") return value.js === undefined ? { ...value, js: new JsArray(value.items) } : value;
    if (value.kind === "struct" || value.kind === "sum") return value.js === undefined ? { ...value, js: new JsRecord(value.fields) } : value;
    return value;
  }

  /** A value from outside: each aggregate without an object gets one. */
  adopted(value: Value): Value {
    return renewed(value, (js) => js !== undefined);
  }

  /** The value as new objects at every depth. */
  fresh(value: Value): Value {
    return renewed(value);
  }

  /** The value as a new array of the same elements. What JavaScript copies is its own array. */
  newArray(value: Value): Value {
    if (typeof value !== "object" || value.kind !== "seq") return value;
    const js = objectOf(expectValue(meaningOf(value), "seq"));
    return { kind: "seq", items: value.items, js: new JsArray(js.items, js) };
  }

  /** The value as the array `held`, which has these elements from here on. */
  refilled(value: Value, held: Value): Value {
    const { items } = expectValue(value, "seq");
    const js = objectOf(expectValue(held, "seq"));
    js.items = items;
    js.wroteAll(this.host.here());
    return { kind: "seq", items, js };
  }

  // Reads

  /** The value at a location. Where JavaScript has another one, a scalar is an error and an aggregate is marked. */
  read(at: Location): Value {
    return this.walk(at, at.path.length);
  }

  /** The value at a location whose variant or presence is read. */
  inspect(at: Location): Value {
    const value = this.read(at);
    this.assertMeant(value, at);
    return value;
  }

  /** A value that an operation looks into. */
  opened(value: Value, at: Location): void {
    this.assertMeant(value, at);
  }

  /** The elements of an array are counted. */
  length(value: Value, at: Location | null = null): void {
    this.assertMeant(value, at);
    if (typeof value !== "object" || value.kind !== "seq") return;
    const js = objectOf(value);
    if (js.items.length !== value.items.length) this.report(`the length of ${placeText(at)}`, String(value.items.length), String(js.items.length), written(js.writeOf()), js);
  }

  /** Every element of an array is read or passed on. */
  whole(value: Value, at: Location | null = null): void {
    this.length(value, at);
    if (typeof value === "object" && value.kind === "seq") this.elements(value, 0, value.items.length, at);
  }

  /** The elements from `start` up to `end` are read or passed on, as `slice` counts them. */
  range(value: Value, start: number, end: number): void {
    this.assertMeant(value, null);
    if (typeof value !== "object" || value.kind !== "seq") return;
    const js = objectOf(value);
    if (js.items === value.items) return;
    if (value.items.slice(start, end).length !== js.items.slice(start, end).length) this.length(value);
    const from = start < 0 ? Math.max(0, value.items.length + start) : start;
    this.elements(value, from, end < 0 ? value.items.length + end : Math.min(end, value.items.length), null);
  }

  private elements(value: SeqValue, start: number, end: number, at: Location | null): void {
    const js = objectOf(value);
    if (js.items === value.items) return;
    for (let i = start; i < end; i++) {
      const [own, theirs] = [value.items[i], js.items[i]];
      if (own === undefined || theirs === undefined) return bug("two arrays of one length have an element at different positions");
      if (!isSame(own, theirs)) this.report(`the element ${i} of ${placeText(at)}`, describe(own), describe(theirs), written(js.writeOf(i)), js);
    }
    // All of it is the same, so the two can share it again.
    if (start === 0 && end === value.items.length && end === js.items.length) js.items = value.items;
  }

  /** Everything the value holds is read. The value can be nested as deep as the memory allows. */
  deep(root: Value): void {
    const seen = new Set<Value>();
    const open: Value[] = [root];
    for (let value = open.pop(); value !== undefined; value = open.pop()) {
      if (typeof value !== "object" || seen.has(value)) continue;
      this.assertMeant(value, null);
      switch (value.kind) {
        case "seq":
          seen.add(value);
          // A value that the host made and did not pass to the program has no object.
          if (value.js !== undefined) this.whole(value);
          for (const item of value.items) open.push(item);
          break;
        case "struct":
        case "sum": {
          seen.add(value);
          const { js, fields } = value;
          for (const [name, own] of fields) {
            if (js !== undefined && js.fields !== fields) {
              const theirs = fieldOf(js, name);
              if (!isSame(own, theirs)) this.report(`the field "${name}"`, describe(own), describe(theirs), written(js.writeOf(name)), js);
            }
            open.push(own);
          }
          break;
        }
        case "union":
          open.push(value.member);
          break;
        case "some":
        case "newtype":
          open.push(value.value);
          break;
        case "unit":
        case "none":
        case "enum":
        case "unitref":
          break;
        default:
          return unreachable(value, "value");
      }
    }
  }

  /** The value behind the first `length` steps of a location. The steps below the name of the location are compared. */
  private walk(at: Location, length: number): Value {
    const { root, path, named } = at;
    if (root instanceof UnitInstance) return bug(`${describeLocation(at)} is storage, not a value`);
    const from = named?.depth ?? 0;
    let value = root.value ?? bug(`${root.name} is used before it has a value`);
    for (let i = 0; ; i++) {
      if (named !== undefined && i === from && !isSame(value, named.held)) {
        value = this.differs(at, i, value, named.held, { how: "written", site: this.writeAbove(at, i) });
      }
      const step = path[i];
      if (i === length || step === undefined) return value;
      value = i < from ? partOf(value, step) : this.part(at, i, value, step);
    }
  }

  /** The part a step selects, compared with what JavaScript has there. */
  private part(at: Location, i: number, value: Value, step: Step): Value {
    this.assertMeant(value, at, i);
    switch (step.kind) {
      case "field":
      case "variantField": {
        const own = partOf(value, step);
        const { js, fields } = expectValue(value, step.kind === "field" ? "struct" : "sum");
        if (js === undefined || js.fields === fields) return own;
        const name = step.kind === "field" ? step.name : step.field;
        const theirs = fieldOf(js, name);
        return isSame(own, theirs) ? own : this.differs(at, i + 1, own, theirs, written(js.writeOf(name)), js);
      }
      case "elem": {
        const { js, items } = expectValue(value, "seq");
        if (js === undefined || js.items === items) return partOf(value, step);
        this.assertPosition(at, i, items, js, step.index);
        const own = partOf(value, step);
        const theirs = js.items[step.index] ?? bug("an element without a value");
        return isSame(own, theirs) ? own : this.differs(at, i + 1, own, theirs, written(js.writeOf(step.index)), js);
      }
      case "variant":
      case "some":
      case "inner":
        return partOf(value, step);
      default:
        return unreachable(step, "step");
    }
  }

  /** An array has an element at a position exactly when JavaScript's array has one. */
  private assertPosition(at: Location, i: number, items: readonly Value[], js: JsArray, index: number): void {
    const [own, theirs] = [items[index], js.items[index]];
    if ((own === undefined) === (theirs === undefined)) return;
    const text = (value: Value | undefined): string => (value === undefined ? "no element" : "an element");
    this.report(placeText(at, i + 1), text(own), text(theirs), written(js.writeOf(index)), js);
  }

  // Names

  /**
   * The location as a new name of the source sees it. `shared`: a name that stands for the
   * variable another name stands for, as a captured variable that is passed on.
   */
  named(at: Location, shared: boolean): Location {
    const { path, named } = at;
    const depth = path.length;
    if (named !== undefined && named.depth === depth) return shared ? at : { ...at, named: { held: named.held, depth } };
    return { ...at, named: { held: this.meaningAt(at), depth } };
  }

  /** What JavaScript has at a location. To name a place is no read of it. */
  private meaningAt(at: Location): Value {
    const { path } = at;
    const step = path.at(-1);
    if (step === undefined) return meaningOf(this.walk(at, 0));
    const outer = this.walk(at, path.length - 1);
    this.assertMeant(outer, at, path.length - 1);
    if (typeof outer === "object" && (outer.kind === "struct" || outer.kind === "sum") && outer.js !== undefined && (step.kind === "field" || step.kind === "variantField")) {
      return meaningOf(fieldOf(outer.js, step.kind === "field" ? step.name : step.field));
    }
    if (typeof outer === "object" && outer.kind === "seq" && outer.js !== undefined && step.kind === "elem") {
      this.assertPosition(at, path.length - 1, outer.items, outer.js, step.index);
      const theirs = outer.js.items[step.index];
      if (theirs !== undefined) return meaningOf(theirs);
    }
    return meaningOf(partOf(outer, step));
  }

  // Writes

  /** An assignment of the place at a location. */
  write(at: Location, value: Value, pass: Pass): void {
    const { path, named } = at;
    const last = path.findLastIndex(isInside);
    // JavaScript reads the objects around the part. A variable that a reference stands for has none.
    if (last >= 0 && (named === undefined || named.depth <= last)) this.assertMeant(this.walk(at, last), at, last);
    this.replace(at, value, "write", pass);
    const site = this.host.here();
    if (last < 0) rootOf(at).written = site;
    if (named !== undefined && last < named.depth) named.held = meaningOf(rawAt(at, named.depth));
  }

  /** Takes the value out of a place and leaves `empty` there. */
  take(at: Location, empty: Value, pass: Pass): Value {
    const value = this.read(at);
    const cause: Cause = { how: "taken", site: this.host.here() };
    const left = typeof value === "object" && typeof empty === "object" && canBeMarked(empty) ? { ...empty, meant: { value: meaningOf(value), cause } } : null;
    this.replace(at, left ?? empty, left === null ? "apart" : "keep", pass);
    return value;
  }

  /**
   * An operation changed the array `before` at a location in place. `again` applies it to
   * another content of the array. Gives the result of the operation.
   */
  update(at: Location, before: Value, after: Update, again: (target: Value) => Update, pass: Pass): Value {
    const { items, js = bug("an array without an object") } = expectValue(before, "seq");
    let { result } = after;
    if (js.items === items) js.items = expectValue(after.value, "seq").items;
    else {
      const theirs = again({ kind: "seq", items: js.items });
      js.items = expectValue(theirs.value, "seq").items;
      result = this.resultOf(result, theirs.result, js);
    }
    js.wroteAll(this.host.here());
    this.replace(at, { kind: "seq", items: expectValue(after.value, "seq").items, js }, "keep", pass);
    return this.made(result);
  }

  /** The result of an operation, and the one JavaScript has. */
  private resultOf(own: Value, theirs: Value, js: JsArray): Value {
    if (typeof own === "object" && typeof theirs === "object" && own.kind === "seq" && theirs.kind === "seq") return { ...own, js: new JsArray(theirs.items) };
    return isSame(own, theirs) ? own : this.differs(null, 0, own, theirs, written(js.writeOf()), js);
  }

  private replace(at: Location, value: Value, effect: Effect, pass: Pass): void {
    const root = rootOf(at);
    const last = at.path.findLastIndex(isInside);
    root.value = at.path.length === 0 ? value : this.rebuilt(at, root.value ?? bug(`${root.name} is used before it has a value`), 0, value, last, effect, pass);
  }

  /** The value with another part. `last`: the step into the innermost object, which is the one a write goes to. */
  private rebuilt(at: Location, outer: Value, i: number, value: Value, last: number, effect: Effect, pass: Pass): Value {
    const step = at.path[i];
    if (step === undefined) return value;
    if (i === last && step.kind === "elem") {
      const { items, js } = expectValue(outer, "seq");
      if (js !== undefined && js.items !== items) this.assertPosition(at, i, items, js, step.index);
    }
    const part = this.rebuilt(at, partOf(outer, step), i + 1, value, last, effect, pass);
    const isTarget = i === last && effect === "write";
    const isApart = i === last && effect === "apart";
    switch (step.kind) {
      case "field":
      case "variantField": {
        const struct = expectValue(outer, step.kind === "field" ? "struct" : "sum");
        const name = step.kind === "field" ? step.name : step.field;
        const { fields, js } = struct;
        const changed = new Map(fields).set(name, part);
        if (js !== undefined && !isApart) {
          if (js.fields === fields) js.fields = changed;
          else if (isTarget) js.fields = new Map(js.fields).set(name, part);
          if (isTarget) js.wrote(name, this.host.here());
        }
        return { ...struct, fields: changed };
      }
      case "elem": {
        const array = expectValue(outer, "seq");
        const { items, js } = array;
        pass(items.length);
        const changed = items.with(step.index, part);
        if (js !== undefined && !isApart) {
          if (js.items === items) js.items = changed;
          else if (isTarget) js.items = js.items.with(step.index, part);
          if (isTarget) js.wrote(step.index, this.host.here());
        }
        return { ...array, items: changed };
      }
      case "variant":
        return { kind: "union", variant: step.name, member: part };
      case "some":
        return { kind: "some", value: part };
      case "inner":
        return { kind: "newtype", value: part };
      default:
        return unreachable(step, "step");
    }
  }

  // Reports

  /** The value is looked into, so it has to be the one JavaScript has. */
  private assertMeant(value: Value, at: Location | null, depth?: number): void {
    if (typeof value !== "object" || value.meant === undefined) return;
    const { value: theirs, cause } = value.meant;
    this.report(placeText(at, depth), cause.how === "taken" ? "what a take left" : describe(value), describe(theirs), cause, objectIn(theirs));
  }

  /** The value at a place where JavaScript has `theirs`, as it is passed on. A scalar is read where it is passed on. */
  private differs(at: Location | null, depth: number, own: Value, theirs: Value, cause: Cause, js: AnyJsObject | null = null): Value {
    if (typeof own === "object" && canBeMarked(own)) return { ...own, meant: { value: meaningOf(theirs), cause } };
    return this.report(placeText(at, depth), describe(own), describe(theirs), cause, js);
  }

  private report(what: string, own: string, theirs: string, cause: Cause, js: AnyJsObject | null): never {
    const read = this.host.here();
    const names = js === null ? [] : namesOf(js, this.host.slots());
    const lines = [
      `alias-stale-read: ${what} is ${own}, and in JavaScript it is ${theirs}`,
      `read ${read === null ? "from outside the program" : this.siteText(read)}`,
      `${cause.how} ${cause.site === null ? "where the value was made" : this.siteText(cause.site)}`,
      ...(names.length === 0 ? [] : [`the object is at ${names.join(", ")}`]),
    ];
    throw new StaleReadError(lines.join("\n  "), read, cause);
  }

  private siteText(site: Site): string {
    const { file, start, end } = site.stmt.span;
    return `${this.host.show(site)} (file ${file}, ${start}..${end})`;
  }

  /** The last write of the place behind the first `depth` steps of a location, or of an object around it. */
  private writeAbove(at: Location, depth: number): Site | null {
    const { root, path } = at;
    if (root instanceof UnitInstance) return null;
    let found = root.written;
    let value = root.value;
    for (const step of path.slice(0, depth)) {
      if (value === undefined) break;
      if (typeof value === "object" && (value.kind === "struct" || value.kind === "sum") && (step.kind === "field" || step.kind === "variantField")) {
        found = value.js?.writeOf(step.kind === "field" ? step.name : step.field) ?? found;
      }
      if (typeof value === "object" && value.kind === "seq" && step.kind === "elem") found = value.js?.writeOf(step.index) ?? found;
      value = partOf(value, step);
    }
    return found;
  }
}

const ABSENT: Value = { kind: "none" };

const written = (site: Site | null): Cause => ({ how: "written", site });

/** Whether a step goes into an object of JavaScript. */
function isInside({ kind }: Step): boolean {
  return kind === "field" || kind === "elem" || kind === "variantField";
}

/** A scalar has no room for what JavaScript has in its place. */
function canBeMarked({ kind }: Extract<Value, object>): boolean {
  return kind !== "unit" && kind !== "enum" && kind !== "unitref";
}

function rootOf({ root }: Location): Slot {
  return root instanceof UnitInstance ? bug(`a value is written over the unit "${root.name}"`) : root;
}

function rawAt(at: Location, depth: number): Value {
  const root = rootOf(at);
  return at.path.slice(0, depth).reduce(partOf, root.value ?? bug(`${root.name} has no value after a write`));
}

function objectOf({ js }: SeqValue): JsArray {
  return js ?? bug("an array without an object");
}

/** A property that the type of a converted value has and the one it was made from has not is absent. */
function fieldOf(js: JsRecord, name: string): Value {
  return js.fields.get(name) ?? ABSENT;
}
