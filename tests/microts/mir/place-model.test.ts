// `placesOverlap` against a model: a place names a path of parts once its index and
// instance locals have values, and two places share storage when some values make one
// path a prefix of the other or send both into the payloads of two variants. Every
// operand has a local of its own, so the model is exact in both directions.

import { beforeAll, expect, test } from "bun:test";
import { base, type FnBuilder, MirBuilder, op, proj } from "../../../microts/compiler/mir/builder.ts";
import type { Operand, Place, Projection } from "../../../microts/compiler/mir/nodes.ts";
import { placesOverlap, project } from "../../../microts/compiler/mir/place.ts";
import { printPlace } from "../../../microts/compiler/mir/print.ts";
import type { CellId, TyId, UnitId } from "../../../microts/compiler/support/ids.ts";
import { TypeInterner } from "../../../microts/compiler/types/interner.ts";
import { Choices } from "./random-body.ts";
import { field, variant } from "../types/helpers.ts";

const t = new TypeInterner();
const b = new MirBuilder(t, "solid");
const c = new Choices(29);
let f: FnBuilder;
let roots: readonly (() => Place)[];

beforeAll(() => {
  const members = [variant(t, "a", field("x", t.i32), field("y", t.i32)), variant(t, "b", field("x", t.i32))];
  for (const [i, { shape }] of members.entries()) b.addStructOf(shape, `Member${i}`);
  const union = b.addUnion({ def: t.internUnion("kind", members), name: "U", variantNames: ["A", "B"] });
  const pair = t.tuple([t.option(union), t.array(t.option(t.i32))]);
  const px = b.addNewtype({ def: t.internNewtype("Px", t.i32, "px"), name: "Px" });
  const fields = ["a", "b"].map((name, i) => ({ name, ty: i === 0 ? pair : px, boxed: false }));
  const sum = t.sum(b.addSum("S", "task-state", [{ name: "P", fields }, { name: "Q", fields }]));
  const state = b.addStructOf(t.internShape([field("one", t.fixed(sum, 2)), field("two", t.cap(t.array(pair), 4))]), "State");
  const units = ["row", "item"].map((name) => b.declareUnit({ name, kind: "row", lexical: null, storage: { kind: "arena" } }));
  const cells = units.flatMap((unit) => ["p", "q"].map((name) => ({ unit, cell: b.addCell({ name, unit, ty: state, kind: { kind: "plain" } }) })));
  const table = b.addStatic({ name: "table", ty: t.array(pair), value: { kind: "bytes", path: "t" } });
  f = b.fnBuilder(b.declareFn({ name: "f", role: "function", ret: t.unit }));
  const env = { interner: t, tables: b, locals: f.fn.locals };
  const local = f.newLocal("s", state);
  const data = units.map((unit) => ({ unit, local: f.newLocal("data", t.unitdata(unit), { binding: "mut" }) }));
  const cellOf = (wanted: UnitId): CellId => c.pick(cells.filter(({ unit }) => unit === wanted)).cell;
  const instance = (unit: UnitId) => atom(t.unitref(unit));
  roots = [
    () => f.local(local),
    () => f.static(table),
    () => {
      const { unit, cell } = c.pick(cells);
      return f.cell(cell, instance(unit), c.pick(["tracked", "untracked", "raw"]));
    },
    () => {
      const unit = c.pick(units);
      const whole = { base: base.cap(b.units.get(unit).cap), proj: [proj.unit(instance(unit))], ty: t.unitdata(unit) };
      return c.once(3) ? whole : project(env, whole, proj.cell(cellOf(unit)));
    },
    () => {
      const { unit, local } = c.pick(data);
      return c.once(3) ? f.local(local) : f.local(local, proj.cell(cellOf(unit)));
    },
  ];
});

/** A constant 0 or 1, or a local no other operand names. */
function atom(ty: TyId): Operand {
  return c.once(2) ? op.int(c.below(2), ty) : op.read(f.local(f.newLocal("i", ty)));
}

function randomPlace(): Place {
  let place = c.pick(roots)();
  while (!c.once(5)) {
    const step = stepFrom(place.ty);
    if (step === null) break;
    place = f.project(place, step);
  }
  return place;
}

function stepFrom(id: TyId): Projection | null {
  const ty = t.get(id);
  if (t.elementType(id) !== undefined) return proj.index(atom(t.usize));
  switch (ty.kind) {
    case "object": {
      const names = b.types.structs.get(ty.shape).fields.map(({ name }) => name);
      return proj.field(c.pick(names));
    }
    case "tuple":
      return proj.tupleField(c.below(ty.elems.length));
    case "union":
      return proj.variant(c.pick(["A", "B"]));
    case "sum":
      return proj.variantField(c.pick(["P", "Q"]), c.pick(["a", "b"]));
    case "option":
      return proj.some;
    case "newtype":
      return proj.inner;
    default:
      return null;
  }
}

/** One step down in the storage. An open part has a value no other operand decides. */
type Part = { readonly kind: "open" } | { readonly kind: "fixed" | "payload"; readonly name: string };

function pathOf({ base: from, proj: steps }: Place): readonly Part[] {
  const fixed = (name: string): Part => ({ kind: "fixed", name });
  const at = (operand: Operand): Part => (operand.kind === "const" && operand.value.kind === "int" ? fixed(`at ${operand.value.value}`) : { kind: "open" });
  const unitOf = (instance: Operand) => fixed(`unit type ${instance.kind === "const" ? instance.ty : instance.place.ty}`);
  const rest = steps.flatMap((step): readonly Part[] => {
    switch (step.kind) {
      case "index":
        return [at(step.index)];
      case "unit":
        return [unitOf(step.instance), at(step.instance)];
      case "cell":
        return [fixed(`cell ${step.cell}`)];
      case "field":
        return [fixed(step.name)];
      case "tupleField":
        return [fixed(String(step.index))];
      case "variant":
        return [{ kind: "payload", name: step.name }];
      case "variantField":
        return [{ kind: "payload", name: step.variant }, fixed(step.field)];
      default:
        return [fixed(step.kind)];
    }
  });
  switch (from.kind) {
    case "local":
      return [fixed(`local ${from.local}`), ...rest];
    case "static":
      return [fixed("static"), ...rest];
    case "cell":
      return [fixed("state"), unitOf(from.instance), at(from.instance), fixed(`cell ${from.cell}`), ...rest];
    case "cap":
      return [fixed("state"), ...rest];
  }
}

function canMeet(x: readonly Part[], y: readonly Part[]): boolean {
  for (const [i, left] of x.entries()) {
    const right = y[i];
    if (right === undefined) return true;
    if (left.kind === "open" || right.kind === "open" || left.name === right.name) continue;
    return left.kind === "payload";
  }
  return true;
}

test("two places overlap exactly when some values of their operands make them share storage", () => {
  let shared = 0;
  const rounds = 20_000;
  for (let round = 0; round < rounds; round++) {
    const [x, y] = [randomPlace(), randomPlace()];
    const expected = canMeet(pathOf(x), pathOf(y));
    if (expected) shared++;
    if (placesOverlap(x, y) === expected && placesOverlap(y, x) === expected) continue;
    throw new Error(`${printPlace(x, b, t)} and ${printPlace(y, b, t)} ${expected ? "share" : "do not share"} storage`);
  }
  // Both answers are frequent: neither direction is tested on a handful of pairs.
  expect(shared).toBeGreaterThan(rounds / 20);
  expect(shared).toBeLessThan(rounds / 2);
});
