// Calls of the functions of `Math`, of the standard library, and of the methods of texts,
// numbers and arrays. Each gives a value that the types of both languages have: an integer
// stays in the range of `i32`, and no call is outside of what its operation takes.

import type { Context } from "./context.ts";
import { fresh } from "./exprs.ts";
import { type Place, place, predicate } from "./places.ts";
import { bool, float, int, OPERATORS, str } from "./scalars.ts";
import { type Expr, expr, type Stmt, stmt } from "./tree.ts";
import { arrayOf, F64, I32, STR, text, type Ty } from "./types.ts";

/** A text to search for, short enough to be found. */
const needle = (cx: Context): Expr => expr("string", cx.choices.pick(['"a"', '"b"', '"B"', '","', '""', '"ab"']));

/** A position in a text: inside it, at its end, or outside. */
const position = (cx: Context, nesting: number): Expr => (cx.choices.chance(70) ? expr("i32", String(cx.choices.between(-2, 4))) : int(cx, nesting + 1));

/** A number that is known when the conversion is folded: an operator on it then has an operand the source does not show as a constant. */
const constant = (cx: Context): Expr => expr("i32", `${cx.std("i32")}(${cx.choices.pick(["7.5", "2.5", "-3.5", "9.9", "0.5", "-0.5"])})`);

/** A change of an array by a function of the standard library. */
export function changeByLibrary(cx: Context, { expr: array, path, ty }: Place, added: () => Expr): Stmt {
  const { choices } = cx;
  // A place with a path is the same array in the test and in the call.
  switch (choices.below(path === null ? 9 : 10)) {
    case 0:
      return stmt(`${cx.std("push")}(`, array, ", ", added(), ");");
    case 1:
      return stmt(`${cx.std("insert")}(`, array, `, ${choices.below(3)}, `, added(), ");");
    case 2:
      return stmt(`${cx.std("fillRange")}(`, array, ", 0, 1, ", added(), ");");
    case 3:
      return stmt(`${cx.std("truncate")}(`, array, `, ${choices.below(3)});`);
    case 4:
      return stmt(`${cx.std("clear")}(`, array, ");");
    case 5:
      return stmt(`${cx.std("fillRect")}(`, array, `, ${choices.below(2)}, 2, 1, ${choices.between(1, 2)}, `, added(), ");");
    case 6:
    case 7:
    case 8: {
      const source = choices.chance(70) ? place(cx, ty) : null;
      if (source !== null && source.path !== path) {
        return choices.chance(40)
          ? stmt(`${cx.std("copyRange")}(`, array, `, ${choices.below(3)}, `, source.expr, `, ${choices.below(2)}, ${choices.between(1, 3)});`)
          : stmt(`${cx.std("copyRect")}(`, array, `, ${choices.below(2)}, 2, `, source.expr, `, ${choices.below(2)}, 2, 1, ${choices.between(1, 2)});`);
      }
      // The ranges of one array can overlap.
      return choices.chance(50)
        ? stmt(`${cx.std("copyRange")}(`, array, `, ${choices.below(3)}, `, array, `, ${choices.below(2)}, ${choices.between(1, 3)});`)
        : stmt(`${cx.std("copyRect")}(`, array, `, ${choices.below(2)}, 2, `, array, `, ${choices.below(2)}, 2, 1, ${choices.between(1, 2)});`);
    }
    default:
      // Without an element at the position the function has no result.
      return stmt("if (", array, `.length > 1) ${cx.std("removeAt")}(`, array, `, ${choices.below(2)});`);
  }
}

/** An array of scalars with new elements. */
export function arrayFromLibrary(cx: Context, elem: Ty, nesting: number): Expr | null {
  const { choices } = cx;
  const text = (): Expr => str(cx, nesting + 1);
  const known = choices.chance(25) ? place(cx, arrayOf(elem)) : null;
  if (known !== null) return expr(known.expr.ty, "[", known.expr, ", [", valueOf(cx, elem, nesting), "], ", known.expr, "].flat()");
  if (choices.chance(30)) return expr(`${elem.kind === "str" ? "string" : elem.kind}[]`, `${cx.std("fill")}(${choices.below(4)}, `, valueOf(cx, elem, nesting), ")");
  if (elem.kind === "i32") return expr("i32[]", `${cx.std("codePoints")}(`, text(), ")");
  if (elem.kind !== "str") return null;
  return choices.chance(50) ? expr("string[]", "[...", text(), "]") : expr("string[]", "(", text(), ").split(", needle(cx), ")");
}

/** A place of an array whose elements are compared by their value. */
function scalars(cx: Context, elem?: Ty): { readonly array: Expr; readonly elem: Ty } | null {
  const wanted = elem ?? cx.choices.pick([I32, STR, F64]);
  const found = place(cx, arrayOf(wanted));
  return found === null ? null : { array: found.expr, elem: wanted };
}

