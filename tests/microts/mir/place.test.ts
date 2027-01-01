import { beforeEach, describe, expect, test } from "bun:test";
import { base, type FnBuilder, MirBuilder, op, proj } from "../../../microts/compiler/mir/builder.ts";
import type { Operand, Place, PlaceBase, Projection } from "../../../microts/compiler/mir/nodes.ts";
import { makePlace, type PlaceEnv, placesOverlap, placeType, project, typePlace } from "../../../microts/compiler/mir/place.ts";
import { printPlace } from "../../../microts/compiler/mir/print.ts";
import { CompilerBug } from "../../../microts/compiler/support/assert.ts";
import type { CellId, MirLocalId, StaticId, TyId, UnitId } from "../../../microts/compiler/support/ids.ts";
import { TypeInterner } from "../../../microts/compiler/types/interner.ts";
import { random } from "../support/random.ts";
import { field, optional, variant } from "../types/helpers.ts";

let t: TypeInterner;
let b: MirBuilder;
let f: FnBuilder;
let env: PlaceEnv;
let point: TyId;
let row: UnitId;
let other: UnitId;
let label: CellId;
let size: CellId;
let foreign: CellId;
let table: StaticId;

beforeEach(() => {
  t = new TypeInterner();
  b = new MirBuilder(t, "solid");
  point = b.addStructOf(t.internShape([field("x", t.i32), field("y", t.i32), optional("note", t.str)]), "Point");
  const unit = (name: string) => b.declareUnit({ name, kind: "row", parent: null, storage: { kind: "arena" } });
  row = unit("row");
  other = unit("other");
  const plain = { kind: "plain" } as const;
  label = b.addCell({ name: "label", unit: row, ty: t.array(point), kind: plain });
  size = b.addCell({ name: "size", unit: row, ty: t.i32, kind: plain });
  foreign = b.addCell({ name: "foreign", unit: other, ty: t.i32, kind: plain });
  table = b.addStatic({ name: "table", ty: t.fixed(t.f64, 4), value: { kind: "bytes", path: "t" } });
  f = b.fnBuilder(b.declareFn({ name: "f", role: "function", ret: t.unit }));
  env = { interner: t, tables: b, locals: f.fn.locals };
});

const at = (n: number): Projection => proj.index(op.int(n, t.usize));
const local = (ty: TyId): MirLocalId => f.newLocal("v", ty);
const failure = (from: PlaceBase, ...steps: Projection[]): string => {
  const result = typePlace(env, from, steps);
  return result.ok ? "no failure" : result.message;
};

