// The copy and the comparison of the content of a link. Where the values of a type have
// their next one at a place of a known position, both follow it in a loop, and a copy of one
// value leaves that place hollow; otherwise the traits of the type recurse. The links and
// the nests check the stack where a recursion enters them.

import { bug, unreachable } from "../../support/assert.ts";
import type { TyId } from "../../support/ids.ts";
import { expectKind } from "../../types/ty.ts";
import type { AssocItem, Expr, Item } from "./ast.ts";
import { arm, binary, block, call, init, letMut, lit, match, method, pat, path, pathOf, ref, refMut, stmt, structLit, tuple, ty as rust } from "./build.ts";
import { fn, fnParam, implTrait, self } from "./build-item.ts";
import { hollowValue, tupleValue } from "./emit-const.ts";
import type { EmitContext } from "./emit-context.ts";
import { linksName, nominalName, valueType, variantPath, wrapped } from "./emit-types.ts";
import { type FieldStorage, isChain, type LinkGroup, partWithNext, type PlaceTree, type PlaceType } from "./link-groups.ts";
import { lend, lentPart, nextPlace, ownField, type Part, somePart, stored, structPart, Variables } from "./link-parts.ts";
import { RUNTIME } from "./runtime-abi.ts";

const LINKS = RUNTIME.links;

export function walkItems(cx: EmitContext, group: LinkGroup): readonly Item[] {
  return new WalkItems(cx, group).items();
}

/** A content whose copy and comparison are loops. */
interface ChainOf {
  readonly place: PlaceType;
  readonly tree: PlaceTree;
}

class WalkItems {
  private readonly name: string;

  constructor(
    private readonly cx: EmitContext,
    private readonly group: LinkGroup,
  ) {
    this.name = linksName(cx, group);
  }

  items(): readonly Item[] {
    const { cx, group } = this;
    const { links } = cx.links.contents(group);
    const copied = links.filter((content) => cx.needs.has("clone", content));
    const compared = links.filter((content) => cx.needs.has("eq", content));
    const placesOf = (contents: readonly TyId[]) => new Set(contents.flatMap((content) => this.chain(content)?.place ?? []));
    const [copiedPlaces, comparedPlaces] = [placesOf(copied), placesOf(compared)];
    return [
      ...copied.map((content) => this.copies(content)),
      ...compared.map((content) => this.compares(content)),
      ...[...new Set([...copiedPlaces, ...comparedPlaces])].map((place) => this.ofPlace("Chain", place, [this.peek(place)])),
      ...[...copiedPlaces].map((place) => this.ofPlace("CopyChain", place, [this.shellFn(place)])),
      ...[...comparedPlaces].map((place) => this.ofPlace("CompareChain", place, [this.alikeFn(place)])),
    ];
  }

  private chain(content: TyId): ChainOf | null {
    const { cx, group } = this;
    const place = cx.links.placeWith(group, content);
    const tree = cx.links.tree(group, content);
    return place !== null && tree !== null && isChain(tree, place) ? { place, tree } : null;
  }

  private ofPlace(trait: string, place: PlaceType, items: readonly AssocItem[]): Item {
    return implTrait(pathOf(`${LINKS}::${trait}`, [rust.path(this.name)]), valueType(this.cx, place.ty), items);
  }

  // ---------------------------------------------------------------- the content of a link

  private copies(content: TyId): Item {
    const { cx } = this;
    const type = valueType(cx, content);
    const chain = this.chain(content);
    const value = lentPart("value");
    const body = chain === null
      ? block([], method(value.base, "clone"))
      : block(
          [
            letMut("copy", this.shell(chain.tree, chain.place, content, value, new Variables())),
            stmt(this.along("copy_chain", chain.place, nextPlace(cx, chain.tree, chain.place, value, ref), nextPlace(cx, chain.tree, chain.place, { base: path("copy"), place: path("copy"), isRef: false }, refMut))),
          ],
          path("copy"),
        );
    return implTrait(pathOf(`${LINKS}::Copies`, [type]), rust.path(this.name), [fn("copy", [fnParam("value", rust.ref(type))], body, { ret: type })]);
  }