function valueOf(cx: Context, ty: Ty, nesting: number): Expr {
  if (ty.kind === "str") return str(cx, nesting + 1);
  return ty.kind === "f64" ? float(cx, nesting + 1) : int(cx, nesting + 1);
}

/** A rounded number. It is an integer where the position has the type `i32`. */
export function rounded(cx: Context, nesting: number): Expr {
  const { choices } = cx;
  const name = choices.pick(["floor", "trunc", "ceil", "round"]);
  if (choices.chance(50)) return expr("i32", `Math.${name}((`, int(cx, nesting + 1), `) / ${choices.between(2, 5)})`);
  return expr("i32", `Math.${name}(`, float(cx, nesting + 1), ")");
}

export function intFromLibrary(cx: Context, nesting: number): Expr | null {
  const { choices } = cx;
  const a = (): Expr => int(cx, nesting + 1);
  const text = (): Expr => str(cx, nesting + 1);
  switch (choices.below(25)) {
    case 22:
      return expr("i32", "((", constant(cx), `) ${choices.pick(["+", "-", "*", "&", "|", "^", "<<", ">>"])} ${choices.between(1, 9)}) % 97`);
    case 23:
      return choices.chance(50) ? expr("i32", `(${choices.between(1, 9)} - `, constant(cx), ") % 97") : expr("i32", choices.pick(["-", "~"]), constant(cx));
    case 24:
      return expr("i32", `${cx.std("len")}(`, text(), ")");
    case 0:
      return expr("i32", "Math.max(", a(), ", ", a(), ")");
    case 1:
      return expr("i32", "Math.min(", a(), ", ", a(), ", ", String(choices.between(1, 9)), ")");
    case 2:
      return expr("i32", "Math.abs(", a(), ")");
    case 3:
      // Among operands a rounded number is a float, so it is converted.
      return expr("i32", `${cx.std("i32")}(`, rounded(cx, nesting), ")");
    case 4:
      return expr("i32", "Math.imul(", a(), `, ${choices.between(2, 9)}) % 97`);
    case 5:
      return expr("i32", "((", a(), choices.pick([") & (", ") | (", ") ^ ("]), a(), ")) % 97");
    case 6:
      return expr("i32", "((", a(), `) ${choices.pick(["<<", ">>"])} ${choices.between(1, 3)}) % 97`);
    case 7:
      return expr("i32", choices.pick(["-", "~"]), "(", a(), ")");
    case 8:
      return expr("i32", "(", a(), ") * ", String(choices.between(2, 9)), " % 97");
    case 9:
    case 10: {
      const name = cx.std(choices.pick(["floor", "trunc", "ceil", "round"]));
      return expr("i32", `${name}(`, float(cx, nesting + 1), ")");
    }
    case 11: {
      const name = cx.std(choices.pick(["idiv", "imod"]));
      return expr("i32", `${name}(`, a(), `, ${choices.between(2, 7)})`);
    }
    case 12:
      return expr("i32", `${cx.std("clamp")}(`, a(), ", 1, 8)");
    case 13:
      if (choices.chance(50)) return expr("i32", "Math.sign(", a(), ")");
      // The last digits of these functions are those of the library that computes them.
      return expr("i32", `${cx.std("i32")}(Math.round(`, transcendental(cx, nesting), " * 1000)) % 97");
    case 14:
      return expr("i32", "(", text(), ").length");
    case 15:
      return expr("i32", "(", text(), `).${choices.pick(["indexOf", "lastIndexOf"])}(`, needle(cx), ")");
    case 16:
      // The text has a code unit at the position.
      return expr("i32", "(", text(), ' + "a").charCodeAt(0) % 97');
    case 17:
      return expr("i32", "((", text(), ").codePointAt(", position(cx, nesting), ") ?? 5) % 97");
    default: {
      const found = scalars(cx);
      if (found === null) return null;
      const { array, elem } = found;
      if (elem.kind === "i32" && choices.chance(30)) return expr("i32", array, ".reduce((a, b) => (a * 2 + b) % 97, ", String(choices.below(5)), ")");
      if (choices.chance(30)) return expr("i32", array, `.${choices.pick(["findIndex", "findLastIndex"])}(`, predicate(cx, elem), ")");
      return expr("i32", array, `.${choices.pick(["indexOf", "lastIndexOf"])}(`, valueOf(cx, elem, nesting), ")");
    }
  }
}

/**
 * A buffer with a capacity: a text or an array becomes one, is changed, and becomes a text or an
 * array without one. Nothing else names the buffer, so its content stays below the capacity.
 */