describe("placeType", () => {
  test("struct fields have the type of the stored value", () => {
    const p = base.local(local(point));
    expect(placeType(env, p, [proj.field("x")])).toBe(t.i32);
    expect(placeType(env, p, [proj.field("note")])).toBe(t.option(t.str));
    expect(placeType(env, p, [proj.field("note"), proj.some])).toBe(t.str);
  });

  test("elements of arrays, fixed arrays, capacity buffers and tuples", () => {
    expect(placeType(env, base.local(local(t.array(point))), [at(0), proj.field("y")])).toBe(t.i32);
    expect(placeType(env, base.static(table), [at(0)])).toBe(t.f64);
    expect(placeType(env, base.local(local(t.cap(t.array(t.u8), 16))), [at(0)])).toBe(t.u8);
    expect(placeType(env, base.local(local(t.tuple([t.i32, t.str]))), [proj.tupleField(1)])).toBe(t.str);
  });

  test("variants of unions are structs, variants of sums have fields", () => {
    const circle = variant(t, "circle", field("radius", t.f64));
    const ring = variant(t, "ring", field("width", t.f32));
    b.addStructOf(circle.shape, "Circle");
    const union = b.addUnion({ def: t.internUnion("kind", [circle, ring]), name: "Shape", variantNames: ["Circle", "Ring"] });
    const shape = base.local(local(union));
    expect(placeType(env, shape, [proj.variant("Ring")])).toBe(t.object(ring.shape));
    expect(placeType(env, shape, [proj.variant("Circle"), proj.field("radius")])).toBe(t.f64);

    const sum = t.sum(b.addSum("Fn", "closure-set", [{ name: "add", fields: [{ name: "by", ty: t.i32 }] }]));
    const callee = base.local(local(sum));
    expect(placeType(env, callee, [proj.variant("add"), proj.field("by")])).toBe(t.i32);
    expect(failure(callee, proj.variant("add"))).toContain("cannot end at");
    expect(failure(callee, proj.variant("sub"))).toContain('no variant "sub"');
    expect(failure(callee, proj.field("by"))).toContain('does not apply to a value of kind "sum"');
  });

  test("the inside of a newtype", () => {
    const px = b.addNewtype({ def: t.internNewtype("Px", t.f32, "px"), name: "Px" });
    expect(placeType(env, base.local(local(px)), [proj.inner])).toBe(t.f32);
  });

  test("cells through their base and through the capability of their unit", () => {
    const instance = op.read(f.local(local(t.unitref(row))));
    const through = base.cap(b.units.get(row).cap);
    expect(placeType(env, base.cell(label, instance), [at(0), proj.field("x")])).toBe(t.i32);
    expect(placeType(env, through, [proj.unit(instance), proj.cell(size)])).toBe(t.i32);
    expect(f.stored(size, instance)).toEqual(makePlace(env, through, [proj.unit(instance), proj.cell(size)]));
    expect(failure(through)).toContain("cannot end at");
    expect(failure(through, proj.unit(instance))).toContain("cannot end at");
    expect(failure(through, proj.cell(size))).toContain("does not apply to a capability");
    expect(failure(through, proj.unit(instance), proj.cell(foreign))).toContain("belongs to another unit");
    const wrong = op.read(f.local(local(t.unitref(other))));
    expect(failure(through, proj.unit(wrong), proj.cell(size))).toContain("not a reference of the capability's unit");
  });

  test("a projection that does not apply", () => {
    const p = base.local(local(point));
    expect(failure(p, proj.field("z"))).toBe('the struct "Point" has no field "z"');
    expect(failure(p, proj.some)).toBe('"some" does not apply to a value of kind "object"');
    expect(failure(p, at(0))).toBe('"index" does not apply to a value of kind "object"');
    expect(failure(base.static(table), proj.index(op.float(1, t.f64)))).toBe('an index has an integer type, not "float"');
    expect(failure(base.local(local(t.tuple([]))), proj.tupleField(0))).toBe("a tuple has no element 0");
    expect(() => placeType(env, p, [proj.inner])).toThrow(CompilerBug);
  });

  test("project appends without changing the place", () => {
    const points = f.local(local(t.array(point)));
    const x = project(env, points, at(1), proj.field("x"));
    expect(x.ty).toBe(t.i32);
    expect(x.proj).toHaveLength(2);
    expect(points.proj).toHaveLength(0);
  });
});

