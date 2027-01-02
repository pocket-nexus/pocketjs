// Runs HIR with the decisions of the alias analysis, in the way the output runs it: every
// slot has a value of its own, a read makes a copy (or takes the value out, when the facts
// say so), a binding alias and a "mut" argument are places. What a program computes here is
// what JavaScript computes exactly when the analysis is right. Supports the constructs of
// `alias-programs.ts`.

import type { AliasFacts } from "../../../microts/compiler/analysis/alias-facts.ts";
import type { ClosureFacts } from "../../../microts/compiler/analysis/closure-facts.ts";
import type { HirBlock, HirCallExpr, HirExpr, HirFnDef, HirIntrinsicExpr, HirProgram, HirStmt } from "../../../microts/compiler/hir/nodes.ts";
import type { DefId, ExprId, LocalId } from "../../../microts/compiler/support/ids.ts";
import { below, binary, cell, copy, elements, Fn, type Frame, Instance, isAppend, peek, type Place, read, Stopped, TAKEN, unsupported, type Value, write } from "./alias-machine-values.ts";

type Flow = { readonly kind: "next" | "break" | "continue" } | { readonly kind: "return"; readonly place: Place | null };
const NEXT: Flow = { kind: "next" };

export class Machine {
  private readonly globals = new Map<DefId, Place>();
  private steps = 0;

  constructor(
    private readonly program: HirProgram,
    private readonly closures: ClosureFacts,
    private readonly facts: AliasFacts,
  ) {
    for (const { init } of program.modules) if (init !== null) this.invoke(this.fn(init), [], null, false);
  }

  run(name: string): readonly Value[] {
    this.steps = 0;
    for (const def of this.program.defs) {
      if (def.kind !== "fn" || def.name !== name) continue;
      const result = read(this.invoke(def, [], null, false));
      if (Array.isArray(result)) return result;
    }
    throw new Error(`no result from ${name}`);
  }

  private fn(id: DefId): HirFnDef {
    const def = this.program.defs.get(id);
    if (def.kind !== "fn") throw new Error("not a function");
    return def;
  }

  /** `asPlace`: the result is the place the `return` names; otherwise it is a cell with a value. */
  private invoke(def: HirFnDef, args: readonly Place[], parent: Frame | null, asPlace: boolean): Place {
    const frame: Frame = { places: new Map(), parent };
    def.params.forEach(({ local }, i) => frame.places.set(local, args[i] ?? cell(null)));
    const flow = this.block(def.body, frame, asPlace);
    return flow.kind === "return" ? (flow.place ?? cell(null)) : cell(null);
  }

  // Statements

  private block({ stmts }: HirBlock, frame: Frame, asPlace: boolean): Flow {
    for (const stmt of stmts) {
      const flow = this.stmt(stmt, frame, asPlace);
      if (flow.kind !== "next") return flow;
    }
    return NEXT;
  }

  private stmt(stmt: HirStmt, frame: Frame, asPlace: boolean): Flow {
    if (++this.steps > 20_000) throw new Stopped("too many steps");
    switch (stmt.kind) {
      case "let":
        frame.places.set(stmt.local, stmt.init === null ? cell(null) : this.bind(stmt.local, stmt.init, frame));
        return NEXT;
      case "globalInit":
        if (this.facts.modulePlace(stmt.def) === null) this.globals.set(stmt.def, cell(this.value(stmt.value, frame)));
        else this.globals.set(stmt.def, this.place(stmt.value, frame));
        return NEXT;
      case "expr":
        this.evaluate(stmt.expr, frame);
        return NEXT;
      case "if":
        return this.value(stmt.cond, frame) === true ? this.block(stmt.then, frame, asPlace) : stmt.else === null ? NEXT : this.block(stmt.else, frame, asPlace);
      case "while":
        while (this.value(stmt.cond, frame) === true) {
          const flow = this.block(stmt.body, frame, asPlace);
          if (flow.kind === "return") return flow;
          if (flow.kind === "break") break;
        }
        return NEXT;
      case "for":
        for (const init of stmt.init) this.stmt(init, frame, asPlace);
        while (stmt.cond === null || this.value(stmt.cond, frame) === true) {
          const flow = this.block(stmt.body, frame, asPlace);
          if (flow.kind === "return") return flow;
          if (flow.kind === "break") break;
          if (stmt.step !== null) this.evaluate(stmt.step, frame);
        }
        return NEXT;
      case "forOf": {
        const array = this.held(stmt.iterable, frame);
        for (let i = 0; i < elements(array).length; i++) {
          frame.places.set(stmt.binder, this.element(stmt.binder, below(array, i)));
          const flow = this.block(stmt.body, frame, asPlace);
          if (flow.kind === "return") return flow;
          if (flow.kind === "break") break;
        }
        return NEXT;
      }
      case "break":
      case "continue":
        return { kind: stmt.kind };
      case "return":
        if (stmt.value === null) return { kind: "return", place: null };
        return { kind: "return", place: asPlace ? this.place(stmt.value, frame) : cell(this.value(stmt.value, frame)) };
      case "block":
        return this.block(stmt.block, frame, asPlace);
      default:
        throw new Error(`statement ${stmt.kind} is not supported`);
    }
  }

