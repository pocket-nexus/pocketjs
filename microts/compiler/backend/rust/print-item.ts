import { assert, unreachable } from "../../support/assert.ts";
import type {
  AssocItem, Attr, FieldDef, FnItem, Item, ItemOf, Meta, RustFile, SelfParam, TupleFieldDef,
  UseTree, VariantData, Variant, Visibility,
} from "./ast.ts";
import { bracedLines, concat, type Doc, hardline, list, sequence } from "./doc.ts";
import { commentText, literalText } from "./literals.ts";
import { isPathSegment } from "./names.ts";
import { bodyDoc, exprDoc, macroDoc } from "./print-expr.ts";
import { patternNoAltDoc } from "./print-pattern.ts";
import {
  boundsDoc, genericParamsDoc, identText, lifetimeText, pathDoc, returnDoc, typeDoc, whereDoc,
} from "./print-type.ts";

/** Where an item stands: bodies and values may be absent in a trait only. */
type Owner = "module" | "impl" | "traitImpl" | "trait";

export function fileDoc(file: RustFile): Doc {
  const attrs = file.attrs.map((attr) => attrDoc(attr, "inner"));
  const head = attrs.length === 0 ? "" : concat(sequence(attrs), file.items.length === 0 ? "" : hardline);
  if (file.items.length === 0) return head;
  return concat(head, itemsDoc(file.items, "module"), hardline);
}

/** Items separated by blank lines, except runs of one-line items of the same kind. */
function itemsDoc(items: readonly Item[], owner: Owner): Doc {
  const parts: Doc[] = [];
  let previous: Item | null = null;
  for (const item of items) {
    if (previous !== null) parts.push(hardline, isRun(previous, item) ? "" : hardline);
    parts.push(itemDoc(item, owner));
    previous = item;
  }
  return sequence(parts);
}

function isRun(a: Item, b: Item): boolean {
  return a.kind === b.kind && isOneLiner(a) && isOneLiner(b) && b.attrs.length === 0;
}

function isOneLiner(item: Item): boolean {
  switch (item.kind) {
    case "use":
    case "externCrate":
    case "const":
    case "static":
    case "typeAlias":
      return true;
    case "mod":
      return item.items === null;
    case "fn":
    case "struct":
    case "enum":
    case "impl":
    case "trait":
    case "macroItem":
      return false;
    default:
      return unreachable(item, "item");
  }
}

export function itemDoc(item: Item, owner: Owner = "module"): Doc {
  assert(item.vis === "private" || acceptsVisibility(item, owner), `${item.kind} has no visibility of its own`);
  return concat(attrsDoc(item.attrs), visText(item.vis), itemBodyDoc(item, owner));
}

/** The members of a trait and of its impls are as visible as the trait. */
function acceptsVisibility(item: Item, owner: Owner): boolean {
  return item.kind !== "impl" && item.kind !== "macroItem" && owner !== "trait" && owner !== "traitImpl";
}

