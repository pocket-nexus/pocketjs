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
  MT1032: { title: "union is not literal-only, discriminated, or `T | undefined`", category: "types" },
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
  MT2040: { title: "aggregates are compared by object identity", category: "language" },

  // MT3xxx — Solid
  // MT4xxx — Vue

  // MT5xxx — view
  MT5090: { title: "`layout-baked` is not supported", category: "view" },

  // MT6xxx — tasks and host

  // MT7xxx — whole-program analyses
  MT7010: { title: "escaping closure captures a mutable local", category: "analysis" },
  MT7020: { title: "component instantiates itself unconditionally", category: "analysis" },
  MT7030: { title: "mutation of an aggregate is observable through another name", category: "analysis" },
  MT7031: { title: "mutation target can name more than one object", category: "analysis" },
  MT7032: { title: "object is mutated through a name of a narrower type", category: "analysis" },

  // MT9xxx — internal compiler errors
  MT9000: { title: "internal compiler error", category: "internal" },
} as const satisfies Readonly<Record<`MT${number}`, CodeInfo>>;

export type DiagCode = keyof typeof CODES;
