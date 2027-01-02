// The variables a pattern binds, and how each holds its part.

import { unreachable } from "../../support/assert.ts";
import type { Pattern } from "./ast.ts";

export function boundNames(pattern: Pattern): readonly string[] {
  switch (pattern.kind) {
    case "ident":
      return pattern.sub === null ? [pattern.name] : [pattern.name, ...boundNames(pattern.sub)];
    case "tupleStruct":
    case "tuple":
    case "slice":
      return pattern.elems.flatMap(boundNames);
    case "struct":
      return pattern.fields.flatMap((field) => boundNames(field.pat));
    case "ref":
      return boundNames(pattern.inner);
    case "or":
      return pattern.alts.flatMap(boundNames);
    case "wildcard":
    case "rest":
    case "const":
    case "text":
    case "range":
    case "path":
      return [];
    default:
      return unreachable(pattern, "pattern");
  }
}

export type BindingMode = "shared" | "exclusive" | "move";

/** How the names of a pattern hold what they are bound to, as far as the pattern says it. */
export function bindingModes(pattern: Pattern): readonly BindingMode[] {
  switch (pattern.kind) {
    case "ident":
      return [pattern.byRef ? (pattern.mutable ? "exclusive" : "shared") : "move", ...(pattern.sub === null ? [] : bindingModes(pattern.sub))];
    case "tupleStruct":
    case "tuple":
    case "slice":
      return pattern.elems.flatMap(bindingModes);
    case "struct":
      return pattern.fields.flatMap((field) => bindingModes(field.pat));
    case "ref":
      return bindingModes(pattern.inner);
    case "or":
      return pattern.alts.flatMap(bindingModes);
    case "wildcard":
    case "rest":
    case "const":
    case "text":
    case "range":
    case "path":
      return [];
    default:
      return unreachable(pattern, "pattern");
  }
}
