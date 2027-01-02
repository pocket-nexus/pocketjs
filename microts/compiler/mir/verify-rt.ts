// The operand and result types of runtime operations. An operation without a rule is not
// checked. A rule leaves out what it does not mention: the width of a position, and which
// values `host.log` can print.

import type { TyId } from "../support/ids.ts";
import type { TypeFacts } from "../types/facts.ts";
import type { TypeInterner } from "../types/interner.ts";
import { isInteger, isNonData, isNumeric, isPlaceOnly, type Ty } from "../types/ty.ts";
import type { MirProgram, RtStatic } from "./nodes.ts";
import type { RtOp } from "./rtops.ts";

export interface RtTyping {
  readonly program: MirProgram;
  readonly types: TypeInterner;
  /** Null when a type of the program is malformed: a rule does not ask for a fact then. */
  readonly facts: TypeFacts | null;
  /** The operand types; their number is that of the operation. */
  readonly args: readonly TyId[];
  readonly tyArgs: readonly TyId[];
  readonly statics: readonly RtStatic[];
  /** The declared result type. */
  readonly ty: TyId;
  readonly show: (ty: TyId) => string;
}

/** What is wrong with a use of an operation, or null. */
export type RtRule = (use: RtTyping) => string | null;

const returnsUnit: RtRule = (use) => returns(use, use.types.unit);
const returnsBool: RtRule = (use) => returns(use, use.types.bool);
const returnsStr: RtRule = (use) => returns(use, use.types.str);
const returnsInt: RtRule = ({ types, ty, show }) => (isInteger(types.get(ty)) ? null : `the result is an integer, not ${show(ty)}`);
const returnsFloat: RtRule = ({ types, ty, show }) => (types.get(ty).kind === "float" ? null : `the result is a float, not ${show(ty)}`);

/** An option of an integer: an index can be outside the text. */
const returnsIntOption: RtRule = (use) => {
  const ty = use.types.get(use.ty);
  return ty.kind === "option" && isInteger(use.types.get(ty.inner)) ? null : `the result is an optional integer, not ${use.show(use.ty)}`;
};

/** Every operand and the result have one type of a class. */
const sameNumber = same("numeric", isNumeric);
const sameInteger = same("integer", isInteger);
const sameFloat = same("float", (ty) => ty.kind === "float");

const fromFloat = takes("float", (ty) => ty.kind === "float");
const fromNumber = takes("numeric", isNumeric);

const ofElem = (result: (types: TypeInterner, elem: TyId) => TyId): RtRule => (use) => onElem(use, (elem) => returns(use, result(use.types, elem)));
const elemOption = ofElem((types, elem) => types.option(elem));
const elemArray = ofElem((types, elem) => types.array(elem));

/** The result is a capacity type whose inner type holds the values operand 0 has. */
function capOf(holds: (types: TypeInterner, inner: TyId, elem: TyId | undefined) => boolean): RtRule {
  return ({ types, args, ty, show }) => {
    const cap = types.get(ty);
    const elem = args[0] === undefined ? undefined : types.elementType(args[0]);
    return cap.kind === "cap" && holds(types, cap.inner, elem) ? null : `the result has a capacity and the content of operand 0, not the type ${show(ty)}`;
  };
}

const onSeq = (rule: RtRule): RtRule => (use) => onElem(use, () => rule(use));

/** An operation that compares or stores operand `at` with the elements of operand 0. */
const withElem = (at: number, rule: RtRule): RtRule => (use) =>
  onElem(use, (elem) => (use.args[at] === elem ? rule(use) : `operand ${at} has the type ${use.show(elem)} of the elements`));
const stores = (at: number): RtRule => withElem(at, returnsUnit);

/** An operation that reads the elements of operand `at` as elements of operand 0. */
const withSeq = (at: number, rule: RtRule): RtRule => (use) =>
  onElem(use, (elem) => {
    const other = use.args[at];
    const fits = other !== undefined && use.types.elementType(other) === elem;
    return fits ? rule(use) : `operand ${at} is a sequence of ${use.show(elem)}${other === undefined ? "" : `, not ${use.show(other)}`}`;
  });

/** Operand `at` is the value of the elements a copy leaves out, or absent. */
const skips = (at: number, rule: RtRule): RtRule => (use) =>
  onElem(use, (elem) => {
    const given = use.args[at];
    const skipped = use.types.option(elem);
    return given === undefined || given === skipped ? rule(use) : `operand ${at} has the type ${use.show(skipped)}, not ${use.show(given)}`;
  });

