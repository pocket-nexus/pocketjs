// A program with every operator at every number type. The functions get their operands as
// parameters, so nothing in the Rust output is a constant expression.

const INTEGERS = ["i8", "u8", "i16", "u16", "i32", "u32", "i64", "u64"] as const;
const FLOATS = ["f32", "f64"] as const;
/** `usize` is wider on the test machine than in the interpreter: its samples stay below the width. */
const TARGETS = [...INTEGERS, "usize", ...FLOATS] as const;

const ARITHMETIC = ["add", "sub", "mul", "bitAnd", "bitOr", "bitXor", "shl", "shr", "ushr"];
const COMPARISONS = ["eq", "ne", "lt", "le", "gt", "ge"];
const FLOAT_ARITHMETIC = ["add", "sub", "mul", "div", "rem"];

type IntegerType = (typeof INTEGERS)[number];

function range(ty: IntegerType): { readonly min: bigint; readonly max: bigint } {
  const bits = BigInt(ty.slice(1));
  return ty.startsWith("i") ? { min: -(2n ** (bits - 1n)), max: 2n ** (bits - 1n) - 1n } : { min: 0n, max: 2n ** bits - 1n };
}

/** The limits, a shift count past the width, and ordinary values. */
function pairs(ty: IntegerType): readonly (readonly [bigint, bigint])[] {
  const { min, max } = range(ty);
  const less = min < 0n ? -1n : max;
  return [[max, 1n], [min, 1n], [min, less], [max, max], [100n, 7n], [less, 65n], [7n, 3n]];
}

/** A function that gives the result of each operator on its two operands as an array. */
function table(name: string, ty: string, ops: readonly string[], result: string, rt = ""): string {
  const values = ops.map((op, i) => (rt === "" ? `  let _${i + 2}: ${result} = ${op} copy _0, copy _1` : `  let _${i + 2}: ${result} = rt ${rt}.${op}(copy _0, copy _1) : ${result}`));
  const list = ops.length + 2;
  return `fn @${name}(_0:a: ${ty}, _1:b: ${ty}) -> [${result}] role=function {
${values.join("\n")}
  let _${list}: [${result}] = array<${result}>[${ops.map((_, i) => `copy _${i + 2}`).join(", ")}]
  return move _${list}
}`;
}

/** A case function that returns the results of several calls. */
function collect(name: string, elem: string, calls: readonly string[]): string {
  return `fn @case_${name}() -> [${elem}] role=function {
${calls.map((call, i) => `  let _${i}: ${elem} = call ${call}`).join("\n")}
  let _${calls.length}: [${elem}] = array<${elem}>[${calls.map((_, i) => `move _${i}`).join(", ")}]
  return move _${calls.length}
}`;
}

function integers(ty: IntegerType): readonly string[] {
  const args = pairs(ty).map(([a, b]) => `${a}${ty}, ${b}${ty}`);
  const unary = [...(ty.startsWith("i") ? ["neg"] : []), "bitNot"];
  return [
    table(`${ty}_ops`, ty, ARITHMETIC, ty),
    table(`${ty}_order`, ty, COMPARISONS, "bool"),
    table(`${ty}_rt`, ty, ["idiv", "imod", "min", "max"], ty, "num"),
    `fn @${ty}_unary(_0:a: ${ty}) -> [${ty}] role=function {
${unary.map((op, i) => `  let _${i + 1}: ${ty} = ${op} copy _0`).join("\n")}
  let _${unary.length + 1}: [${ty}] = array<${ty}>[${unary.map((_, i) => `copy _${i + 1}`).join(", ")}]
  return move _${unary.length + 1}
}`,
    collect(ty, `[${ty}]`, [
      ...args.flatMap((list) => [`@${ty}_ops(${list})`, `@${ty}_rt(${list})`]),
      ...pairs(ty).map(([a]) => `@${ty}_unary(${a}${ty})`),
    ]),
    collect(`${ty}_order`, "[bool]", args.map((list) => `@${ty}_order(${list})`)),
    collect(`${ty}_casts`, CASTS, pairs(ty).map(([a]) => `@${ty}_casts(${a}${ty})`)),
    casts(ty, TARGETS),
  ];
}

const CASTS = `(${TARGETS.join(", ")})`;

function casts(ty: string, targets: readonly string[]): string {
  const result = `(${targets.join(", ")})`;
  const at = targets.length + 1;
  return `fn @${ty}_casts(_0:a: ${ty}) -> ${result} role=function {
${targets.map((target, i) => `  let _${i + 1}: ${target} = cast<${target}>(copy _0)`).join("\n")}
  let _${at}: ${result} = make tuple ${result} { ${targets.map((_, i) => `copy _${i + 1}`).join(", ")} }
  return move _${at}
}`;
}

function floats(ty: (typeof FLOATS)[number]): readonly string[] {
  const values = ["0.1", "-7.5", "2.0", "0.0", "-0.0", "nan", "inf", "-inf", "1e30"];
  const args = values.flatMap((a) => ["3.0", "0.0", "nan"].map((b) => `${a}: ${ty}, ${b}: ${ty}`));
  const inputs = [...values, "300.7", "-129.9", "4294967296.0", "1e19"];
  return [
    table(`${ty}_ops`, ty, FLOAT_ARITHMETIC, ty),
    table(`${ty}_order`, ty, COMPARISONS, "bool"),
    casts(ty, TARGETS),
    collect(ty, `[${ty}]`, args.map((list) => `@${ty}_ops(${list})`)),
    collect(`${ty}_order`, "[bool]", args.map((list) => `@${ty}_order(${list})`)),
    collect(`${ty}_casts`, CASTS, inputs.map((a) => `@${ty}_casts(${a}: ${ty})`)),
  ];
}

/** An integer division by zero. */
const DIVISIONS = `fn @case_divide_by_zero() -> i32 role=function {
  let _0: i32 = call @quotient(5i32, 0i32)
  return copy _0
}
fn @quotient(_0:a: i32, _1:b: i32) -> i32 role=function {
  let _2: i32 = rt num.idiv(copy _0, copy _1) : i32
  return copy _2
}
fn @case_remainder_by_zero() -> i32 role=function {
  let _0:b: i32 = sub 1i32, 1i32
  let _1: i32 = rt num.imod(5i32, copy _0) : i32
  return copy _1
}`;

export function numbersProgram(): string {
  const fns = [...INTEGERS.flatMap(integers), ...FLOATS.flatMap(floats), DIVISIONS];
  const names = fns.flatMap((text) => [...text.matchAll(/^fn @(case_\w+)/gm)].map((found) => found[1] ?? ""));
  return `mir phase=owned dialect=solid
${names.map((name) => `export fn ${name} = @${name}`).join("\n")}
entry init=@init
fn @init() -> unit role=entry {}
${fns.join("\n")}
`;
}
