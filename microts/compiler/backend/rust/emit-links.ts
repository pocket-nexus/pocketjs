// The generated part of the loops over values that hold themselves: for each group of types
// a struct with one list per type of place, and the traits of `link.rs` of the runtime
// crate, which has the loops and describes them.

import { bug, unreachable } from "../../support/assert.ts";
import type { TyId } from "../../support/ids.ts";
import type { AssocItem, Expr, Item, Stmt, Type } from "./ast.ts";
import { binary, block, call, closure, field, forLoop, ifElse, init, letCond, lit, match, arm, method, not, pat, path, pathOf, refMut, ret, stmt, structLit, ty as rust } from "./build.ts";
import { data, doc, fieldDef, fn, fnParam, implTrait, self, struct } from "./build-item.ts";
import { hollowValue } from "./emit-const.ts";
import type { EmitContext } from "./emit-context.ts";
import { walkItems } from "./emit-link-walks.ts";
import { linksName, nominalName, valueType } from "./emit-types.ts";
import { canLack, isCertain, type LinkGroup, type PlaceTree, type PlaceType, placesIn } from "./link-groups.ts";
import { byVariant, lend, lentPart, nextPlace, ownField, type Part, partsOf, searched, somePart, Variables } from "./link-parts.ts";
import { Returns } from "./link-returns.ts";
import { RUNTIME } from "./runtime-abi.ts";

const LISTS = path("lists");
const SELF = path("self");
const VALUE = "value";
const LINKS = RUNTIME.links;

/** The struct of the lists of a group and what is implemented for it and for its places. */
export function linkItems(cx: EmitContext, group: LinkGroup): readonly Item[] {
  return [...new GroupItems(cx, group).items(), ...walkItems(cx, group)];
}

class GroupItems {
  private readonly name: string;
  private readonly self: Type;
  private readonly lists: ReadonlyMap<PlaceType, string>;
  /** What the release does with a value that has no place of its own type. */
  private readonly returns: Returns;

  constructor(
    private readonly cx: EmitContext,
    private readonly group: LinkGroup,
  ) {
    const { places } = group;
    this.name = linksName(cx, group);
    this.self = rust.path(this.name);
    this.lists = new Map(places.map((place, i) => [place, places.length === 1 ? "list" : `list_${i + 1}`]));
    this.returns = new Returns(places, (place) => cx.links.inside(group, place));
  }

  items(): readonly Item[] {
    const { links, nests } = this.cx.links.contents(this.group);
    return [
      this.struct(),
      implTrait(`${LINKS}::Lists`, this.self, [this.newLists(), this.advance()]),
      ...[...links, ...nests].map((content) => this.holds(content)),
      ...this.group.places.map((place) => this.place(place)),
      ...this.returns.leads().map(([from, to]) => this.leads(from, to)),
    ];
  }

  private placeType(place: PlaceType): Type {
    return valueType(this.cx, place.ty);
  }

  /** A value that holds nothing of the group. */
  private hollow(ty: TyId): Expr {
    return hollowValue(this.cx, ty) ?? bug("a place has a type without values", { pass: "emit-rust" });
  }

  // ---------------------------------------------------------------- the lists

  private struct(): Item {
    const fields = [...this.lists].map(([place, name]) => fieldDef(name, rust.option(this.placeType(place))));
    const owners = [...this.group.owners].map((owner) => `\`${nominalName(this.cx, owner)}\``);
    return struct(this.name, data.named(fields), { vis: "pub", attrs: [doc(`What a release of ${owners.join(", ")} has still to visit.`)] });
  }

  private newLists(): AssocItem {
    const lists = [...this.lists.values()].map((name) => init(name, path("None")));
    return fn("new", [], block([], structLit("Self", lists)), { ret: rust.self });
  }

  private advance(): AssocItem {
    const turns = [...this.lists.keys()].map((place) => call(path(`${LINKS}::advance`, [this.placeType(place), rust.self]), SELF));
    return fn("advance", [], block([], any(turns)), { self: self.refMut, ret: rust.bool });
  }

  // ---------------------------------------------------------------- the contents and the places

  private holds(content: TyId): Item {
    const { cx, group } = this;
    const type = valueType(cx, content);
    const params = [fnParam(VALUE, rust.refMut(type)), fnParam("lists", rust.refMut(rust.self))];
    return implTrait(pathOf(`${LINKS}::Holds`, [type]), this.self, [
      fn("hollow", [], block([], this.hollow(content)), { ret: type }),
      fn("open", params, block(this.drains(cx.links.tree(group, content), lentPart(VALUE)))),
    ]);
  }