/** An operation that changes the length of operand 0. */
const resizes = (rule: RtRule): RtRule => (use) => {
  const first = use.args[0];
  return first !== undefined && use.types.get(first).kind === "fixed" ? `operand 0 has a fixed length: ${use.show(first)}` : rule(use);
};

/** The operands at the positions `at` are strings, with a capacity or without. */
const onText = (rule: RtRule, ...at: readonly number[]): RtRule => (use) => {
  for (const i of at) {
    const arg = use.args[i];
    if (arg !== undefined && !isText(use.types, arg)) return `operand ${i} is a string, not ${use.show(arg)}`;
  }
  return rule(use);
};

/** The operands at the positions `at` are positions, counts or codes: integers. */
const ints = (rule: RtRule, ...at: readonly number[]): RtRule => (use) => {
  for (const i of at) {
    const arg = use.args[i];
    if (arg !== undefined && !isInteger(use.types.get(arg))) return `operand ${i} is an integer, not ${use.show(arg)}`;
  }
  return rule(use);
};

/** Every operand from `from` on can be formatted. */
const displays = (from: number, rule: RtRule): RtRule => (use) => {
  const unfit = use.args.slice(from).find((arg) => !isPlaceOnly(use.types.get(arg)) && use.facts?.display(arg) === false);
  return unfit === undefined ? rule(use) : `a value of the type ${use.show(unfit)} has no text`;
};

/** The elements of operand 0 have an equality. */
const comparesElems = (rule: RtRule): RtRule => (use) =>
  onElem(use, (elem) => (holdsFact(use, elem, (facts) => facts.eq(elem)) ? rule(use) : `the elements of the type ${use.show(elem)} have no equality`));

/** A fact of a type that has facts at all; true when the facts are not known. */
function holdsFact({ facts, types }: RtTyping, id: TyId, holds: (facts: TypeFacts) => boolean): boolean {
  const ty = types.get(id);
  return facts === null || (!isNonData(ty) && !isPlaceOnly(ty) && holds(facts));
}

const returnsNumber: RtRule = ({ types, ty, show }) => (isNumeric(types.get(ty)) ? null : `the result is a number, not ${show(ty)}`);

/** An operation on the cell its first static names, in the instance operand 0 refers to. */
const onCell: RtRule = (use) => {
  const cell = use.statics[0];
  if (cell?.kind !== "cell") return "the first static argument is a cell";
  const { name, unit } = use.program.cells.get(cell.cell);
  const owner = use.types.unitref(unit);
  return use.args[0] === owner ? returnsUnit(use) : `operand 0 is the instance that holds the cell "${name}", of the type ${use.show(owner)}`;
};

/** An instance of an unknown unit as one of the unit the first static names. */
const castsInstance: RtRule = (use) => {
  const unit = use.statics[0];
  if (unit?.kind !== "unit") return "the first static argument is a unit";
  return use.args[0] === use.types.instance() ? returns(use, use.types.unitref(unit.unit)) : "operand 0 has a type that is not instance";
};

/** The kinds of the static arguments, for the operations that have any. */
export const RT_STATICS: Readonly<Partial<Record<RtOp, readonly RtStatic["kind"][]>>> = {
  "cell.notify": ["cell"],
  "cell.track": ["cell"],
  "unit.cast": ["unit"],
};

/** What is wrong with the static arguments; null for an operation this file does not describe. */
export function staticsProblem(op: RtOp, statics: readonly RtStatic[]): string | null {
  const kinds = RT_STATICS[op] ?? (RT_RESULT_RULES[op] === undefined ? null : []);
  if (kinds === null || (kinds.length === statics.length && kinds.every((kind, i) => statics[i]?.kind === kind))) return null;
  return `has the static arguments (${kinds.join(", ")}), not (${statics.map(({ kind }) => kind).join(", ")})`;
}

