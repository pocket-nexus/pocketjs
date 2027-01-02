// A program with a case for every runtime operation of the core language: each operation
// is called in the form the table of runtime-abi.ts gives it, on operands of several
// types. What the operations compute is the subject of the fixtures of the runtime crate.

import { type RtOp, rtParamMode } from "../../../microts/compiler/mir/rtops.ts";

/** An operand: its type and the right-hand side that gives its value. */
type Given = readonly [ty: string, value: string];

interface OperationRow {
  readonly op: RtOp;
  readonly ret: string;
  readonly args: readonly Given[];
}

const row = (op: RtOp, ret: string, ...args: readonly Given[]): OperationRow => ({ op, ret, args });

const i32 = (value: number): Given => ["i32", `${value}i32`];
const i64 = (value: number): Given => ["i64", `${value}i64`];
const u8 = (value: number): Given => ["u8", `${value}u8`];
const f64 = (value: string): Given => ["f64", `${value}f64`];
const f32 = (value: string): Given => ["f32", `${value}f32`];
const str = (value: string): Given => ["str", JSON.stringify(value)];
const none = (ty: string): Given => [`${ty}?`, `none:${ty}?`];
const some = ([ty, value]: Given): Given => [`${ty}?`, `make some ${ty}? { ${value} }`];
const list = (elem: string, ...items: readonly string[]): Given => [`[${elem}]`, `array<${elem}>[${items.join(", ")}]`];
const ints = (...items: readonly number[]): Given => list("i32", ...items.map((item) => `${item}i32`));
const texts = (...items: readonly string[]): Given => list("str", ...items.map((item) => JSON.stringify(item)));
const empty = (ty: string): Given => [ty, `rt val.default() : ${ty}`];
const BYTES = "cap<[u8], 6>";
const SHORT = "cap<str, 8>";
const LEVEL: Given = ["Level", "Level::high"];

const ROUND = ["num.truncToInt", "num.floorToInt", "num.ceilToInt", "num.roundToInt"] as const;
const MATH = [
  "math.floor", "math.ceil", "math.round", "math.trunc", "math.sqrt", "math.cbrt", "math.sin", "math.cos", "math.tan",
  "math.asin", "math.acos", "math.atan", "math.exp", "math.log", "math.log2", "math.log10",
] as const;
const PREDICATES = ["num.isNaN", "num.isFinite", "num.isInteger"] as const;
const MAPPED = ["text.toUpperCase", "text.toLowerCase", "text.trim", "text.trimStart", "text.trimEnd"] as const;