function itemBodyDoc(item: Item, owner: Owner): Doc {
  switch (item.kind) {
    case "use":
      return concat("use ", useTreeDoc(item.tree), ";");
    case "externCrate":
      return `extern crate ${identText(item.name)};`;
    case "mod":
      if (item.items === null) return `mod ${identText(item.name)};`;
      return concat(`mod ${identText(item.name)} `, memberBlock(item.items, "module"));
    case "struct":
      return structDoc(item);
    case "enum":
      return concat(
        `enum ${identText(item.name)}`,
        genericParamsDoc(item.generics),
        whereDoc(item.generics, "{"),
        bracedLines(item.variants.map((variant) => concat(variantDoc(variant), ","))),
      );
    case "impl": {
      const trait = item.trait === null ? "" : concat(pathDoc(item.trait, "type"), " for ");
      return concat(
        "impl",
        genericParamsDoc(item.generics),
        " ",
        trait,
        typeDoc(item.self),
        whereDoc(item.generics, "{"),
        memberBlock(item.items, item.trait === null ? "impl" : "traitImpl"),
      );
    }
    case "trait":
      return concat(
        `trait ${identText(item.name)}`,
        genericParamsDoc(item.generics),
        item.supers.length === 0 ? "" : concat(": ", boundsDoc(item.supers)),
        whereDoc(item.generics, "{"),
        memberBlock(item.items, "trait"),
      );
    case "fn":
      return fnDoc(item, owner);
    case "const": {
      assert(item.value !== null || owner === "trait", `const ${item.name} has no value`);
      const name = item.name === "_" ? "_" : identText(item.name);
      const value = item.value === null ? "" : concat(" = ", exprDoc(item.value));
      return concat(`const ${name}: `, typeDoc(item.ty), value, ";");
    }
    case "static":
      return concat(`static ${identText(item.name)}: `, typeDoc(item.ty), " = ", exprDoc(item.value), ";");
    case "typeAlias": {
      assert(item.ty !== null || owner === "trait", `type ${item.name} has no definition`);
      assert(item.bounds.length === 0 || owner === "trait", `type ${item.name} has bounds outside a trait`);
      const definition = item.ty === null ? "" : concat(" = ", typeDoc(item.ty));
      const where = whereDoc(item.generics, ";");
      return concat(
        `type ${identText(item.name)}`,
        genericParamsDoc(item.generics),
        item.bounds.length === 0 ? "" : concat(": ", boundsDoc(item.bounds)),
        // The clause comes before the `=` of a module's alias and after an associated type.
        ...(owner === "module" ? [where, definition] : [definition, where]),
        ";",
      );
    }
    case "macroItem":
      return concat(macroDoc(item.call), item.call.delimiter === "brace" ? "" : ";");
    default:
      return unreachable(item, "item");
  }
}

function memberBlock(items: readonly Item[] | readonly AssocItem[], owner: Owner): Doc {
  return items.length === 0 ? "{}" : bracedLines([itemsDoc(items, owner)]);
}

// ---------------------------------------------------------------- attributes and visibility

function attrsDoc(attrs: readonly Attr[]): Doc {
  return sequence(attrs.map((attr) => attrDoc(attr, "outer")));
}

/** The attribute and the line break after it. */
function attrDoc(attr: Attr, style: "inner" | "outer"): Doc {
  switch (attr.kind) {
    case "meta":
      return concat(style === "inner" ? "#![" : "#[", metaDoc(attr.meta), "]", hardline);
    case "doc": {
      const marker = style === "inner" ? "//!" : "///";
      const lines = attr.text.split("\n").map((text) => (text === "" ? marker : `${marker} ${commentText(text)}`));
      return sequence(lines.flatMap((text) => [text, hardline]));
    }
    default:
      return unreachable(attr, "attribute");
  }
}

function metaDoc(meta: Meta): Doc {
  switch (meta.kind) {
    case "word":
      return pathDoc(meta.path, "value");
    case "list":
      return concat(pathDoc(meta.path, "value"), list("(", meta.items.map(metaDoc), ")"));
    case "value":
      return concat(pathDoc(meta.path, "value"), " = ", literalText(meta.value));
    case "lit":
      return literalText(meta.value);
    default:
      return unreachable(meta, "attribute argument");
  }
}

function visText(vis: Visibility): string {
  switch (vis) {
    case "private":
      return "";
    case "pub":
      return "pub ";
    case "crate":
      return "pub(crate) ";
    case "super":
      return "pub(super) ";
    default:
      return unreachable(vis, "visibility");
  }
}

// ---------------------------------------------------------------- item parts