  private compares(content: TyId): Item {
    const { cx } = this;
    const type = valueType(cx, content);
    const chain = this.chain(content);
    const [a, b] = [lentPart("a"), lentPart("b")];
    const equal = chain === null
      ? call(RUNTIME.equals, a.base, b.base)
      : and(
          this.alike(chain.tree, chain.place, content, a, b, new Variables()),
          this.along("equal_chains", chain.place, nextPlace(cx, chain.tree, chain.place, a, ref), nextPlace(cx, chain.tree, chain.place, b, ref)),
        );
    return implTrait(pathOf(`${LINKS}::Compares`, [type]), rust.path(this.name), [fn("equal", [fnParam("a", rust.ref(type)), fnParam("b", rust.ref(type))], block([], equal), { ret: rust.bool })]);
  }

  private along(loop: string, place: PlaceType, from: Expr, to: Expr): Expr {
    return call(path(`${LINKS}::${loop}`, [valueType(this.cx, place.ty), rust.self]), from, to);
  }

  // ---------------------------------------------------------------- the place a loop follows

  private inside(place: PlaceType): PlaceTree {
    return this.cx.links.inside(this.group, place) ?? bug("a place of a chain without a next one");
  }

  private peek(place: PlaceType): AssocItem {
    return fn("peek", [], block([], nextPlace(this.cx, this.inside(place), place, lentPart("self"), ref)), { self: self.ref, ret: rust.option(rust.ref(rust.self)) });
  }

  private shellFn(place: PlaceType): AssocItem {
    const shell = this.shell(this.inside(place), place, place.ty, lentPart("self"), new Variables());
    return fn("shell", [], block([], shell), { self: self.ref, ret: rust.self });
  }

  private alikeFn(place: PlaceType): AssocItem {
    const alike = this.alike(this.inside(place), place, place.ty, lentPart("self"), lentPart("other"), new Variables());
    return fn("alike", [fnParam("other", rust.ref(rust.self))], block([], alike), { self: self.ref, ret: rust.bool });
  }

  // ---------------------------------------------------------------- one value without its next one

  /** A copy of a part with a hollow value at the next place. `id` is the type of the part. */
  private shell(tree: PlaceTree | null, place: PlaceType, id: TyId, at: Part, names: Variables): Expr {
    const { cx } = this;
    if (tree === null) return this.copy(id, at);
    const ty = cx.types.get(id);
    switch (tree.kind) {
      case "place":
        return hollowValue(cx, place.ty) ?? bug("a place has a type without values");
      case "struct": {
        const next = partWithNext(tree.parts, place);
        const { fields } = cx.program.types.structs.get(tree.shape);
        return structLit(
          nominalName(cx, id),
          fields.map((each) => {
            const name = cx.names.field(tree.shape, each.name);
            if (next?.name !== each.name) return init(name, this.copyField(each.ty, cx.links.storage(id, each).kind, ownField(at, name)));
            return init(name, wrapped(next.storage, this.shell(next.tree, place, each.ty, structPart(cx, tree, next, at), names)));
          }),
        );
      }
      case "tuple": {
        const next = partWithNext(tree.parts, place);
        return tupleValue(cx, id, expectKind(ty, "tuple").elems.map((elem, i) => this.shell(next?.index === i ? next.tree : null, place, elem, ownField(at, i), names)));
      }
      case "newtype":
        return call(nominalName(cx, id), this.shell(tree.tree, place, cx.types.newtype(expectKind(ty, "newtype").def).base, ownField(at, 0), names));
      case "option": {
        const variable = names.next();
        const inner = this.shell(tree.tree, place, expectKind(ty, "option").inner, somePart(tree, variable), names);
        return match(lend(at, ref), [
          arm(pat.tupleStruct("Some", pat.bind(variable)), call("Some", tree.isLinked ? call(RUNTIME.newLink, inner) : inner)),
          arm(pat.path("None"), path("None")),
        ]);
      }
      case "union":
        return match(lend(at, ref), this.members(tree).map(({ path: target, member, tree: sub }) => {
          const variable = names.next();
          return arm(pat.tupleStruct(target, pat.bind(variable)), call(target, this.shell(sub, place, member, lentPart(variable), names)));
        }));
      case "sum":
      case "each":
        return bug("a chain through a part without a position", { pass: "emit-rust" });
      default:
        return unreachable(tree, "place tree");
    }
  }