  private evaluate(expr: HirExpr, frame: Frame): void {
    if (isPlaceForm(expr)) this.place(expr, frame);
    else this.value(expr, frame);
  }

  private bind(local: LocalId, init: HirExpr, frame: Frame): Place {
    if (this.facts.local(local).kind === "owned") return cell(this.value(init, frame));
    const place = this.place(init, frame);
    // Whether an optional alias names something is decided here. A name that is never used can be made for a place whose value was taken.
    return peek(place) === null ? cell(null) : place;
  }

  /** The variable for an element of the array a loop runs over. */
  private element(local: LocalId, place: Place): Place {
    return this.facts.local(local).kind === "alias" ? place : cell(copy(read(place)));
  }

  // Places

  /** A place that is used after other code has run. */
  private held(expr: HirExpr, frame: Frame): Place {
    return this.facts.hold(expr.id) === "value" ? cell(this.value(expr, frame)) : this.place(expr, frame);
  }

  private variable(local: LocalId, frame: Frame): Place {
    for (let at: Frame | null = frame; at !== null; at = at.parent) {
      const place = at.places.get(local);
      if (place !== undefined) return place;
    }
    throw new Error(`variable ${this.program.locals.get(local).name} has no value`);
  }

  private place(expr: HirExpr, frame: Frame): Place {
    switch (expr.kind) {
      case "local":
        return this.variable(expr.local, frame);
      case "global": {
        const place = this.globals.get(expr.def);
        if (place === undefined) throw new Error("a module-level binding is not initialised");
        return place;
      }
      case "field":
        return below(this.held(expr.object, frame), expr.name);
      case "index": {
        const object = this.held(expr.object, frame);
        return below(object, this.number(expr.index, frame));
      }
      case "narrow": {
        const place = this.place(expr.value, frame);
        if (expr.how === "some" && read(place) === null) throw new Stopped("an absent value is used");
        return place;
      }
      case "coerce":
        return expr.how === "some" ? this.place(expr.value, frame) : cell(this.value(expr, frame));
      case "cond":
        return this.value(expr.cond, frame) === true ? this.place(expr.then, frame) : this.place(expr.else, frame);
      case "call":
        return this.call(expr, frame);
      case "optChain": {
        const base = this.place(expr.base, frame);
        if (read(base) === null) return cell(null);
        frame.places.set(expr.binder, this.element(expr.binder, base));
        return this.place(expr.body, frame);
      }
      case "intrinsic":
        if (expr.op === "arr.find") return this.find(expr, frame);
        if (expr.op === "arr.at") return this.at(expr, frame);
        return cell(this.value(expr, frame));
      case "seq":
        for (const stmt of expr.stmts) this.stmt(stmt, frame, false);
        return this.place(expr.value, frame);
      default:
        return cell(this.value(expr, frame));
    }
  }

  // Values

  private number(expr: HirExpr, frame: Frame): number {
    const value = this.value(expr, frame);
    if (typeof value !== "number") throw new Error("not a number");
    return value;
  }

  /** The value of a place, as a copy or taken out of it. */
  private load(place: Place, expr: ExprId): Value {
    const value = read(place);
    if (value === null || typeof value !== "object") return value;
    if (this.facts.read(expr) === "read") return copy(value);
    write(place, TAKEN);
    return value;
  }

