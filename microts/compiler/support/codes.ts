// The diagnostic code registry. Each code is declared once, in ascending order, inside
// the range of its category. Codes are stable: a retired number is not reused.

export type DiagCategory =
  | "driver"
  | "types"
  | "language"
  | "solid"
  | "vue"
  | "view"
  | "tasks"
  | "analysis"
  | "internal";

export interface CodeInfo {
  /** What the code means, independent of one occurrence. */
  readonly title: string;
  readonly category: DiagCategory;
}

/** Inclusive number ranges. 8000–8999 is unassigned. */
export const CODE_RANGES: Readonly<Record<DiagCategory, readonly [first: number, last: number]>> = {
  driver: [0, 999],
  types: [1000, 1999],
  language: [2000, 2999],
  solid: [3000, 3999],
  vue: [4000, 4999],
  view: [5000, 5999],
  tasks: [6000, 6999],
  analysis: [7000, 7999],
  internal: [9000, 9999],
};

export const CODES = {
  // MT0xxx — driver and application configuration
  MT0001: { title: "application configuration is invalid", category: "driver" },
  MT0002: { title: "application entry cannot be found", category: "driver" },
  MT0003: { title: "module cannot be resolved", category: "driver" },
  MT0004: { title: "compiler option is invalid", category: "driver" },
  MT0005: { title: "text form of MIR is invalid", category: "driver" },
  MT0010: { title: "TypeScript reported an error", category: "driver" },
  MT0020: { title: "API belongs to the other framework", category: "driver" },
  MT0021: { title: "file kind does not match the application framework", category: "driver" },
  MT0100: { title: "TypeScript reported a syntax error", category: "driver" },
  MT0101: { title: "TypeScript reported a type error", category: "driver" },
  MT0102: { title: "TypeScript configuration is invalid", category: "driver" },

  // MT1xxx — types
  MT1010: { title: "plain `number` is represented as f64", category: "types" },
  MT1030: { title: "object type has an open key set", category: "types" },
  MT1031: { title: "`any` or `unknown` has no native representation", category: "types" },
  MT1032: { title: "union is not literal-only, discriminated, or one type with `null` or `undefined`", category: "types" },
  MT1033: { title: "primitive type has no native representation", category: "types" },
  MT1034: { title: "intersection has a member that is not an object type", category: "types" },
  MT1035: { title: "anonymous type is recursive", category: "types" },
  MT1036: { title: "two union members share a discriminant value", category: "types" },
  MT1037: { title: "class inheritance is not supported", category: "types" },
  MT1038: { title: "capacity is not a positive integer literal", category: "types" },
  MT1039: { title: "generic function type is used as a value type", category: "types" },
  MT1040: { title: "type stays unresolved until a type parameter or a value is known", category: "types" },
  MT1041: { title: "tuple has an optional or rest element", category: "types" },
  MT1042: { title: "type expands without end", category: "types" },
  MT1043: { title: "callable type is not a single plain call signature", category: "types" },
  MT1044: { title: "enum member has a computed value", category: "types" },
  MT1045: { title: "`undefined` is removed from a type parameter that allows it", category: "types" },

  // MT2xxx — core language
  MT2001: { title: "language construct is not supported", category: "language" },
  MT2002: { title: "property name is not a constant", category: "language" },
  MT2003: { title: "compound assignment does not yield the type of its target", category: "language" },
  MT2004: { title: "class instance is used as an interface with methods", category: "language" },
  MT2005: { title: "type parameter is not determined", category: "language" },
  MT2006: { title: "number literal does not fit its type", category: "language" },
  MT2007: { title: "operands or positions have different number types", category: "language" },
  MT2008: { title: "value does not convert to the expected type", category: "language" },
  MT2009: { title: "type depends on itself and needs an annotation", category: "language" },
  MT2010: { title: "imported module is not part of the application", category: "language" },
  MT2011: { title: "`this` is used before every field has a value", category: "language" },
  MT2012: { title: "operator does not apply to the number type of its operands", category: "language" },
  MT2013: { title: "value has no text form", category: "language" },
  MT2014: { title: "element type of an array is not determined", category: "language" },
  MT2015: { title: "unsigned shift is applied to a signed integer", category: "language" },
  MT2016: { title: "value is stored at the type of a class it is no instance of", category: "language" },
  MT2040: { title: "aggregates are compared by object identity", category: "language" },

  // MT25xx — regular expressions
  MT2501: { title: "regular expression is invalid", category: "language" },
  MT2502: { title: "regular expression is built at run time", category: "language" },
  MT2503: { title: "construct of a regular expression is not supported", category: "language" },
  MT2504: { title: "repetition of a regular expression counts too far", category: "language" },
  MT2505: { title: "run-time text stands at a place a regular expression does not allow", category: "language" },
  MT2506: { title: "class of a regular expression depends on half of a surrogate pair", category: "language" },
  MT2507: { title: "method needs a regular expression with the flag g", category: "language" },
  MT2508: { title: "repetition of a regular expression is ambiguous", category: "language" },
  MT2509: { title: "text from a match can be half of a character", category: "language" },

  // MT3xxx — Solid
  // MT4xxx — Vue

  // MT5xxx — view
  MT5090: { title: "`layout-baked` is not supported", category: "view" },

  // MT6xxx — tasks and host

  // MT7xxx — whole-program analyses
  MT7010: { title: "variable of a stored closure is assigned after the capture", category: "analysis" },
  MT7020: { title: "component instantiates itself unconditionally", category: "analysis" },
  MT7030: { title: "mutation of an aggregate is observable through another name", category: "analysis" },
  MT7031: { title: "mutation target can name more than one object", category: "analysis" },
  MT7032: { title: "object is mutated while it also has a name of a narrower type", category: "analysis" },
  MT7033: { title: "narrowing of a place does not hold after a write of it", category: "analysis" },
  MT7040: { title: "generic function needs instances without end", category: "analysis" },
  MT7041: { title: "type argument does not have the representation its constraint gives", category: "analysis" },
  MT7042: { title: "type argument has no text form", category: "analysis" },
  MT7044: { title: "function needs more than 1,024 instances", category: "analysis" },
  MT7090: { title: "construct is not implemented in this version", category: "analysis" },

  // MT9xxx — internal compiler errors
  MT9000: { title: "internal compiler error", category: "internal" },
} as const satisfies Readonly<Record<`MT${number}`, CodeInfo>>;

export type DiagCode = keyof typeof CODES;
