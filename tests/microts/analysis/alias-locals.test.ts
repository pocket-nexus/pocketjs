// Second names inside one function: binding aliases, moves, shared objects that nothing
// writes, and the positions of elements.

import { describe, expect, test } from "bun:test";
import { type Analysis, analyse } from "./alias-kit.ts";

const TYPES = `interface Point { x: i32; y: i32 } interface Unit { name: string; at: Point; next?: Point }
`;

/** A function whose body starts on line 3, with an array of three units. */
function body(...lines: readonly string[]): Analysis {
  const unit = (x: number): string => `{ name: "", at: { x: ${x}, y: 0 } }`;
  return analyse(`${TYPES}export function main(flag: boolean, i: i32): i32 { let list: Unit[] = [${unit(1)}, ${unit(2)}, ${unit(3)}];\n${lines.join("\n")}\nreturn list[0]!.at.x; }`);
}

describe("binding aliases", () => {
  test("a local names the place of its initialiser, and a write goes through it", () => {
    const a = body("const first = list[0]!;", "first.at.x = 4;", "const at = first.at;", "const sum: i32 = at.x + list[0]!.at.x;", "list[1]!.at.x = sum;");
    expect(a.errors).toEqual([]);
    expect(a.local("first")).toBe("alias mut");
    expect(a.local("at")).toBe("alias");
    expect(a.local("sum")).toBe("owned");
    expect(a.local("list")).toBe("owned");
  });

  test("a write through an alias of an alias goes through both", () => {
    const a = body("const first = list[0]!;", "const at = first.at;", "at.x = 4;");
    expect(a.errors).toEqual([]);
    expect([a.local("first"), a.local("at")]).toEqual(["alias mut", "alias mut"]);
  });

  test("the variable of a loop is the current element", () => {
    const a = body("for (const unit of list) unit.at.x += 1;", "for (const other of list) i += other.at.x;");
    expect(a.errors).toEqual([]);
    expect([a.local("unit"), a.local("other")]).toEqual(["alias mut", "alias"]);
  });

  test("the parameter of an inline callback is the current element", () => {
    const a = body("list.forEach((unit) => { unit.at.x += 1; });");
    expect(a.errors).toEqual([]);
    expect(a.local("unit")).toBe("alias mut");
  });

  test("an element that may be absent is an optional alias", () => {
    const a = body("const found = list.find((unit) => unit.at.x > 1);", "if (found !== undefined) found.at.x = 9;", "const next = list[i]?.next;", "if (next !== undefined) next.x = 1;");
    expect(a.errors).toEqual([]);
    expect([a.local("found"), a.local("next")]).toEqual(["alias mut optional", "alias mut optional"]);
  });

  test("the element a callback accepts is used after the callback", () => {
    const search = (body: string): Analysis => analyse(`interface P { v: i32 }\nexport function main(list: P[]): i32 {\nconst found = list.find((p) => { ${body} return p.v > 2; });\nif (found !== undefined) found.v += 1;\nreturn list[0]!.v; }`);
    expect([search("p.v += 1;").errors, search("p.v += 1;").local("found")]).toEqual([[], "alias mut optional"]);
    expect(search("list.reverse();").errors).toEqual(["MT7030 3: list.reverse() | 3: list.find((p) => { list.reverse(); return p.v > 2; })"]);
    const keep = (body: string): Analysis => analyse(`interface P { v: i32 }\nexport function main(list: P[]): i32 {\nreturn list.filter((p) => { ${body} return true; }).length; }`);
    expect([keep("p.v += 1;").errors, keep("list.pop();").errors]).toEqual([[], []]);
    expect(keep("p.v += 1; list.pop();").errors).toEqual([expect.stringMatching(/^MT7030 3: /)]);
  });

  test("a local that is assigned, or holds a new object, has a value of its own", () => {
    const a = body("let best = list[0]!;", "for (const unit of list) if (unit.at.x > best.at.x) best = unit;", 'const made: Unit = { name: "", at: { x: 1, y: 1 } };', "i = best.at.x + made.at.x;");
    expect(a.errors).toEqual([]);
    expect([a.local("best"), a.local("made"), a.local("unit")]).toEqual(["owned", "owned", "alias"]);
  });

  test("the object that roots an alias can be a temporary", () => {
    const a = body("const make = (): Unit => ({ name: \"\", at: { x: 0, y: 0 } });", "const at = make().at;", "at.x = 1;", "i = at.x;");
    expect(a.errors).toEqual([]);
    expect(a.local("at")).toBe("alias mut");
  });

  test.each([
    ["pop", "list.pop();"],
    ["shift", "list.shift();"],
    ["unshift", 'list.unshift({ name: "", at: { x: 0, y: 0 } });'],
    ["splice", "list.splice(0, 1);"],
    ["sort", "list.sort((a, b) => a.at.x - b.at.x);"],
    ["reverse", "list.reverse();"],
  ])("%s ends the alias of an element", (_, operation) => {
    const last = "const last = list[2]!;";
    const ended = body(last, operation, "last.at.x = 1;", "i = last.at.x;");
    expect(ended.errors).toEqual([expect.stringMatching(/^MT7030 4: list.* \| 3: /)]);
    const before = body(last, "last.at.x = 1;", operation);
    expect(before.errors).toEqual([]);
    expect(before.local("last")).toBe("alias mut");
    // Nothing is written, so the local can hold a value.
    const read = body(last, operation, "i = last.at.x;");
    expect(read.errors).toEqual([]);
    expect(read.local("last")).toBe("owned");
  });

  test("appending keeps the places of the elements", () => {
    const more = '{ name: "", at: { x: 0, y: 0 } }';
    for (const append of [`list.push(${more});`, `list[list.length] = ${more};`]) {
      const a = body("const first = list[0]!;", append, "first.at.x = 1;");
      expect(a.errors).toEqual([]);
      expect(a.local("first")).toBe("alias mut");
    }
  });

  test.each([
    ["the element", 'list[0] = { name: "", at: { x: 0, y: 0 } }'],
    ["the array", "list = []"],
  ])("%s around the named object is replaced", (_, replacement) => {
    // Written while it is in its place: the write has to reach both the place and the local.
    const both = body("const at = list[0]!.at;", "at.x = 1;", "i = list[0]!.at.x;", `${replacement};`, "i = at.x;");
    expect(both.errors).toEqual([`MT7030 6: ${replacement} | 3: at = list[0]!.at`]);
    // Written afterwards: the object has left its place and has one name.
    const moved = body("const at = list[0]!.at;", `${replacement};`, "at.x = 1;", "i = at.x;");
    expect(moved.errors).toEqual([]);
    expect(moved.local("at")).toBe("owned");
  });

  test("another element or field is replaced", () => {
    const a = body("const at = list[0]!.at;", 'list[1] = { name: "", at: { x: 0, y: 0 } };', 'list[0]!.name = "n";', "at.x = 1;");
    expect(a.errors).toEqual([]);
    expect(a.local("at")).toBe("alias mut");
  });

  test("the array of a loop is replaced while the loop runs", () => {
    const a = body("for (const unit of list) { i += unit.at.x; list = []; }");
    expect(a.errors).toEqual([]);
    expect(a.holds("list")).toEqual(["place", "value"]);
  });

  test("an alias in a loop ends with the round", () => {
    const a = body("while (list.length > 1) { const last = list[list.length - 1]!; last.at.x = 1; i += last.at.x; list.pop(); }");
    expect(a.errors).toEqual([]);
    expect(a.local("last")).toBe("alias mut");
  });
});