  private value(expr: HirExpr, frame: Frame): Value {
    // A conversion makes a new object with the properties of the other type.
    if (expr.kind === "coerce" && expr.how !== "some") return copy(this.value(expr.value, frame));
    if (isPlaceForm(expr) && expr.kind !== "intrinsic" && expr.kind !== "cond" && expr.kind !== "seq") {
      const place = this.place(expr, frame);
      return this.load(place, expr.id);
    }
    switch (expr.kind) {
      case "literal":
        return expr.value.kind === "int" ? Number(expr.value.value) : expr.value.kind === "bool" ? expr.value.value : null;
      case "cond":
        return this.value(this.value(expr.cond, frame) === true ? expr.then : expr.else, frame);
      case "seq":
        for (const stmt of expr.stmts) this.stmt(stmt, frame, false);
        return this.value(expr.value, frame);
      case "lambda":
        return this.closure(expr.def, frame);
      case "fnRef":
        return new Fn(expr.def, null, false);
      case "unary": {
        if (expr.op === "isSome") return read(this.place(expr.operand, frame)) !== null;
        if (expr.op === "isUndefined") return read(this.place(expr.operand, frame)) === null;
        const operand = this.value(expr.operand, frame);
        return expr.op === "not" ? operand !== true : expr.op === "neg" ? -Number(operand) : unsupported(expr.op);
      }
      case "binary":
        return binary(expr.op, this.number(expr.left, frame), this.number(expr.right, frame));
      case "logical": {
        const left = this.value(expr.left, frame);
        if (expr.op === "coalesce") return left === null ? this.value(expr.right, frame) : left;
        return (left === true) === (expr.op === "and") ? this.value(expr.right, frame) : left;
      }
      case "object":
        return new Instance(new Map(expr.parts.flatMap((part) => (part.kind === "field" ? [[part.name, this.value(part.value, frame)] as const] : [...this.instance(part.value, frame).fields]))));
      case "array":
        return expr.parts.flatMap((part) => (part.kind === "item" ? [this.value(part.value, frame)] : elements(cell(this.value(part.value, frame)))));
      case "assign": {
        const place = this.place(expr.place, frame);
        if (expr.op === "coalesce") {
          if (read(place) === null) write(place, this.value(expr.value, frame));
          return null;
        }
        const old = expr.op === "set" ? 0 : read(place);
        const value = this.facts.read(expr.value.id) === "takeToReplace" && isAppend(place) ? copy(read(this.place(expr.value, frame))) : this.value(expr.value, frame);
        const next = expr.op === "set" ? value : expr.op === "add" || expr.op === "sub" ? binary(expr.op, Number(old), Number(value)) : unsupported(expr.op);
        write(place, next);
        return typeof next === "number" ? next : null;
      }
      case "intrinsic":
        return this.intrinsic(expr, frame);
      default:
        return unsupported(expr.kind);
    }
  }

  /** A stored function gets a copy of every captured variable; any other one uses the variables themselves. */
  private closure(def: DefId, frame: Frame): Fn {
    const { kind, captures } = this.closures.lambda(def);
    if (kind !== "escaping") return new Fn(def, frame, false);
    return new Fn(def, { places: new Map(captures.map(({ local, storage }) => [local, storage === "cell" ? this.variable(local, frame) : cell(copy(read(this.variable(local, frame))))])), parent: null }, true);
  }

  private instance(expr: HirExpr, frame: Frame): Instance {
    const value = this.value(expr, frame);
    return value instanceof Instance ? value : unsupported("a spread of something else");
  }

  private intrinsic(expr: HirIntrinsicExpr, frame: Frame): Value {
    const [first, second, third, fourth] = expr.args;
    if (first === undefined) return unsupported(expr.op);
    if (expr.op === "arr.find") return this.load(this.find(expr, frame), expr.id);
    if (expr.op === "arr.at") return this.load(this.at(expr, frame), expr.id);
    if (expr.op === "num.imod") {
      const [left, right] = [this.value(first, frame), second === undefined ? null : this.value(second, frame)];
      return typeof left === "number" && typeof right === "number" ? left % right : unsupported("a remainder of something else");
    }
    const array = this.held(first, frame);
    const argument = (arg: HirExpr | undefined): Value => (arg === undefined ? unsupported(expr.op) : this.value(arg, frame));
    switch (expr.op) {
      case "arr.length":
        return elements(array).length;
      case "arr.push": {
        const value = argument(second);
        elements(array).push(value);
        return null;
      }
      case "arr.unshift": {
        const value = argument(second);
        elements(array).unshift(value);
        return null;
      }
      case "arr.pop":
        return elements(array).pop() ?? null;
      case "arr.shift":
        return elements(array).shift() ?? null;
      case "arr.reverse":
        elements(array).reverse();
        return null;
      case "arr.removeRange":
      case "arr.splice": {
        const start = Number(argument(second));
        const count = Number(argument(third));
        const items = fourth === undefined ? [] : elements(cell(argument(fourth)));
        return elements(array).splice(start, count, ...items);
      }
      case "arr.slice":
        return elements(array).slice(Number(argument(second)), Number(argument(third))).map((element) => copy(element));
      case "arr.filter":
      case "arr.map": {
        const out: Value[] = [];
        this.each(second, array, frame, (result, element) => {
          if (expr.op === "arr.map") out.push(result);
          else if (result === true) out.push(copy(read(element)));
          return false;
        });
        return out;
      }
      case "arr.sort":
        this.sort(second, array, frame);
        return null;
      case "arr.toSorted": {
        const out = cell(copy(read(array)));
        this.sort(second, out, frame);
        return read(out);
      }
      case "arr.forEach":
        this.each(second, array, frame, () => false);
        return null;
      default:
        return unsupported(expr.op);
    }
  }