function useTreeDoc(tree: UseTree): Doc {
  switch (tree.kind) {
    case "path": {
      assert(tree.path.length > 0, "a use path has a segment");
      const alias = tree.alias === null ? "" : ` as ${tree.alias === "_" ? "_" : identText(tree.alias)}`;
      return usePathText(tree.path) + alias;
    }
    case "glob":
      return tree.path.length === 0 ? "*" : `${usePathText(tree.path)}::*`;
    case "group": {
      const prefix = tree.path.length === 0 ? "" : `${usePathText(tree.path)}::`;
      return list(`${prefix}{`, tree.items.map(useTreeDoc), "}");
    }
    default:
      return unreachable(tree, "use tree");
  }
}

function usePathText(path: readonly string[]): string {
  for (const segment of path) assert(isPathSegment(segment), `not a path segment: ${segment}`);
  return path.join("::");
}

function structDoc(item: ItemOf<"struct">): Doc {
  const head = concat(`struct ${identText(item.name)}`, genericParamsDoc(item.generics));
  const { data } = item;
  switch (data.kind) {
    case "unit":
      return concat(head, whereDoc(item.generics, ";"), ";");
    case "tuple":
      return concat(head, list("(", data.fields.map(tupleFieldDoc), ")"), whereDoc(item.generics, ";"), ";");
    case "named":
      return concat(
        head,
        whereDoc(item.generics, "{"),
        bracedLines(data.fields.map((field) => concat(fieldDoc(field), ","))),
      );
    default:
      return unreachable(data, "struct body");
  }
}

function variantDoc(variant: Variant): Doc {
  return concat(
    attrsDoc(variant.attrs),
    identText(variant.name),
    variantDataDoc(variant.data),
    variant.discriminant === null ? "" : concat(" = ", exprDoc(variant.discriminant)),
  );
}

function variantDataDoc(data: VariantData): Doc {
  switch (data.kind) {
    case "unit":
      return "";
    case "tuple":
      assertNoVisibility(data.fields);
      return list("(", data.fields.map(tupleFieldDoc), ")");
    case "named":
      assertNoVisibility(data.fields);
      return concat(" ", list("{", data.fields.map(fieldDoc), "}", { padded: true }));
    default:
      return unreachable(data, "variant data");
  }
}

/** The fields of a variant are as visible as the enum. */
function assertNoVisibility(fields: readonly (FieldDef | TupleFieldDef)[]): void {
  for (const { vis } of fields) assert(vis === "private", "a field of an enum variant has no visibility of its own");
}

function fieldDoc(field: FieldDef): Doc {
  return concat(attrsDoc(field.attrs), visText(field.vis), identText(field.name), ": ", typeDoc(field.ty));
}

function tupleFieldDoc(field: TupleFieldDef): Doc {
  return concat(attrsDoc(field.attrs), visText(field.vis), typeDoc(field.ty));
}

function fnDoc(item: FnItem, owner: Owner): Doc {
  assert(item.body !== null || owner === "trait", `fn ${item.name} has no body`);
  assert(item.self === null || owner !== "module", `fn ${item.name} takes self outside an impl or trait`);
  const params = item.params.map(({ pat, ty }) => concat(patternNoAltDoc(pat), ": ", typeDoc(ty)));
  return concat(
    `${item.isConst ? "const " : ""}fn ${identText(item.name)}`,
    genericParamsDoc(item.generics),
    list("(", item.self === null ? params : [selfParamText(item.self), ...params], ")"),
    returnDoc(item.ret),
    item.body === null
      ? concat(whereDoc(item.generics, ";"), ";")
      : concat(whereDoc(item.generics, "{"), bodyDoc(item.body)),
  );
}

function selfParamText(self: SelfParam): string {
  switch (self.kind) {
    case "value":
      return self.mutable ? "mut self" : "self";
    case "ref": {
      const lifetime = self.lifetime === null ? "" : `${lifetimeText(self.lifetime)} `;
      return `&${lifetime}${self.mutable ? "mut " : ""}self`;
    }
    default:
      return unreachable(self, "self parameter");
  }
}