describe("moves", () => {
  test("a swap takes each object out of its slot", () => {
    const a = body("const held = list[0]!;", "list[0] = list[1]!;", "list[1] = held;", "list[0]!.at.x = 7;");
    expect(a.errors).toEqual([]);
    expect(a.local("held")).toBe("owned");
    expect([a.isTaken("list[0]"), a.isTaken("list[1]")]).toEqual([true, true]);
  });

  test("a write after the swap is seen by both names of the moved object", () => {
    const a = body("const held = list[0]!;", "list[0] = list[1]!;", "list[1] = held;", "held.at.x = 7;");
    expect(a.errors).toEqual(["MT7030 6: held.at.x = 7 | 5: list[1] = held"]);
  });

  test("the last element replaces a removed one", () => {
    const a = body("list[i] = list[list.length - 1]!;", "list.pop();", "list[i]!.at.x = 1;");
    expect(a.errors).toEqual([]);
  });

  test("an insertion sort moves each element", () => {
    const a = body("for (let n: i32 = 1; n < list.length; n++) {", "const held = list[n]!;", "let at: i32 = n - 1;", "while (at >= 0 && list[at]!.at.x > held.at.x) { list[at + 1] = list[at]!; at--; }", "list[at + 1] = held;", "}", "list[0]!.at.x = 1;");
    expect(a.errors).toEqual([]);
  });

  test("a shift by hand leaves a pair that pop does not end", () => {
    const a = body("for (let n: i32 = 1; n < list.length; n++) list[n - 1] = list[n]!;", "list.pop();", "list[0]!.at.x = 1;");
    expect(a.errors).toEqual(["MT7030 5: list[0]!.at.x = 1 | 3: list[n - 1] = list[n]!"]);
  });

  test("a field is read for the last time before it is replaced", () => {
    const a = body("const unit = list[0]!;", "const old: Point[] = [];", "old.push(unit.at);", "unit.at = { x: 0, y: 0 };", "old[0]!.x = 5;", "i = old[0]!.x;");
    expect(a.errors).toEqual([]);
    expect(a.isTaken("unit.at")).toBe(true);
  });

  test("an object whose name is not used again", () => {
    const a = body('const made: Unit = { name: "", at: { x: 1, y: 1 } };', "list.push(made);", "list[3]!.at.x = 2;");
    expect(a.errors).toEqual([]);
  });

  test("the element that leaves an array is the result", () => {
    const a = body("const last = list.pop()!;", "last.at.x = 1;", "list.push(last);", "list[0]!.at.x = 3;");
    expect(a.errors).toEqual([]);
    expect(a.local("last")).toBe("owned");
  });
});

