// Canonical value text: one line of text per value, identical in the guest, the MIR
// interpreter and native code. The Rust side is the `canon` module of the runtime crate.
//
//   undefined, void      undefined
//   null                 null; a key that holds it is written
//   boolean              true | false
//   number               Number.prototype.toString; -0 is 0; NaN, Infinity, -Infinity
//   string               JSON.stringify: \" \\ \b \t \n \f \r, other characters below U+0020
//                        as \u00xx with lowercase digits, a lone surrogate as \udxxx,
//                        every other character (including U+007F, U+2028, U+2029) as itself
//   array                [a,b]          no spaces; an undefined element or a hole is `undefined`
//   object               {k:v,k:v}      no spaces; keys sorted; undefined values omitted
//   instance of a class  Name{k:v,k:v}  the name in the declaration of the class, then the
//                        object of its fields; of a class without a name, the object alone.
//                        A private name (#x) is no property and is not written; a field
//                        declared `private` is one and is written
//   key                  as it is when it is an identifier, [A-Za-z_$][A-Za-z0-9_$]*; any other
//                        key as a string, so {"a:1,b":2} and {a:1,b:2} differ
//
// An `f32` prints as the double of the same value: f32(0.1) is 0.10000000149011612. A JavaScript
// number does not say that its type is `f32`, and the Rust side widens before it prints. Text the
// application formats is another matter: `text::format` prints an `f32` with the shortest digits
// of single precision, 0.1.
//
// Points the specification leaves open, and the choice made here:
//   - Keys sort by UTF-16 code units. UTF-8 byte order gives the same result unless one key
//     has a character above U+FFFF where the other has one in U+E000..U+FFFF.
//   - Omission goes by value: a field of type `void` is omitted like an absent optional.

/** A key that is written without quotes. */
const IDENTIFIER = /^[A-Za-z_$][A-Za-z0-9_$]*$/;

/** The value has no canonical text, so a conformance case must not produce it. */
export class CanonError extends Error {
  override readonly name = "CanonError";
}

export function canon(value: unknown): string {
  return write(value, "value", []);
}

/** `path` names the value in error messages; `ancestors` holds the aggregates around it. */
function write(value: unknown, path: string, ancestors: readonly object[]): string {
  switch (typeof value) {
    case "undefined":
      return "undefined";
    case "boolean":
      return value ? "true" : "false";
    case "number":
      // Number::toString has no sign for -0.
      return value.toString();
    case "string":
      return JSON.stringify(value);
    case "object":
      return value === null ? "null" : writeAggregate(value, path, ancestors);
    case "function":
    case "symbol":
    case "bigint":
      return unsupported(`a ${typeof value}`, path);
  }
}

function writeAggregate(value: object, path: string, ancestors: readonly object[]): string {
  if (ancestors.includes(value)) return unsupported("a reference to an enclosing object", path);
  const inner = [...ancestors, value];
  const prototype: unknown = Object.getPrototypeOf(value);
  if (Array.isArray(value) && prototype === Array.prototype) {
    const elements: readonly unknown[] = value;
    // Array.from visits holes, which map() skips.
    return `[${Array.from(elements, (element, i) => write(element, `${path}[${i}]`, inner)).join(",")}]`;
  }
  const name = prototype === Object.prototype ? "" : classNameOf(prototype);
  if (name === null) return unsupported("an instance of a class", path);
  // A framework keeps its bookkeeping in symbol properties that are not enumerable, as on the
  // objects of a Solid store.
  if (Object.getOwnPropertySymbols(value).some((key) => Object.prototype.propertyIsEnumerable.call(value, key))) return unsupported("an object with a symbol key", path);
  const fields = new Map<string, unknown>(Object.entries(value));
  const parts: string[] = [];
  // The default sort order of strings is by UTF-16 code unit.
  for (const key of [...fields.keys()].sort()) {
    const field = fields.get(key);
    if (field === undefined) continue;
    parts.push(`${IDENTIFIER.test(key) ? key : JSON.stringify(key)}:${write(field, `${path}.${key}`, inner)}`);
  }
  return `${name}{${parts.join(",")}}`;
}

/** The head of a class as `Function.prototype.toString` gives it, with the name in the first group. */
const CLASS_HEAD = /^class\b(?:\s+(?!extends\b)([\p{ID_Start}$_][\p{ID_Continue}$]*))?/u;

/**
 * The name of the class whose instances have the prototype, empty for a class without one.
 * Null when the prototype is not that of a class written in JavaScript, or when such a class
 * extends a built-in one: the state of those values is not in their properties.
 *
 * The name comes from the source of the class. `constructor.name` is another one for a class
 * with a static member `name`, and for a class expression it is that of the variable.
 */
function classNameOf(prototype: unknown): string | null {
  let name: string | null = null;
  for (let step = prototype; step !== Object.prototype; step = Object.getPrototypeOf(step)) {
    if (typeof step !== "object" || step === null) return null;
    const maker: unknown = Object.getOwnPropertyDescriptor(step, "constructor")?.value;
    const head = typeof maker === "function" ? CLASS_HEAD.exec(Function.prototype.toString.call(maker)) : null;
    if (head === null) return null;
    name ??= head[1] ?? "";
  }
  return name;
}

function unsupported(what: string, path: string): never {
  throw new CanonError(`${what} has no canonical text (at ${path})`);
}
