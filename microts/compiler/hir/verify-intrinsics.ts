// The argument and result types of the intrinsics. `intrinsics.ts` leaves them to the nodes;
// the types here are those of the std declarations and of the JavaScript operations:
// lengths, positions and codes are `i32`, and an argument that is one is any integer.

import { unreachable } from "../support/assert.ts";
import type { TyId } from "../support/ids.ts";
import { isInteger, isNumeric, type Ty } from "../types/ty.ts";
import type { HirIntrinsicExpr } from "./nodes.ts";
import type { VerifyContext } from "./verify-context.ts";

/** Checks the types of an intrinsic whose number of arguments fits. */
export function verifyIntrinsicTypes(cx: VerifyContext, expr: HirIntrinsicExpr): void {
  new Signature(cx, expr).check();
}

/** What the callback of an array operation returns. */
type CallbackResult = "bool" | "unit" | "any";

class Signature {
  private readonly args: readonly TyId[];

  constructor(
    private readonly cx: VerifyContext,
    private readonly expr: HirIntrinsicExpr,
  ) {
    this.args = expr.args.map((arg) => arg.ty);
  }

  check(): void {
    const { types } = this.cx;
    const { op } = this.expr;
    const { i32, str, bool, unit } = types;
    switch (op) {
      case "num.cast":
        this.takes(0, "a number", isNumeric);
        return this.yieldsKind("a number", isNumeric);
      case "num.truncToInt":
      case "num.floorToInt":
      case "num.ceilToInt":
      case "num.roundToInt":
        this.floats(0);
        return this.yields(i32);
      case "num.idiv":
      case "num.imod":
        this.integers(0);
        return this.sameTypes();
      case "num.min":
      case "num.max":
      case "num.abs":
      case "num.clamp":
      case "num.sign":
        this.takes(0, "a number", isNumeric);
        return this.sameTypes();
      case "num.isNaN":
      case "num.isFinite":
      case "num.isInteger":
        this.takes(0, "a number", isNumeric);
        return this.yields(bool);
      case "num.toFixed":
        this.floats(0);
        this.integers(1);
        return this.yields(str);
      case "num.toStringRadix":
        this.integers(0, 1);
        return this.yields(str);
      case "num.parseInt":
        this.texts(0);
        this.integers(1);
        return this.yieldsFloat();
      case "num.parseFloat":
      case "num.fromString":
        this.texts(0);
        return this.yieldsFloat();

      case "math.floor":
      case "math.ceil":
      case "math.round":
      case "math.trunc":
      case "math.sqrt":
      case "math.cbrt":
      case "math.sin":
      case "math.cos":
      case "math.tan":
      case "math.asin":
      case "math.acos":
      case "math.atan":
      case "math.atan2":
      case "math.exp":
      case "math.log":
      case "math.log2":
      case "math.log10":
      case "math.pow":
      case "math.hypot":
        this.floats(0);
        return this.sameTypes();
      case "math.imul":
        this.takes(0, "a 32-bit integer", (ty) => ty.kind === "int" && ty.bits === 32);
        return this.sameTypes();

      case "str.codePointCount":
      case "str.length":
        this.texts(0);
        return this.yields(i32);
      case "str.at":
        this.texts(0);
        this.integers(1);
        return this.yieldsMaybe(str);
      case "str.charAt":
      case "str.slice":
      case "str.substring":
      case "str.repeat":
        this.texts(0);
        this.integers(1, 2);
        return this.yields(str);
      case "str.charCodeAt":
        this.texts(0);
        this.integers(1);
        return this.yields(i32);
      case "str.codePointAt":
        this.texts(0);
        this.integers(1);
        return this.yieldsMaybe(i32);
      case "str.indexOf":
      case "str.lastIndexOf":
        this.texts(0, 1);
        this.integers(2);
        return this.yields(i32);
      case "str.includes":
      case "str.startsWith":
      case "str.endsWith":
        this.texts(0, 1);
        this.integers(2);
        return this.yields(bool);
      case "str.toUpperCase":
      case "str.toLowerCase":
      case "str.trim":
      case "str.trimStart":
      case "str.trimEnd":
      case "str.replace":
      case "str.replaceAll":
        this.texts(0, 1, 2);
        return this.yields(str);
      case "str.padStart":
      case "str.padEnd":
        this.texts(0, 2);
        this.integers(1);
        return this.yields(str);
      case "str.split":
        this.texts(0, 1);
        return this.yieldsArray(str);
      case "str.chars":
        this.texts(0);
        return this.yieldsArray(str);
      case "str.codePoints":
        this.texts(0);
        return this.yieldsArray(i32);
      case "str.fromCodePoint":
      case "str.fromCharCode":
        this.integers(0);
        return this.yields(str);

      case "val.copy":
        return this.sameTypes();
      case "val.equals":
        this.argument(1, this.args[0] ?? null);
        return this.yields(bool);
      case "val.capacity":
        this.takes(0, "a value with a capacity", (ty) => ty.kind === "cap");
        return this.yields(i32);
      case "val.embedBytes": {
        const [path] = this.expr.args;
        this.law(path?.kind === "literal" && path.value.kind === "str", "the path is a string literal");
        return this.law(this.cx.q.element(this.expr.ty) === types.u8, "the result is an array of u8", this.expr.ty);
      }

      case "host.log":
        this.args.forEach((arg, i) => this.law(this.cx.q.isDisplayable(arg), `argument ${i} has a text form`, arg));
        return this.yields(unit);
      case "host.random":
        return this.yieldsFloat();
      case "host.now":
        return this.yieldsKind("a number", isNumeric);

      case "arr.filled":
      case "arr.filledShared": {
        const [, value] = this.args;
        this.integers(0);
        return value === undefined ? undefined : this.yieldsArray(value);
      }
      case "arr.generate": {
        this.integers(0);
        const ret = this.callback(1, [unit, i32], "any");
        return ret === null ? undefined : this.yieldsArray(ret);
      }
      default: {
        // The other operations work on the array at position 0.
        const elem = this.elementOf(0);
        return elem === null ? undefined : this.array(op, elem);
      }
    }
  }