export function bounded(cx: Context): Stmt[] {
  const { choices } = cx;
  cx.std("type Cap");
  const buffer = cx.name("b");
  if (choices.chance(50)) {
    const initial = stmt(`${choices.pick(["const", "let"])} ${buffer}: Cap<string, 16> = (`, str(cx, 1), ").slice(0, 4);");
    const name = cx.name("s");
    cx.declare(name, STR);
    return [initial, stmt(`const ${name}: string = ${choices.pick([buffer, `\`\${${buffer}}!\``, `${buffer} + "+"`])};`)];
  }
  const elem = choices.pick([I32, STR]);
  const array = arrayOf(elem);
  const element = (): Expr => valueOf(cx, elem, 1);
  const out = [stmt(`const ${buffer}: Cap<${text(array)}, 8> = [`, element(), ", ", element(), "];")];
  if (choices.chance(70)) out.push(stmt(`${buffer}.${choices.pick(["push", "unshift"])}(`, element(), ");"));
  if (choices.chance(40)) out.push(stmt(`${buffer}.${choices.pick(["pop", "reverse", "shift"])}();`));
  const name = cx.name(elem.kind === "str" ? "ss" : "ns");
  out.push(choices.chance(60) ? stmt(`const ${name}: ${text(array)} = ${buffer};`) : stmt(`const ${name}: ${text(array)} = [...${buffer}, `, element(), "];"));
  cx.declare(name, array);
  return out;
}

/** The name of the variant that a value has when the program runs: as a string, or as a part of one. */
export function variantName(cx: Context): Expr | null {
  const { choices } = cx;
  const unions = [...cx.universe.unions.keys()];
  const found = unions.length === 0 ? null : place(cx, { kind: "union", name: choices.pick(unions) });
  if (found === null) return null;
  return choices.chance(60) ? expr("string", found.expr, ".kind") : expr("string", "`<${", found.expr, ".kind}>`");
}

/** A function with a result of moderate size for every number. */
function transcendental(cx: Context, nesting: number): Expr {
  const { choices } = cx;
  const a = float(cx, nesting + 1);
  const name = choices.pick(["log", "log2", "log10", "exp", "asin", "acos", "tan", "atan2", "hypot", "sin", "cos", "atan", "cbrt"]);
  switch (name) {
    case "log":
    case "log2":
    case "log10":
      return expr("f64", `Math.${name}(Math.abs(`, a, ") + 1)");
    case "exp":
      return expr("f64", "Math.exp(-Math.abs(", a, "))");
    case "asin":
    case "acos":
    case "tan":
      return expr("f64", `Math.${name}(Math.sin(`, a, "))");
    case "atan2":
    case "hypot":
      return expr("f64", `Math.${name}(`, a, `, ${choices.between(1, 5)})`);
    default:
      return expr("f64", `Math.${name}(`, a, ")");
  }
}

export function floatFromLibrary(cx: Context, nesting: number): Expr {
  const { choices } = cx;
  const a = (): Expr => float(cx, nesting + 1);
  switch (choices.below(13)) {
    case 11:
      return expr("f64", `(${cx.std("f64")}(`, constant(cx), `) ${choices.pick(["+", "-", "*", "/"])} ${choices.pick(["0.5", "1.5", "2.5"])})`);
    case 12:
      return expr("f64", "Math.round(", transcendental(cx, nesting), " * 1000) / 8");
    case 0:
      return expr("f64", `Math.${choices.pick(["floor", "ceil", "round", "trunc", "sign"])}(`, a(), " * ", String(choices.between(1, 3)), ") / 4");
    case 1:
      return expr("f64", "Math.sqrt(Math.abs(", a(), "))");
    case 2:
      return expr("f64", "Math.abs(", a(), ")");
    case 3:
      return expr("f64", "Math.max(", a(), ", ", a(), ")");
    case 4:
      return expr("f64", "Math.min(", a(), ", ", a(), ")");
    case 5:
      return expr("f64", "(", a(), ` / ${choices.pick(["2", "3", "0.7"])})`);
    case 6:
      return expr("f64", "((", a(), ") ** 2) % 97");
    case 7:
      return expr("f64", "Math.pow(", a(), ", 2) % 97");
    case 8:
      return expr("f64", "-(", a(), ")");
    default:
      return expr("f64", `${cx.std("f64")}(`, int(cx, nesting + 1), ")");
  }
}

export function boolFromLibrary(cx: Context, nesting: number): Expr | null {
  const { choices } = cx;
  const text = (): Expr => str(cx, nesting + 1);
  switch (choices.below(12)) {
    case 10:
      return expr("boolean", constant(cx), ` ${choices.pick(OPERATORS)} ${choices.between(0, 7)}`);
    case 11:
      // The host gives other values in each run, and these hold for all of them.
      return expr("boolean", choices.pick(["Math.random() < 1", "Math.random() >= 0", "Date.now() >= 0"]));
    case 0:
      return expr("boolean", "(", text(), `).${choices.pick(["includes", "startsWith", "endsWith"])}(`, needle(cx), ")");
    case 1:
      return expr("boolean", "(", text(), `).${choices.pick(["includes", "startsWith"])}(`, needle(cx), `, ${choices.between(0, 2)})`);
    case 2:
      // The sum has the type `string` also where the operand is narrowed to a literal.
      return expr("boolean", "(", text(), ' + "") ', choices.pick(["===", "!==", ...OPERATORS]), " (", text(), ' + "")');
    case 3:
      return expr("boolean", float(cx, nesting + 1), ` ${choices.pick(OPERATORS)} `, float(cx, nesting + 1));
    case 4:
      if (choices.chance(50)) return expr("boolean", "Number.isInteger(", float(cx, nesting + 1), ")");
      if (choices.chance(30)) return expr("boolean", "Number.isNaN(parseInt(", text(), choices.pick(["))", ", 16))"]));
      return expr("boolean", `${choices.pick(["Number.isNaN", "Number.isFinite"])}(${choices.pick(["Number", "parseFloat"])}(`, text(), "))");
    case 5:
      return expr("boolean", "(", bool(cx, nesting + 1), choices.pick([" && ", " || "]), bool(cx, nesting + 1), ")");
    default: {
      const found = scalars(cx);
      if (found === null) return null;
      const { array, elem } = found;
      const other = choices.chance(25) ? place(cx, arrayOf(elem)) : null;
      if (other !== null) return expr("boolean", `${cx.std("equals")}(`, array, ", ", other.expr, ")");
      if (choices.chance(40)) return expr("boolean", array, `.${choices.pick(["some", "every"])}(`, predicate(cx, elem), ")");
      return expr("boolean", array, ".includes(", valueOf(cx, elem, nesting), ")");
    }
  }
}

export function textFromLibrary(cx: Context, nesting: number): Expr {
  const { choices } = cx;
  const a = (): Expr => str(cx, nesting + 1);
  const at = (): Expr => position(cx, nesting);
  switch (choices.below(22)) {
    case 21:
      return expr("string", "`${", bool(cx, nesting + 1), ' ? "on" : "off"}`');
    case 18:
      return expr("string", "String(parseInt(", a(), choices.pick(["))", ", 10))", ", 16))"]));
    case 0:
      return expr("string", "(", a(), " + ", a(), ")");
    case 1:
      return expr("string", "`${", a(), "}-${", int(cx, nesting + 1), "}`");
    case 2:
      return expr("string", "(", a(), ").slice(", at(), ")");
    case 3:
      return expr("string", "(", a(), `).${choices.pick(["slice", "substring"])}(`, at(), ", ", at(), ")");
    case 4:
      return expr("string", "(", a(), ").charAt(", at(), ")");
    case 5:
      return expr("string", "((", a(), ").at(", at(), ') ?? "?")');
    case 6:
      return expr("string", "(", a(), `).${choices.pick(["toUpperCase", "toLowerCase", "trim", "trimStart", "trimEnd"])}()`);
    case 7:
      return expr("string", "(", a(), `).${choices.pick(["padStart", "padEnd"])}(${choices.between(0, 6)}${choices.pick(["", ', "xy"', ', ""'])})`);
    case 8:
      return expr("string", "(", a(), `).repeat(${choices.below(4)})`);
    case 9:
      return expr("string", "(", a(), `).${choices.pick(["replace", "replaceAll"])}(`, needle(cx), ", ", expr("string", choices.pick(['"<$&>"', '"$$"', '""', '"q"', '"$`"'])), ")");
    case 10:
      return expr("string", "(", a(), ").split(", needle(cx), ').join("|")');
    case 11:
      return expr("string", "(", a(), ").concat(", a(), ', "!")');
    case 12:
      return expr("string", "(", float(cx, nesting + 1), `).toFixed(${choices.below(4)})`);
    case 13:
      return choices.chance(50) ? expr("string", "String(", float(cx, nesting + 1), ")") : expr("string", "`${", float(cx, nesting + 1), "}`");
    case 14:
      return expr("string", "(", int(cx, nesting + 1), `).toString(${choices.pick(["", "2", "16", "36"])})`);
    case 15:
      return expr("string", `String.${choices.pick(["fromCharCode", "fromCodePoint"])}(65 + (`, int(cx, nesting + 1), ") % 20)");
    case 16:
      return expr("string", `${cx.std("fixed")}(`, float(cx, nesting + 1), `, ${choices.below(3)})`);
    case 17: {
      const found = scalars(cx);
      return found === null ? fresh(cx, STR, nesting) : expr("string", found.array, `.join(${choices.pick(["", '"+"', '""'])})`);
    }
    default:
      return expr("string", "`<${", bool(cx, nesting + 1), "}${", a(), "}>`");
  }
}