export const OPERATIONS: readonly OperationRow[] = [
  ...ROUND.flatMap((op) => [row(op, "i32", f64("-2.5")), row(op, "u8", f64("300.5")), row(op, "i64", f32("7.5")), row(op, "usize", f64("3.5"))]),
  row("num.idiv", "i32", i32(-7), i32(2)),
  row("num.idiv", "i64", i64(-7), i64(2)),
  row("num.imod", "i32", i32(-7), i32(4)),
  row("num.min", "u8", u8(7), u8(4)),
  row("num.max", "f64", f64("-0.0"), f64("0.5")),
  row("num.max", "f32", f32("1.5"), f32("0.5")),
  row("num.abs", "i32", i32(-3)),
  row("num.abs", "f64", f64("-3.5")),
  row("num.clamp", "i32", i32(9), i32(0), i32(5)),
  row("num.sign", "f64", f64("-3.5")),
  row("num.sign", "i32", i32(-3)),
  ...PREDICATES.flatMap((op) => [row(op, "bool", f64("1.5")), row(op, "bool", f32("2.0")), row(op, "bool", i32(1))]),
  row("num.parseInt", "f64", str("ff"), i32(16)),
  row("num.parseInt", "f32", str("12px"), u8(10)),
  row("num.parseFloat", "f64", str("1.5e2x")),
  row("num.fromString", "f64", str(" 12 ")),
  ...MATH.flatMap((op) => [row(op, "f64", f64("0.25")), row(op, "f32", f32("1.0"))]),
  row("math.atan2", "f64", f64("0.0"), f64("-1.0")),
  row("math.pow", "f64", f64("2.0"), f64("10.0")),
  row("math.hypot", "f64", f64("3.0"), f64("4.0")),

  row("text.format", "str"),
  row("text.format", "str", str("only")),
  row("text.format", "str", i32(5)),
  row("text.format", "str", str("a"), f32("0.1"), ["bool", "true"], i64(-1), LEVEL),
  row("text.append", "unit", str("a"), str("b"), i32(1)),
  row("text.append", "unit", str("a")),
  row("text.append", "unit", empty(SHORT), str("b"), i32(1)),
  row("text.toFixed", "str", f64("1.25"), i32(1)),
  row("text.toFixed", "str", f32("1.25"), u8(2)),
  row("text.fromIntRadix", "str", i32(-255), i32(16)),
  row("text.fromIntRadix", "str", ["u64", "18446744073709551615u64"], i32(2)),
  row("text.eq", "bool", str("a"), str("a")),
  row("text.compare", "i32", str("b"), str("a")),
  row("text.compare", "i8", str("a"), str("b")),
  row("text.codePointCount", "i32", str("aé")),
  row("text.length", "i32", str("aé")),
  row("text.length", "u32", str("aé")),
  row("text.at", "str?", str("abc"), i32(-1)),
  row("text.charAt", "str", str("abc"), i32(1)),
  row("text.charCodeAt", "i32", str("abc"), i32(1)),
  row("text.charCodeAt", "u16", str("abc"), i64(1)),
  row("text.codePointAt", "i32?", str("abc"), i32(1)),
  row("text.codePointAt", "u32?", str("abc"), i32(5)),
  row("text.slice", "str", str("abcdef"), i32(1), i32(-1)),
  row("text.substring", "str", str("abcdef"), i32(4), i64(1)),
  row("text.indexOf", "i32", str("abcabc"), str("c"), i32(3)),
  row("text.lastIndexOf", "i64", str("abcabc"), str("c"), i32(3)),
  row("text.includes", "bool", str("abc"), str("b"), i32(0)),
  row("text.startsWith", "bool", str("abc"), str("b"), i32(1)),
  row("text.endsWith", "bool", str("abc"), str("b"), i32(2)),
  ...MAPPED.map((op) => row(op, "str", str(" aB "))),
  row("text.padStart", "str", str("7"), i32(3), str("0")),
  row("text.padEnd", "str", str("7"), i32(3), str("0")),
  row("text.repeat", "str", str("ab"), i32(2)),
  row("text.split", "[str]", str("a-b"), str("-")),
  row("text.replace", "str", str("aa"), str("a"), str("b")),
  row("text.replaceAll", "str", str("aa"), str("a"), str("b")),
  row("text.codePoints", "[i32]", str("aé")),
  row("text.codePoints", "[u32]", str("aé")),
  row("text.chars", "[str]", str("aé")),
  row("text.fromCodePoint", "str", i32(128512)),
  row("text.fromCharCode", "str", ["u16", "65u16"]),
  row("text.toCap", SHORT, str("aé")),
  row("text.enumName", "str", LEVEL),

  row("seq.length", "i32", ints(1, 2)),
  row("seq.length", "usize", ints(1, 2)),
  row("seq.length", "u32", ["[i32; 2]", "make fixed [i32; 2] { 1i32, 2i32 }"]),
  row("seq.length", "i32", empty(BYTES)),
  row("seq.withCapacity", "[str]", i32(4)),
  row("seq.filled", "[i32]", i32(2), i32(7)),
  row("seq.filled", "[str]", i64(2), str("a")),
  row("seq.filled", "[[i32]]", i32(2), ints(1)),
  row("seq.includes", "bool", ints(1, 2), i32(2)),
  row("seq.includes", "bool", texts("a", "b"), str("b")),
  row("seq.indexOf", "i32", texts("a", "b"), str("b")),
  row("seq.indexOf", "i32", list("i32?", "none:i32?"), none("i32")),
  row("seq.lastIndexOf", "i64", list("f64", "1.5f64", "1.5f64"), f64("1.5")),
  row("seq.slice", "[i32]", ints(1, 2, 3), i32(1), i32(3)),
  row("seq.slice", "[str]", texts("a", "b"), i32(-1), i32(9)),
  row("seq.concat", "[i32]", ints(1), ints(2)),
  row("seq.join", "str", ints(1, 2), str("-")),
  row("seq.join", "str", texts("a", "b"), str(", ")),
  row("seq.push", "unit", ints(1), i32(2)),
  row("seq.push", "unit", texts("a"), str("b")),
  row("seq.push", "unit", empty(BYTES), u8(2)),
  row("seq.pop", "i32?", ints(1, 2)),
  row("seq.pop", "str?", list("str")),
  row("seq.shift", "str?", texts("a", "b")),
  row("seq.unshift", "unit", ints(1), i32(2)),
  row("seq.insert", "unit", ints(1, 2), i32(1), i32(3)),
  row("seq.removeAt", "str?", texts("a", "b"), i32(0)),
  row("seq.removeRange", "[i32]", ints(1, 2, 3), i32(1), i64(1)),
  row("seq.splice", "[str]", texts("a", "b"), i32(0), i32(1), texts("c", "d")),
  row("seq.clear", "unit", ints(1)),
  row("seq.truncate", "unit", ints(1, 2), i32(1)),
  row("seq.reverse", "unit", ints(1, 2)),
  row("seq.swap", "unit", texts("a", "b"), i32(0), i32(1)),
  row("seq.fillRange", "unit", ints(1, 2, 3), i32(0), i32(2), i32(9)),
  row("seq.fillRange", "unit", texts("a", "b"), i32(0), i32(1), str("z")),
  row("seq.copyRange", "unit", ints(1, 2, 3), i32(1), ints(7, 8), i32(0), i32(2), none("i32")),
  row("seq.copyRange", "unit", ints(1, 2, 3), i32(1), ints(7, 8), i32(0), i32(2), some(i32(7))),
  row("seq.fillRect", "unit", ints(1, 2, 3, 4), i32(2), i32(1), i32(0), i32(1), i32(9)),
  row("seq.copyRect", "unit", ints(1, 2, 3, 4), i32(2), i32(0), ints(7, 8), i32(1), i32(0), i32(1), i32(2), none("i32")),
  row("seq.copyRangeWithin", "unit", ints(1, 2, 3), i32(1), i32(0), i32(2), none("i32")),
  row("seq.copyRangeWithin", "unit", ints(1, 2, 3), i32(1), i64(0), i32(2), some(i32(1))),
  row("seq.copyRectWithin", "unit", ints(1, 2, 3, 4), i32(0), i32(2), i32(1), i32(2), i32(1), i32(2), none("i32")),
  row("seq.toCap", BYTES, list("u8", "1u8", "2u8")),
  row("seq.fromCap", "[u8]", empty(BYTES)),
  row("seq.flat", "[i32]", empty("[[i32]]")),
  row("seq.capacity", "i32", empty(BYTES)),
  row("seq.capacity", "u32", empty(SHORT)),

  row("val.equals", "bool", ints(1, 2), ints(1, 2)),
  row("val.equals", "bool", str("a"), str("b")),
  row("val.equals", "bool", LEVEL, LEVEL),
  row("val.default", "i32"),
  row("val.default", "[str]"),
  row("val.default", "(bool, str?, Level)"),
];