  private array(op: Exclude<HirIntrinsicExpr["op"], `${"num" | "math" | "str" | "val" | "host"}.${string}` | "arr.filled" | "arr.filledShared" | "arr.generate">, elem: TyId): void {
    const { cx, args } = this;
    const { i32, bool, unit } = cx.types;
    const callback = (result: CallbackResult): TyId | null => this.callback(1, [elem, i32, args[0] ?? elem], result);
    switch (op) {
      case "arr.length":
        return this.yields(i32);
      case "arr.at":
        this.integers(1);
        return this.yieldsMaybe(elem);
      case "arr.includes":
        this.searched(elem);
        return this.yields(bool);
      case "arr.indexOf":
      case "arr.lastIndexOf":
        this.searched(elem);
        return this.yields(i32);
      case "arr.slice":
      case "arr.removeRange":
        this.integers(1, 2);
        return this.yieldsArray(elem);
      case "arr.concat":
        this.elements(1, elem);
        return this.yieldsArray(elem);
      case "arr.join":
        this.textual(elem);
        this.texts(1);
        return this.yields(cx.types.str);
      case "arr.toReversed":
        return this.yieldsArray(elem);
      case "arr.toSorted":
        this.comparison(elem);
        return this.yieldsArray(elem);
      case "arr.with":
        this.integers(1);
        this.argument(2, elem);
        return this.yieldsArray(elem);
      case "arr.flat": {
        const inner = cx.q.element(elem);
        if (inner === null) return this.law(false, "the elements are arrays", args[0]);
        return this.yieldsArray(inner);
      }
      case "arr.map": {
        const ret = callback("any");
        return ret === null ? undefined : this.yieldsArray(ret);
      }
      case "arr.flatMap": {
        const ret = callback("any");
        if (ret === null) return;
        const inner = cx.q.element(ret);
        if (inner === null) return this.law(false, "the callback returns an array", ret);
        return this.yieldsArray(inner);
      }
      case "arr.filter":
        callback("bool");
        return this.yieldsArray(elem);
      case "arr.find":
      case "arr.findLast":
        callback("bool");
        return this.yieldsMaybe(elem);
      case "arr.findIndex":
      case "arr.findLastIndex":
        callback("bool");
        return this.yields(i32);
      case "arr.some":
      case "arr.every":
        callback("bool");
        return this.yields(bool);
      case "arr.forEach":
        callback("unit");
        return this.yields(unit);
      case "arr.reduce":
      case "arr.reduceRight": {
        const { ty } = this.expr;
        const ret = this.callback(1, [ty, elem, i32, args[0] ?? elem], "any");
        if (ret !== null) this.law(ret === ty, `the callback returns the type ${cx.tyText(ty)} of the result`, ret);
        return this.argument(2, ty);
      }
      case "arr.push":
      case "arr.unshift":
        this.argument(1, elem);
        return this.law(this.expr.ty === i32 || this.expr.ty === unit, "the result is the new length, an i32, or unit", this.expr.ty);
      case "arr.pop":
      case "arr.shift":
        return this.yieldsRemoved(elem);
      case "arr.removeAt":
        this.integers(1);
        return this.yieldsRemoved(elem);
      case "arr.insert":
        this.integers(1);
        this.argument(2, elem);
        return this.yields(unit);
      case "arr.splice":
        this.integers(1, 2);
        this.elements(3, elem);
        return this.yieldsArray(elem);
      // JavaScript's `reverse`, `sort` and `fill` return the receiver. `IntrinsicInfo` gives
      // them no alias, so a use of that value is a second reference to the place.
      case "arr.clear":
      case "arr.reverse":
        return this.yields(unit);
      case "arr.truncate":
        this.integers(1);
        return this.yields(unit);
      case "arr.sort":
        this.comparison(elem);
        return this.yields(unit);
      case "arr.fillRange":
      case "arr.fillRangeShared":
        this.integers(1, 2);
        this.argument(3, elem);
        return this.yields(unit);
      case "arr.copyRange":
        this.integers(1, 3, 4);
        this.elements(2, elem);
        this.skipped(5, elem);
        return this.yields(unit);
      case "arr.fillRect":
        this.integers(1, 2, 3, 4);
        this.argument(5, elem);
        return this.yields(unit);
      case "arr.copyRect":
        this.integers(1, 2, 4, 5, 6, 7);
        this.elements(3, elem);
        this.skipped(8, elem);
        return this.yields(unit);
      default:
        return unreachable(op, "array intrinsic");
    }
  }