  private place(place: PlaceType): Item {
    const tree = this.cx.links.inside(this.group, place);
    const lists = fnParam("lists", rust.refMut(this.self));
    const own = lentPart("self");
    const list = this.lists.get(place) ?? bug("a place without a list");
    const option = { self: self.refMut, ret: rust.option(rust.refMut(rust.self)) };
    const items: AssocItem[] = [
      fn("hollow", [], block([], this.hollow(place.ty)), { ret: rust.self }),
      fn("own", [], block([], nextPlace(this.cx, tree, place, own, refMut)), option),
      fn("open", [lists], block(this.drains(tree, own)), { self: self.refMut }),
      fn("list", [lists], block([], refMut(field(LISTS, list))), { ret: rust.refMut(rust.option(rust.self)) }),
    ];
    if (this.returns.comesBack(place)) {
      // To ask first ends the loan of a place that is not there.
      const trait = pathOf(`${LINKS}::Place`, [this.self]);
      const found = call(path({ ...trait, segments: [...trait.segments, { name: "own", args: null }] }), SELF);
      const isHere = tree === null || !placesIn(tree).has(place) ? [] : [stmt(ifElse(method(found, "is_some"), block([stmt(ret(found))])))];
      items.push(fn("next", [], block(isHere, this.slotIn(tree, place, own)), option));
    }
    if (tree !== null && canLack(tree, place)) {
      const rest = this.returns.isBounded(place) ? method(SELF, "open", LISTS) : call(`${LINKS}::nested`, SELF, LISTS);
      items.push(fn("rest", [lists], block([stmt(rest)]), { self: self.refMut }));
    }
    return implTrait(pathOf(`${LINKS}::Place`, [this.self]), this.placeType(place), items);
  }

  /** The way from the values of a place to one of the type `to`. */
  private leads(from: PlaceType, to: PlaceType): Item {
    const tree = this.cx.links.inside(this.group, from);
    const slot = fn("slot", [], block([], this.slotIn(tree, to, lentPart("self"), from)), { self: self.refMut, ret: rust.option(rust.refMut(this.placeType(to))) });
    return implTrait(pathOf(`${LINKS}::Leads`, [this.placeType(to), this.self]), this.placeType(from), [slot]);
  }

  /** The first place of the type `to` in a value, or behind the places that are next to it on the way there. */
  private slotIn(tree: PlaceTree | null, to: PlaceType, at: Part, from = to): Expr {
    const next = this.returns.wayTo(from, to);
    return searched(
      this.cx,
      tree,
      {
        places: next,
        found: (place, lent) => (place === to ? call("Some", lent) : call(path(`${LINKS}::through`, [this.placeType(place), this.placeType(to), this.self]), lent)),
        isCertain: (part) => next.has(to) && isCertain(part, to),
      },
      at,
      refMut,
    );
  }

  // ---------------------------------------------------------------- walks over a place tree

  /** Statements that drain every place of a part. */
  private drains(tree: PlaceTree | null, at: Part, names = new Variables()): readonly Stmt[] {
    if (tree === null) return [];
    const { cx } = this;
    switch (tree.kind) {
      case "place":
        return [stmt(call(`${LINKS}::drain`, lend(at, refMut), LISTS))];
      case "struct":
      case "tuple":
        return partsOf(cx, tree, at).flatMap((part) => this.drains(part.tree, part.at, names));
      case "newtype":
        return this.drains(tree.tree, ownField(at, 0), names);
      case "option": {
        const variable = names.next();
        return [stmt(ifElse(letCond(pat.tupleStruct("Some", pat.bind(variable)), lend(at, refMut)), block(this.drains(tree.tree, somePart(tree, variable), names))))];
      }
      case "union":
      case "sum":
        return [stmt(byVariant(cx, tree, at, { by: refMut, names, otherwise: block([]) }, (parts) => block(parts.flatMap((part) => this.drains(part.tree, part.at, names)))))];
      case "each": {
        const variable = names.next();
        return [stmt(forLoop(pat.bind(variable), method(at.base, "iter_mut"), block(this.drains(tree.tree, lentPart(variable), names))))];
      }
      default:
        return unreachable(tree, "place tree");
    }
  }
}

function any(terms: readonly Expr[]): Expr {
  const [first = lit.bool(false), ...rest] = terms;
  return rest.reduce((all, term) => binary(all, "||", term), first);
}