  private at({ args, op }: HirIntrinsicExpr, frame: Frame): Place {
    const [array, index] = args;
    if (array === undefined || index === undefined) return unsupported(op);
    const place = this.held(array, frame);
    const position = this.number(index, frame);
    return below(place, position < 0 ? elements(place).length + position : position);
  }

  /** The elements are on their way while the comparator runs: it gets a place for each of its two. */
  private sort(callback: HirExpr | undefined, array: Place, frame: Frame): void {
    const fn = callback === undefined ? null : this.value(callback, frame);
    if (!(fn instanceof Fn)) return unsupported("a comparator");
    const def = this.fn(fn.def);
    const sorted = elements(array)
      .map((value) => cell(value))
      .sort((a, b) => Number(read(this.invoke(def, [a, b], fn.frame, false))));
    write(array, sorted.map(read));
  }

  private find({ args }: HirIntrinsicExpr, frame: Frame): Place {
    const [array, callback] = args;
    if (array === undefined) return unsupported("find");
    const place = this.held(array, frame);
    let found = cell(null);
    this.each(callback, place, frame, (result, element) => {
      if (result !== true) return false;
      found = element;
      return true;
    });
    return found;
  }

  private each(callback: HirExpr | undefined, array: Place, frame: Frame, done: (result: Value, element: Place) => boolean): void {
    const fn = callback === undefined ? null : this.value(callback, frame);
    if (!(fn instanceof Fn)) return unsupported("a callback");
    const def = this.fn(fn.def);
    // An element that a callback appends is not visited, and neither is one that a callback has removed.
    const count = elements(array).length;
    for (let i = 0; i < Math.min(count, elements(array).length); i++) {
      const args = def.params.map(({ local }, at) => (at === 0 ? this.element(local, below(array, i)) : at === 1 ? cell(i) : array));
      // The element is used after the callback: in its place, or as it was before the callback
      // when that put another element there.
      const element = below(array, i);
      const visited = read(element);
      const before = copy(visited, true);
      const result = read(this.invoke(def, args, fn.frame, false));
      const now = elements(array)[i];
      // A callback that takes the element leaves nothing to use: a use of it is a fault of the facts.
      const isInPlace = now === visited || now === TAKEN;
      if (done(result, isInPlace ? element : cell(before))) return;
    }
  }

  private call(expr: HirCallExpr, frame: Frame): Place {
    const callee = expr.callee.kind === "lambda" || expr.callee.kind === "fnRef" ? this.value(expr.callee, frame) : read(this.place(expr.callee, frame));
    if (!(callee instanceof Fn)) return unsupported("a callee");
    const def = this.fn(callee.def);
    const result = this.facts.callResult(expr.id);
    const args = expr.args.map((arg, i) => {
      const isPlace = this.facts.argMode(expr.id, i) === "mut" || (result.kind === "place" && result.root.kind === "param" && result.root.index === i);
      if (!isPlace) return cell(this.value(arg, frame));
      const place = this.place(arg, frame);
      return read(place) === null ? cell(null) : place;
    });
    return this.invoke(def, args, callee.frame, result.kind === "place");
  }
}

function isPlaceForm({ kind }: HirExpr): boolean {
  return kind === "local" || kind === "global" || kind === "field" || kind === "index" || kind === "narrow" || kind === "coerce" || kind === "call" || kind === "cond" || kind === "seq" || kind === "optChain";
}