  private law(ok: boolean, law: string, found?: TyId): void {
    this.cx.expr(this.expr, "intrinsic-type", ok, `${this.expr.op}: ${law}`, found);
  }

  // Arguments. A position without an argument is an optional one that was left out.

  /** A type parameter stands for a value of its constraint. */
  private takes(at: number, what: string, holds: (ty: Ty) => boolean): void {
    const arg = this.args[at];
    if (arg !== undefined) this.law(holds(this.cx.q.get(this.cx.constraintOf(arg))), `argument ${at} is ${what}`, arg);
  }

  private floats(...at: readonly number[]): void {
    for (const i of at) this.takes(i, "a float", (ty) => ty.kind === "float");
  }

  private integers(...at: readonly number[]): void {
    for (const i of at) this.takes(i, "an integer", isInteger);
  }

  private texts(...at: readonly number[]): void {
    for (const i of at) this.takes(i, "a string", (ty) => ty.kind === "str" || (ty.kind === "cap" && this.cx.q.is(ty.inner, "str")));
  }

  private argument(at: number, expected: TyId | null): void {
    const arg = this.args[at];
    if (arg !== undefined && expected !== null) this.law(arg === expected, `argument ${at} has the type ${this.cx.tyText(expected)}`, arg);
  }

  /** Argument 1 is compared with the elements as `===` does, which for an aggregate asks for its identity. */
  private searched(elem: TyId): void {
    const { q, types } = this.cx;
    const plain = q.presentPart(elem);
    const isText = q.as(plain, "cap")?.inner === types.str;
    this.law(isText || this.isVacant(elem) || q.isComparable(elem), "the elements are compared by value", elem);
    this.argument(1, elem);
  }