describe("shared objects", () => {
  test("nothing is written while both names are used", () => {
    const a = body("const copy: Unit[] = [];", "for (const unit of list) copy.push(unit);", "i = copy[0]!.at.x + list[0]!.at.x;");
    expect(a.errors).toEqual([]);
    expect(a.isTaken("unit")).toBe(false);
  });

  test.each([
    ["stored in an array", "const other: Unit[] = [];", "other.push(list[0]!);", "list[0]!.at.x = 1;", "i = other[0]!.at.x;"],
    ["stored in an object", "const pair: { left: Unit } = { left: list[0]! };", "", "pair.left.at.x = 1;", "i = pair.left.at.x;"],
    ["stored in a field", "const unit = list[0]!;", "unit.next = list[1]!.at;", "list[1]!.at.x = 1;", "i = unit.next?.x ?? 0;"],
    ["in the copy of an object", "const copy: Unit = { ...list[0]! };", "", "copy.at.x = 1;", "i = copy.at.x;"],
    ["in the copy of an array", "const copy = list.slice();", "", "copy[0]!.at.x = 1;", "i = copy[0]!.at.x;"],
    ["in a filtered array", "const copy = list.filter((u) => u.at.x > 1);", "", "copy[0]!.at.x = 1;", "i = copy[0]!.at.x;"],
    ["in the result of map", "const points = list.map((u) => u.at);", "", "points[0]!.x = 1;", "i = points[0]!.x;"],
    ["chosen", "const one = flag ? list[0]! : list[1]!;", "", "one.at.x = 1;", "i = one.at.x;"],
  ])("an object %s is written", (_, first, second, write, use) => {
    const a = body(first, second, write, use);
    expect(a.errors).toEqual([expect.stringMatching(/^MT7030 5: /)]);
    const text = a.errors[0] ?? "";
    expect(text).toContain(`MT7030 5: ${write.slice(0, -1)}`);
    expect(text).toMatch(second === "" ? / \| 3: / : / \| 4: /);
  });

  test("a spread reads the scalars of its object, and a copy those of its array", () => {
    const record = (last: string): Analysis => body("let p: Point = { x: 1, y: 1 };", "const all = [p];", "all[0]!.x = 2;", last);
    expect(record("").errors).toEqual([]);
    expect(record("list[0]!.at = { ...p };").errors).toEqual(["MT7030 5: all[0]!.x = 2 | 4: p"]);
    const numbers = (last: string): Analysis => body("let xs: i32[] = [1];", "const all = [xs];", "all[0]!.push(2);", last);
    expect(numbers("").errors).toEqual([]);
    for (const copy of ["xs.slice(0)", "[...xs]", "xs.concat([3])", "xs.toReversed()", "xs.with(0, 1)", "xs.toSorted((a, b) => a - b)", "[xs].flat()"]) expect(numbers(`i = (${copy}).length;`).errors).toEqual(["MT7030 5: all[0]!.push(2) | 4: xs"]);
  });

  test("a name in a list keeps its place when a link below it is replaced, and not when its own link is", () => {
    const list = (...lines: readonly string[]): Analysis => analyse(`interface Link { v: i32; next?: Link } export function main(root: Link): i32 { const a = root.next!; const b = a.next!;\n${lines.join("\n")} }`);
    const below = list("b.next = { v: 3 };", "b.v = 4;", "return a.v + b.v;");
    expect(below.errors).toEqual([]);
    expect([below.local("a"), below.local("b")]).toEqual(["alias mut", "alias mut"]);
    // Without a link the object has the name `b` alone, which gets the value.
    const own = list("a.next = { v: 3 };", "b.v = 4;", "return a.v + b.v;");
    expect(own.errors).toEqual([]);
    expect([own.local("a"), own.local("b")]).toEqual(["alias mut", "owned"]);
  });

  test("a link further down a list than paths go is every link below", () => {
    const below = "const c = b.next!; const d = c.next!; const e = d.next!;";
    const list = (...lines: readonly string[]): Analysis => analyse(`interface Link { v: i32; next?: Link } export function main(root: Link): i32 { const a = root.next!; const b = a.next!; ${below}\n${lines.join("\n")} }`);
    expect(list("e.v = 4;", "return d.v + e.v;").errors).toEqual([]);
    expect(list("d.next = { v: 3 };", "e.v = 4;", "return d.v + e.v;").errors.map((text) => text.slice(0, 9))).toEqual(["MT7030 2:"]);
  });

  test("a copy has the sharing that its source had inside", () => {
    const types = "interface P { n: i32 } interface Two { a: P; b: P } const twice = (p: P): Two => ({ a: p, b: p });";
    const run = (...lines: readonly string[]): readonly string[] => analyse(`${types} export function main(): i32 {\n${lines.join("\n")} }`).errors.map((text) => text.slice(0, 9));
    const made = "const t = twice({ n: 1 });";
    expect(run(made, "const h: { t: Two } = { t };", "h.t.a.n = 5;", "return h.t.b.n;")).toEqual(["MT7030 4:"]);
    expect(run(made, "const h: { t: Two } = { t };", "h.t.b = { n: 2 };", "h.t.a.n = 5; return h.t.b.n;")).toEqual([]);
    expect(run(made, "const ts: Two[] = [t, { a: { n: 1 }, b: { n: 2 } }]; const u = ts.shift()!;", "u.a.n = 5;", "return u.b.n;")).toEqual(["MT7030 4:"]);
    // A name of one element does not have the parts of two.
    expect(run("const p: P = { n: 1 }; const ts: Two[] = [{ a: p, b: { n: 2 } }, { a: { n: 3 }, b: p }];", "const u = ts.pop()!; ts.length = 0;", "u.a.n = 5;", "return u.b.n;")).toEqual([]);
  });

  test("a field has the types of every member of a union", () => {
    const run = (union: string): readonly string[] => analyse(`interface P { n: i32 } type V = ${union}; const read = (v: V): i32 => (v.t === "a" ? v.v[0]!.n : v.v); export function main(): i32 {\nconst p: P = { n: 1 }; const v: V = { t: "a", v: [p] };\np.n = 5;\nreturn read(v); }`).errors.map((text) => text.slice(0, 9));
    expect(run('{ t: "n"; v: i32 } | { t: "a"; v: P[] }')).toEqual(["MT7030 3:"]);
    expect(run('{ t: "a"; v: P[] } | { t: "n"; v: i32 }')).toEqual(["MT7030 3:"]);
  });

  test("fill stores one object at every position", () => {
    const made = "const all: Point[] = new Array<Point>(3).fill({ x: 1, y: 1 });";
    expect(body(made, "all[0]!.x = 2;", "i = all[1]!.x;").errors).toEqual(["MT7030 4: all[0]!.x = 2 | 3: new Array<Point>(3).fill({ x: 1, y: 1 })"]);
    expect(body(made, "i = all[1]!.x;").errors).toEqual([]);
    const again = body("const p: Point = { x: 1, y: 1 }; const all: Point[] = [p]; all.fill(p);", "p.x = 2;", "i = all[0]!.x;");
    expect(again.errors.map((text) => text.slice(0, 9))).toEqual(["MT7030 4:"]);
    expect(body("const all: i32[] = [1, 2]; all.fill(0); all[0] = 2;", "i = all[1]!;").errors).toEqual([]);
  });

  test("the copy of an array is another array", () => {
    const a = body("const copy = list.slice();", "copy.pop();", "copy.reverse();", "i = copy.length + list.length;");
    expect(a.errors).toEqual([]);
  });

  test("a pair that exists on one path counts", () => {
    const a = body("const other: Unit[] = [];", "if (flag) other.push(list[0]!);", "list[0]!.at.x = 1;", "i = other.length + list.length;");
    expect(a.errors).toEqual(["MT7030 5: list[0]!.at.x = 1 | 4: list[0]"]);
  });

  test("a stored function keeps what it captures", () => {
    const write = ["const readers: (() => i32)[] = [];", "const point: Point = { x: 1, y: 2 };", "readers.push(() => point.x);"];
    expect(body(...write, "point.x = 5;", "i = readers[0]!();").errors).toEqual(["MT7030 6: point.x = 5 | 5: () => point.x"]);
    expect(body(...write, "i = readers[0]!() + point.x;").errors).toEqual([]);
  });

  test("the array of a running comparison is not used", () => {
    const a = body("list.sort((a, b) => a.at.x - b.at.x + list.length);");
    expect(a.errors).toEqual(["MT7030 3: list.length | 3: list.sort((a, b) => a.at.x - b.at.x + list.length)"]);
  });
});

