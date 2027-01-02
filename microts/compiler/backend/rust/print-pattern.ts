import { assert, bug, unreachable } from "../../support/assert.ts";
import type { FieldPattern, Pattern } from "./ast.ts";
import { concat, type Doc, group, join, line, list, nest } from "./doc.ts";
import { exprDoc } from "./print-expr.ts";
import { identText, pathDoc } from "./print-type.ts";

/**
 * A pattern where Rust's grammar allows a top-level `|`: match arms, `if let`, `for`, and
 * the elements of tuple, struct and slice patterns.
 */
export function patternDoc(pat: Pattern): Doc {
  switch (pat.kind) {
    case "wildcard":
      return "_";
    case "rest":
      return "..";
    case "ident": {
      const mode = `${pat.byRef ? "ref " : ""}${pat.mutable ? "mut " : ""}`;
      const name = mode + identText(pat.name);
      return pat.sub === null ? name : concat(name, " @ ", patternNoAltDoc(pat.sub));
    }
    case "const":
      return exprDoc(pat.value);
    case "text":
      return bug("the pattern of a text reaches the printer without its form in Rust", { pass: "emit-rust" });
    case "range": {
      assert(pat.lo !== null || pat.hi !== null, "a range pattern has a bound");
      assert(!pat.inclusive || pat.hi !== null, "an inclusive range has an upper bound");
      const lo = pat.lo === null ? "" : exprDoc(pat.lo);
      const hi = pat.hi === null ? "" : exprDoc(pat.hi);
      return concat(lo, pat.inclusive ? "..=" : "..", hi);
    }
    case "path":
      return pathDoc(pat.path, "value");
    case "tupleStruct":
      return concat(pathDoc(pat.path, "value"), list("(", pat.elems.map(patternDoc), ")"));
    case "struct": {
      const fields = pat.fields.map(fieldPatternDoc);
      const items = pat.rest ? [...fields, ".."] : fields;
      return concat(pathDoc(pat.path, "value"), " ", list("{", items, "}", { padded: true, trailingComma: !pat.rest }));
    }
    case "tuple": {
      const only = pat.elems[0];
      if (only !== undefined && pat.elems.length === 1 && only.kind !== "rest") {
        return concat("(", patternDoc(only), ",)");
      }
      return list("(", pat.elems.map(patternDoc), ")");
    }
    case "slice":
      return list("[", pat.elems.map(sliceElemDoc), "]");
    case "ref":
      return concat(pat.mutable ? "&mut " : "&", referentDoc(pat));
    case "or":
      assert(pat.alts.length > 0, "an or-pattern has an alternative");
      // An alternative is itself an or-pattern only through needless nesting.
      return group(nest(join(pat.alts.map(patternNoAltDoc), concat(line, "| "))));
    default:
      return unreachable(pat, "pattern");
  }
}

/** A pattern where a top-level `|` needs parentheses: `let`, parameters, after `@`. */
export function patternNoAltDoc(pat: Pattern): Doc {
  return pat.kind === "or" ? parens(patternDoc(pat)) : patternDoc(pat);
}

/** `&1..=5` and `&a | b` are not references to the whole; `&mut x` is not `&(mut x)`. */
function referentDoc(pat: Extract<Pattern, { kind: "ref" }>): Doc {
  const { inner } = pat;
  const mutableBinding = !pat.mutable && inner.kind === "ident" && inner.mutable && !inner.byRef;
  const ambiguous = inner.kind === "or" || inner.kind === "range" || mutableBinding;
  return ambiguous ? parens(patternDoc(inner)) : patternDoc(inner);
}

/** `[1.., x]` and `[n @ 1.., x]` are rejected because `..` also means the rest of the slice. */
function sliceElemDoc(pat: Pattern): Doc {
  if (isOpenRange(pat)) return parens(patternDoc(pat));
  if (pat.kind === "ident" && pat.sub !== null && isOpenRange(pat.sub)) {
    return concat(patternDoc({ ...pat, sub: null }), " @ ", parens(patternDoc(pat.sub)));
  }
  return patternDoc(pat);
}

function isOpenRange(pat: Pattern): boolean {
  return pat.kind === "range" && (pat.lo === null || pat.hi === null);
}

function fieldPatternDoc(field: FieldPattern): Doc {
  const { name, pat } = field;
  if (pat.kind === "ident" && pat.name === name && pat.sub === null) return patternDoc(pat);
  return concat(identText(name), ": ", patternDoc(pat));
}

function parens(doc: Doc): Doc {
  return concat("(", doc, ")");
}