  /** The elements are joined, or ordered, by their text. */
  private textual(elem: TyId): void {
    this.law(this.isVacant(elem) || this.cx.q.isDisplayable(elem), "the elements have a text form", elem);
  }

  /** The type has one value or none. */
  private isVacant(elem: TyId): boolean {
    const { unit, null: nothing, never } = this.cx.types;
    return elem === unit || elem === nothing || elem === never;
  }

  private elementOf(at: number): TyId | null {
    const arg = this.args[at];
    if (arg === undefined) return null;
    const elem = this.cx.q.element(this.cx.constraintOf(arg));
    this.law(elem !== null, `argument ${at} is an array`, arg);
    return elem;
  }

  private elements(at: number, elem: TyId): void {
    const other = this.elementOf(at);
    if (other !== null) this.law(other === elem, `argument ${at} has elements of the type ${this.cx.tyText(elem)}`, other);
  }

  /** The value a copy leaves out. */
  private skipped(at: number, elem: TyId): void {
    const arg = this.args[at];
    if (arg !== undefined) this.law(this.cx.q.isMaybe(arg, elem), `argument ${at} is an element or an option of one`, arg);
  }

  /**
   * A callback takes the first of the values the operation passes, as many as it names, and
   * is not async. Gives its result type, or null when the argument is no such function.
   */
  private callback(at: number, passed: readonly TyId[], result: CallbackResult): TyId | null {
    const arg = this.args[at];
    const fn = arg === undefined ? null : this.cx.q.as(arg, "fn");
    // That the argument is a function is a rule of its own.
    if (arg === undefined || fn === null) return null;
    const fits = !fn.async && fn.params.length <= passed.length && fn.params.every((param, i) => param === passed[i]);
    this.law(fits, `the callback takes (${passed.map((ty) => this.cx.tyText(ty)).join(", ")}), or the first of these, and is not async`, arg);
    const expected = result === "any" ? null : this.cx.types[result];
    if (expected !== null) this.law(fn.ret === expected, `the callback returns ${this.cx.tyText(expected)}`, fn.ret);
    return fn.ret;
  }

  /** `(a, b) => number`: negative, zero or positive. Without it the order is that of the text. */
  private comparison(elem: TyId): void {
    if (this.args.length === 1) return this.textual(elem);
    const ret = this.callback(1, [elem, elem], "any");
    if (ret !== null) this.law(this.cx.q.isNumeric(ret), "the comparison returns a number", ret);
  }

  // Results

  /** Every argument and the result have one type. */
  private sameTypes(): void {
    const [first] = this.args;
    if (first === undefined) return;
    this.args.forEach((_, i) => this.argument(i, first));
    this.yields(first);
  }

  private yields(expected: TyId): void {
    this.law(this.expr.ty === expected, `the result is ${this.cx.tyText(expected)}`, this.expr.ty);
  }

  private yieldsKind(what: string, holds: (ty: Ty) => boolean): void {
    this.law(holds(this.cx.q.get(this.expr.ty)), `the result is ${what}`, this.expr.ty);
  }

  private yieldsFloat(): void {
    this.yieldsKind("a float", (ty) => ty.kind === "float");
  }

  private yieldsMaybe(inner: TyId): void {
    this.law(this.cx.q.isOptionOf(this.expr.ty, inner), `the result is an option of ${this.cx.tyText(inner)}`, this.expr.ty);
  }

  private yieldsArray(elem: TyId): void {
    this.law(this.cx.q.as(this.expr.ty, "array")?.elem === elem, `the result is an array of ${this.cx.tyText(elem)}`, this.expr.ty);
  }

  /** An option of the element: it is absent where the array has no such element. */
  private yieldsRemoved(elem: TyId): void {
    this.yields(this.cx.types.option(elem));
  }
}
