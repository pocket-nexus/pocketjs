// Canonical value text: one line of text per value, identical in the guest, the MIR
// interpreter and native code. The Rust side is the `canon` module of the runtime crate.
//
//   undefined, void      undefined
//   boolean              true | false
//   number               Number.prototype.toString; -0 is 0; NaN, Infinity, -Infinity
//   string               JSON.stringify: \" \\ \b \t \n \f \r, other characters below U+0020
//                        as \u00xx with lowercase digits, a lone surrogate as \udxxx,
//                        every other character (including U+007F, U+2028, U+2029) as itself
//   array                [a,b]          no spaces; an undefined element or a hole is `undefined`
//   object               {k:v,k:v}      no spaces; keys sorted; undefined values omitted
//
// Points the specification leaves open, and the choice made here:
//   - A key is written as it is, without quotes or escapes. A key with a control character
//     or a lone surrogate has no canonical text: the first could end the line, and the second
//     has no UTF-8 form.
//   - Keys sort by UTF-16 code units. UTF-8 byte order gives the same result unless one key
//     has a character above U+FFFF where the other has one in U+E000..U+FFFF.
//   - Omission goes by value: a field of type `void` is omitted like an absent optional.
//   - A JavaScript number does not say that its type is `f32`, so it prints as the double it
//     is: `f32(0.1)` is 0.10000000149011612. The Rust side prints an `f32` with the shortest
//     digits of single precision, 0.1. The texts agree for a value whose shortest digits are
//     the same in both precisions, such as 0.5.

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
      return value === null ? unsupported("null", path) : writeAggregate(value, path, ancestors);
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
  if (prototype !== Object.prototype) return unsupported("an instance of a class", path);
  // A framework keeps its bookkeeping in symbol properties that are not enumerable, as on the
  // objects of a Solid store.
  if (Object.getOwnPropertySymbols(value).some((key) => Object.prototype.propertyIsEnumerable.call(value, key))) return unsupported("an object with a symbol key", path);
  const fields = new Map<string, unknown>(Object.entries(value));
  const parts: string[] = [];
  // The default sort order of strings is by UTF-16 code unit.
  for (const key of [...fields.keys()].sort()) {
    const field = fields.get(key);
    if (field === undefined) continue;
    if (!isWritableKey(key)) return unsupported("a key with a control character or a lone surrogate", path);
    parts.push(`${key}:${write(field, `${path}.${key}`, inner)}`);
  }
  return `{${parts.join(",")}}`;
}

function isWritableKey(key: string): boolean {
  for (const char of key) {
    const code = char.codePointAt(0) ?? 0;
    // The iterator joins surrogate pairs, so a surrogate it yields is a lone one.
    if (code < 0x20 || (code >= 0xd800 && code <= 0xdfff)) return false;
  }
  return true;
}

function unsupported(what: string, path: string): never {
  throw new CanonError(`${what} has no canonical text (at ${path})`);
}