/** A constant can also stand in the place of the operand. */
const isConstant = ([, value]: Given): boolean => !/^(array|make|rt) ?/.test(value);

/** Calls the operation on variables, and returns its result with the operand it writes. */
function onVariables(name: string, { op, ret, args }: OperationRow): string {
  const modes = args.map((_, i) => rtParamMode(op, i));
  const lets = args.map(([ty, value], i) => `  let ${modes[i] === "mut" ? "mut " : ""}_${i}: ${ty} = ${value}`);
  const passed = modes.map((mode, i) => `${mode === "mut" ? "&mut " : mode === "ref" ? "&" : mode === "own" ? "move " : "copy "}_${i}`);
  const call = `rt ${op}(${passed.join(", ")}) : ${ret}`;
  const written = modes[0] === "mut" ? args[0]?.[0] : undefined;
  const [result, pair] = [`_${args.length}`, `_${args.length + 1}`];
  if (ret === "unit" && written !== undefined) return `fn @${name}() -> ${written} role=function {\n${lets.join("\n")}\n  eval ${call}\n  return move _0\n}`;
  // A tuple of two values of one type is an array of two.
  const [both, how] = ret === written ? [`[${ret}; 2]`, "fixed"] : [`(${ret}, ${written})`, "tuple"];
  const end = written === undefined ? `  return move ${result}` : `  let ${pair}: ${both} = make ${how} ${both} { move ${result}, move _0 }\n  return move ${pair}`;
  return `fn @${name}() -> ${written === undefined ? ret : both} role=function {\n${[...lets, `  let ${result}: ${ret} = ${call}`, end].join("\n")}\n}`;
}

/** Calls the operation on constants; null where it takes more than that. */
function onConstants(name: string, { op, ret, args }: OperationRow): string | null {
  if (args.length === 0 || !args.every(isConstant) || rtParamMode(op, 0) === "mut") return null;
  return `fn @${name}() -> ${ret} role=function {\n  let _0: ${ret} = rt ${op}(${args.map(([, value]) => value).join(", ")}) : ${ret}\n  return move _0\n}`;
}

const caseName = (op: RtOp, index: number, form: string): string => `case_${op.replace(".", "_")}_${index}${form}`;

export function operationsProgram(): string {
  const fns = OPERATIONS.flatMap((each, i) => {
    const constants = onConstants(caseName(each.op, i, "_constant"), each);
    return [onVariables(caseName(each.op, i, ""), each), ...(constants === null ? [] : [constants])];
  });
  const names = fns.map((text) => text.slice("fn @".length, text.indexOf("(")));
  return `mir phase=owned dialect=solid
enum Level { low = "low", high = "high" }
${names.map((name) => `export fn ${name} = @${name}`).join("\n")}
entry init=@init
fn @init() -> unit role=entry {}
${fns.join("\n")}
`;
}