  private copy(id: TyId, at: Part): Expr {
    return this.cx.copy(id) ? at.place : method(at.base, "clone");
  }

  /** A link and a nest are copied as they are. */
  private copyField(id: TyId, storage: FieldStorage["kind"], own: Part): Expr {
    return storage === "plain" ? this.copy(id, own) : method(own.base, "clone");
  }

  /** The parts are equal, whatever is at the next place. */
  private alike(tree: PlaceTree | null, place: PlaceType, id: TyId, a: Part, b: Part, names: Variables): Expr {
    const { cx } = this;
    if (tree === null) return call(RUNTIME.equals, lend(a, ref), lend(b, ref));
    const ty = cx.types.get(id);
    switch (tree.kind) {
      case "place":
        return lit.bool(true);
      case "struct": {
        const next = partWithNext(tree.parts, place);
        const others = cx.program.types.structs.get(tree.shape).fields.filter((each) => each.name !== next?.name).map((each) => {
          const name = cx.names.field(tree.shape, each.name);
          return call(RUNTIME.equals, lend(ownField(a, name), ref), lend(ownField(b, name), ref));
        });
        const field = cx.program.types.structs.get(tree.shape).fields.find((each) => each.name === next?.name);
        const last = next === null || field === undefined ? [] : [this.alike(next.tree, place, field.ty, structPart(cx, tree, next, a), structPart(cx, tree, next, b), names)];
        return and(...others, ...last);
      }
      case "tuple": {
        const next = partWithNext(tree.parts, place);
        return and(...expectKind(ty, "tuple").elems.map((elem, i) => this.alike(next?.index === i ? next.tree : null, place, elem, ownField(a, i), ownField(b, i), names)));
      }
      case "newtype":
        return this.alike(tree.tree, place, cx.types.newtype(expectKind(ty, "newtype").def).base, ownField(a, 0), ownField(b, 0), names);
      case "option": {
        const [left, right] = [names.next(), names.next()];
        const inner = this.alike(tree.tree, place, expectKind(ty, "option").inner, somePart(tree, left), somePart(tree, right), names);
        return match(tuple(lend(a, ref), lend(b, ref)), [
          arm(pat.tuple(pat.tupleStruct("Some", pat.bind(left)), pat.tupleStruct("Some", pat.bind(right))), inner),
          arm(pat.tuple(pat.path("None"), pat.path("None")), lit.bool(true)),
          arm(pat.wildcard, lit.bool(false)),
        ]);
      }
      case "union": {
        const members = this.members(tree);
        const same = members.map(({ path: target, member, tree: sub }) => {
          const [left, right] = [names.next(), names.next()];
          return arm(pat.tuple(pat.tupleStruct(target, pat.bind(left)), pat.tupleStruct(target, pat.bind(right))), this.alike(sub, place, member, lentPart(left), lentPart(right), names));
        });
        return match(tuple(lend(a, ref), lend(b, ref)), members.length > 1 ? [...same, arm(pat.wildcard, lit.bool(false))] : same);
      }
      case "sum":
      case "each":
        return bug("a chain through a part without a position", { pass: "emit-rust" });
      default:
        return unreachable(tree, "place tree");
    }
  }

  /** Every member of a union with its tree, null for one without places. */
  private members(tree: Extract<PlaceTree, { readonly kind: "union" }>): readonly { readonly path: string; readonly member: TyId; readonly tree: PlaceTree | null }[] {
    const { cx } = this;
    const { def } = expectKind(cx.types.get(tree.id), "union");
    const { variants } = cx.types.unionDef(def);
    return cx.program.types.unions.get(def).variantNames.map((name, i) => ({
      path: variantPath(cx, tree.id, name),
      member: cx.types.object(variants[i]?.shape ?? bug("a union has more variant names than members")),
      tree: tree.variants.find((variant) => variant.name === name)?.tree ?? null,
    }));
  }
}

/** `true` is left out. */
function and(...terms: readonly Expr[]): Expr {
  const open = terms.filter((term) => !(term.kind === "lit" && term.lit.kind === "bool" && term.lit.value));
  const [first = lit.bool(true), ...rest] = open;
  return rest.reduce((all, term) => binary(all, "&&", term), first);
}