export const RT_RESULT_RULES: Readonly<Partial<Record<RtOp, RtRule>>> = {
  "num.truncToInt": fromFloat(returnsInt),
  "num.floorToInt": fromFloat(returnsInt),
  "num.ceilToInt": fromFloat(returnsInt),
  "num.roundToInt": fromFloat(returnsInt),
  "num.idiv": sameInteger,
  "num.imod": sameInteger,
  "num.min": sameNumber,
  "num.max": sameNumber,
  "num.abs": sameNumber,
  "num.clamp": sameNumber,
  "num.sign": sameNumber,
  "num.isNaN": fromNumber(returnsBool),
  "num.isFinite": fromNumber(returnsBool),
  "num.isInteger": fromNumber(returnsBool),
  "num.parseInt": ints(onText(returnsFloat, 0), 1),
  "num.parseFloat": onText(returnsFloat, 0),
  "num.fromString": onText(returnsFloat, 0),
  "math.floor": sameFloat,
  "math.ceil": sameFloat,
  "math.round": sameFloat,
  "math.trunc": sameFloat,
  "math.sqrt": sameFloat,
  "math.cbrt": sameFloat,
  "math.sin": sameFloat,
  "math.cos": sameFloat,
  "math.tan": sameFloat,
  "math.asin": sameFloat,
  "math.acos": sameFloat,
  "math.atan": sameFloat,
  "math.atan2": sameFloat,
  "math.exp": sameFloat,
  "math.log": sameFloat,
  "math.log2": sameFloat,
  "math.log10": sameFloat,
  "math.pow": sameFloat,
  "math.hypot": sameFloat,

  "text.format": displays(0, returnsStr),
  "text.append": displays(1, onText(returnsUnit, 0)),
  "text.toFixed": ints(fromFloat(returnsStr), 1),
  "text.fromIntRadix": ints(takes("integer", isInteger)(returnsStr), 1),
  "text.eq": onText(returnsBool, 0, 1),
  "text.compare": onText(returnsInt, 0, 1),
  "text.codePointCount": onText(returnsInt, 0),
  "text.length": onText(returnsInt, 0),
  "text.at": ints(onText((use) => returns(use, use.types.option(use.types.str)), 0), 1),
  "text.charAt": ints(onText(returnsStr, 0), 1),
  "text.charCodeAt": ints(onText(returnsInt, 0), 1),
  "text.codePointAt": ints(onText(returnsIntOption, 0), 1),
  "text.slice": ints(onText(returnsStr, 0), 1, 2),
  "text.substring": ints(onText(returnsStr, 0), 1, 2),
  "text.indexOf": ints(onText(returnsInt, 0, 1), 2),
  "text.lastIndexOf": ints(onText(returnsInt, 0, 1), 2),
  "text.includes": ints(onText(returnsBool, 0, 1), 2),
  "text.startsWith": ints(onText(returnsBool, 0, 1), 2),
  "text.endsWith": ints(onText(returnsBool, 0, 1), 2),
  "text.toUpperCase": onText(returnsStr, 0),
  "text.toLowerCase": onText(returnsStr, 0),
  "text.trim": onText(returnsStr, 0),
  "text.trimStart": onText(returnsStr, 0),
  "text.trimEnd": onText(returnsStr, 0),
  "text.padStart": ints(onText(returnsStr, 0, 2), 1),
  "text.padEnd": ints(onText(returnsStr, 0, 2), 1),
  "text.repeat": ints(onText(returnsStr, 0), 1),
  "text.split": onText((use) => returns(use, use.types.array(use.types.str)), 0, 1),
  "text.replace": onText(returnsStr, 0, 1, 2),
  "text.replaceAll": onText(returnsStr, 0, 1, 2),
  "text.codePoints": onText(({ types, ty, show }) => {
    const elem = types.elementType(ty);
    return elem !== undefined && isInteger(types.get(elem)) ? null : `the result is an array of integers, not ${show(ty)}`;
  }, 0),
  "text.chars": onText((use) => returns(use, use.types.array(use.types.str)), 0),
  "text.fromCodePoint": ints(returnsStr, 0),
  "text.fromCharCode": ints(returnsStr, 0),
  "text.toCap": onText(capOf((types, inner) => types.get(inner).kind === "str"), 0),
  "text.enumName": takes("enum", (ty) => ty.kind === "enum")(returnsStr),

  "seq.length": onSeq(returnsInt),
  "seq.withCapacity": ints(({ types, ty, show }) => (types.get(ty).kind === "array" ? null : `the result is an array, not ${show(ty)}`), 0),
  "seq.filled": ints((use) => (use.args[1] === undefined ? null : returns(use, use.types.array(use.args[1]))), 0),
  "seq.includes": comparesElems(withElem(1, returnsBool)),
  "seq.indexOf": comparesElems(withElem(1, returnsInt)),
  "seq.lastIndexOf": comparesElems(withElem(1, returnsInt)),
  "seq.slice": ints(elemArray, 1, 2),
  "seq.concat": withSeq(1, elemArray),
  "seq.join": onText(onSeq(returnsStr), 1),
  "seq.flat": (use) =>
    onElem(use, (inner) => {
      const elem = use.types.elementType(inner);
      return elem === undefined ? `the elements of operand 0 are arrays, not ${use.show(inner)}` : returns(use, use.types.array(elem));
    }),
  "seq.push": resizes(stores(1)),
  "seq.pop": resizes(elemOption),
  "seq.shift": resizes(elemOption),
  "seq.unshift": resizes(stores(1)),
  "seq.insert": ints(resizes(stores(2)), 1),
  "seq.removeAt": ints(resizes(elemOption), 1),
  "seq.removeRange": ints(resizes(elemArray), 1, 2),
  "seq.splice": ints(resizes(withSeq(3, elemArray)), 1, 2),
  "seq.clear": resizes(onSeq(returnsUnit)),
  "seq.truncate": ints(resizes(onSeq(returnsUnit)), 1),
  "seq.reverse": onSeq(returnsUnit),
  "seq.swap": ints(onSeq(returnsUnit), 1, 2),
  "seq.fillRange": ints(stores(3), 1, 2),
  "seq.copyRange": comparesElems(ints(skips(5, withSeq(2, returnsUnit)), 1, 3, 4)),
  "seq.fillRect": ints(stores(5), 1, 2, 3, 4),
  "seq.copyRect": comparesElems(ints(skips(8, withSeq(3, returnsUnit)), 1, 2, 4, 5, 6, 7)),
  "seq.copyRangeWithin": comparesElems(ints(skips(4, returnsUnit), 1, 2, 3)),
  "seq.copyRectWithin": comparesElems(ints(skips(7, returnsUnit), 1, 2, 3, 4, 5, 6)),
  "seq.toCap": onSeq(capOf((types, inner, elem) => types.elementType(inner) === elem)),
  "seq.fromCap": takes("a capacity buffer", (ty) => ty.kind === "cap")(elemArray),
  "seq.capacity": (use) => {
    const first = use.args[0];
    return first === undefined || use.types.get(first).kind === "cap" ? returnsInt(use) : `operand 0 has no capacity: ${use.show(first)}`;
  },

  "val.equals": (use) => {
    const [ty, other] = use.args;
    if (ty === undefined || ty !== other) return "the operands have one type";
    return holdsFact(use, ty, (facts) => facts.eq(ty)) ? returnsBool(use) : `values of the type ${use.show(ty)} have no equality`;
  },

  "val.default": (use) => (holdsFact(use, use.ty, (facts) => facts.defaultable(use.ty)) ? null : `the type ${use.show(use.ty)} has no default value`),

  "cell.notify": onCell,
  "cell.track": onCell,
  "unit.erase": takes("unitref", (ty) => ty.kind === "unitref")((use) => returns(use, use.types.instance())),
  "unit.cast": castsInstance,

  "host.log": returnsUnit,
  "host.random": returnsFloat,
  "host.now": returnsNumber,
};

function isText(types: TypeInterner, id: TyId): boolean {
  const ty = types.get(id);
  return ty.kind === "str" || (ty.kind === "cap" && isText(types, ty.inner));
}

function returns({ ty, show }: RtTyping, expected: TyId): string | null {
  return ty === expected ? null : `the result has the type ${show(expected)}, not ${show(ty)}`;
}

function takes(what: string, holds: (ty: Ty) => boolean): (rule: RtRule) => RtRule {
  return (rule) => (use) => {
    const first = use.args[0];
    return first !== undefined && holds(use.types.get(first)) ? rule(use) : `operand 0 has a type that is not ${what}`;
  };
}

function same(what: string, holds: (ty: Ty) => boolean): RtRule {
  return ({ types, args, ty, show }) =>
    holds(types.get(ty)) && args.every((arg) => arg === ty) ? null : `the operands and the result ${show(ty)} are not of one ${what} type`;
}

function onElem({ types, args }: RtTyping, then: (elem: TyId) => string | null): string | null {
  const elem = args[0] === undefined ? undefined : types.elementType(args[0]);
  return elem === undefined ? "operand 0 is not an array" : then(elem);
}