describe("types with fewer properties", () => {
  const TWO = `interface Named { name: string }
interface Sprite extends Named { frame: i32 }
`;
  const main = (...lines: readonly string[]): readonly string[] => analyse(`${TWO}export function main(): string { const sprite: Sprite = { name: "a", frame: 0 }; const named: Named = sprite;\n${lines.join("\n")}\n}`).errors;

  test("a write through either name", () => {
    expect(main('named.name = "b";', "return sprite.name;")).toEqual(['MT7032 4: named.name = "b" | 3: named: Named = sprite']);
    expect(main('sprite.name = "b";', "return named.name;")).toEqual(['MT7032 4: sprite.name = "b" | 3: named: Named = sprite']);
  });

  test("no write, or no other name in use", () => {
    expect(main("return named.name + sprite.name;")).toEqual([]);
    expect(main('named.name = "b";', "return named.name;")).toEqual([]);
  });
});

describe("a newtype over an array is the array at another type", () => {
  const types = 'interface P { n: i32 } type Row = P[] & { readonly __newtype?: "Row" };';
  const row = "const row: Row = [{ n: 1 }, { n: 2 }];";

  test("a local of the base type is a name for it", () => {
    const a = analyse(`${types} export function main(): i32 { ${row} const plain: P[] = row; plain.push({ n: 3 }); const first = row[0]!; first.n = 5; return row.length + plain.length; }`);
    expect(a.errors).toEqual([]);
    expect(a.local("plain")).toBe("alias mut");
    expect(a.local("first")).toBe("alias mut");
  });

  test("a value of the newtype made from the base is a second object", () => {
    const a = analyse(`${types} export function main(): i32 { const plain: P[] = [{ n: 1 }]; const row: Row = plain; row.pop(); return plain.length; }`);
    expect(a.errors).toHaveLength(1);
    expect(a.errors[0]).toStartWith("MT7030");
  });
});