describe("placesOverlap", () => {
  const overlap = (a: Place, z: Place): boolean => {
    const result = placesOverlap(a, z);
    expect(placesOverlap(z, a)).toBe(result);
    return result;
  };
  let v: MirLocalId;
  let i: Operand;
  let j: Operand;
  const points = (...steps: Projection[]) => f.local(v, ...steps);

  beforeEach(() => {
    v = local(t.array(point));
    i = op.read(f.local(local(t.usize)));
    j = op.read(f.local(local(t.usize)));
  });

  test("a place overlaps itself, its parts and what contains it", () => {
    expect(overlap(points(), points())).toBe(true);
    expect(overlap(points(), points(at(0), proj.field("x")))).toBe(true);
    expect(overlap(points(at(0)), points(at(0), proj.field("x")))).toBe(true);
  });

  test("different bases, fields and tuple elements do not", () => {
    expect(overlap(points(), f.local(local(point)))).toBe(false);
    expect(overlap(points(), f.static(table))).toBe(false);
    expect(overlap(points(at(0), proj.field("x")), points(at(0), proj.field("y")))).toBe(false);
    const pair = local(t.tuple([t.i32, t.str]));
    expect(overlap(f.local(pair, proj.tupleField(0)), f.local(pair, proj.tupleField(1)))).toBe(false);
  });

  test("indices overlap unless both are distinct constants", () => {
    expect(overlap(points(at(0)), points(at(1)))).toBe(false);
    expect(overlap(points(at(1)), points(at(1)))).toBe(true);
    expect(overlap(points(proj.index(i)), points(at(1)))).toBe(true);
    expect(overlap(points(proj.index(i)), points(proj.index(j)))).toBe(true);
    // Whatever the indices are, the fields differ.
    expect(overlap(points(proj.index(i), proj.field("x")), points(proj.index(j), proj.field("y")))).toBe(false);
  });

  test("the payloads of two variants share storage", () => {
    const fields = [{ name: "a", ty: t.i32 }];
    const sum = local(t.sum(b.addSum("S", "task-state", [{ name: "A", fields }, { name: "B", fields: [...fields, { name: "b", ty: t.i32 }] }])));
    const payload = (name: string, of: string) => f.local(sum, proj.variant(name), proj.field(of));
    expect(overlap(payload("A", "a"), payload("B", "b"))).toBe(true);
    expect(overlap(payload("B", "a"), payload("B", "b"))).toBe(false);
  });

  test("cells overlap when the cell is the same and the instances may be", () => {
    const first = op.read(f.local(local(t.unitref(row))));
    const second = op.read(f.local(local(t.unitref(row))));
    const fixed = (n: number) => op.int(n, t.unitref(row));
    expect(overlap(f.cell(label, first), f.cell(size, first))).toBe(false);
    expect(overlap(f.cell(label, first), f.cell(label, second))).toBe(true);
    expect(overlap(f.cell(label, fixed(0)), f.cell(label, fixed(1)))).toBe(false);
    expect(overlap(f.stored(label, first), f.stored(size, first))).toBe(false);
    expect(overlap(f.stored(label, fixed(0)), f.stored(label, fixed(1)))).toBe(false);
    expect(overlap(f.stored(label, fixed(0)), f.stored(label, second, at(0)))).toBe(true);
    expect(overlap(f.stored(size, first), f.stored(foreign, op.int(0, t.unitref(other))))).toBe(false);
  });

  test("no values of the indices make places share storage that do not overlap", () => {
    const pick = random(11);
    const any = <T>(list: readonly T[]): T => list[pick(list.length)] as T;
    const payload = [{ name: "a", ty: t.array(point) }, { name: "b", ty: t.i32 }];
    const sum = t.sum(b.addSum("S", "task-state", [{ name: "A", fields: payload }, { name: "B", fields: payload }]));
    const roots = [local(t.array(t.array(point))), local(t.fixed(sum, 3))];
    const names = [local(t.usize), local(t.usize)];
    const indexStep = () => proj.index(pick(2) === 0 ? f.read(any(names)) : op.int(pick(2), t.usize));
    const randomPlace = (): Place => {
      let p = f.local(any(roots));
      while (pick(5) > 0) {
        const { kind } = t.get(p.ty);
        if (kind === "sum") p = f.project(p, proj.variant(any(["A", "B"])), proj.field(any(["a", "b"])));
        else if (kind === "object") p = f.project(p, proj.field(any(["x", "y"])));
        else if (t.elementType(p.ty) !== undefined) p = f.project(p, indexStep());
        else break;
      }
      return p;
    };
    /** The storage a place names when the index locals have the given values. */
    const storage = ({ base: from, proj: steps }: Place, values: readonly number[]): string[] => {
      const valueOf = (o: Operand) => {
        if (o.kind === "const") return o.value.kind === "int" ? Number(o.value.value) : -1;
        return o.place.base.kind === "local" ? (values[names.indexOf(o.place.base.local)] ?? -1) : -1;
      };
      const root = from.kind === "local" ? `_${from.local}` : from.kind;
      return [root, ...steps.map((step) => (step.kind === "index" ? `[${valueOf(step.index)}]` : step.kind === "field" || step.kind === "variant" ? `${step.kind} ${step.name}` : step.kind))];
    };
    const meet = (x: readonly string[], y: readonly string[]): boolean => {
      const split = x.findIndex((part, n) => n < y.length && part !== y[n]);
      // Two variants occupy one storage whatever follows.
      return split < 0 || (x[split]?.startsWith("variant") ?? false);
    };
    let shared = 0;
    for (let round = 0; round < 3000; round++) {
      const [x, y] = [randomPlace(), randomPlace()];
      const result = overlap(x, y);
      const real = [[0, 0], [0, 1], [1, 0], [1, 1]].some((values) => meet(storage(x, values), storage(y, values)));
      if (real) shared++;
      if (real && !result) throw new Error(`no overlap of ${printPlace(x, b, t)} and ${printPlace(y, b, t)}`);
    }
    expect(shared).toBeGreaterThan(300);
    expect(shared).toBeLessThan(2700);
  });

  test("a cell base is the storage behind the capability", () => {
    const first = op.read(f.local(local(t.unitref(row))));
    expect(overlap(f.cell(label, first), f.stored(label, first))).toBe(true);
    expect(overlap(f.cell(label, first), f.stored(size, first))).toBe(false);
  });
});
