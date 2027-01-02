// Destructuring in `let` and `const`, in parameters and in `for…of`.
import { test } from "bun:test";
import { accepted, expectHir, lowerRejected, lowerSource } from "./kit.ts";

const TYPES = `interface Point { x: i32; y: i32 }
interface Unit { pos: Point; name: string; tags: string[]; size?: i32; pair: [i32, string] }
function make(): Point { return { x: 1, y: 2 }; }
function use(n: i32): void {}
`;

test("a name is bound to the place it names, and nothing is between the two", () => {
  const lowered = lowerSource(`${TYPES}export function f(unit: Unit): void {
  const { pos, name: title, pos: { x } } = unit;
  const { pair: [id, text] } = unit;
}`);
  accepted(lowered);
  expectHir(lowered.def("f"), `
// CHECK: const pos#{{[0-9]+}}: Point = unit#{{[0-9]+}}.pos
// CHECK-NEXT: const title#{{[0-9]+}}: string = unit#{{[0-9]+}}.name
// CHECK-NEXT: const x#{{[0-9]+}}: i32 = unit#{{[0-9]+}}.pos.x
// CHECK-NEXT: const id#{{[0-9]+}}: i32 = unit#{{[0-9]+}}.pair.0
// CHECK-NEXT: const text#{{[0-9]+}}: string = unit#{{[0-9]+}}.pair.1
// CHECK-NEXT: }
`);
});

test("a value that is no place is evaluated once", () => {
  const lowered = lowerSource(`${TYPES}export function f(units: Unit[], i: i32): void {
  const { x, y } = make();
  const { x: left, y: top } = units[i + 1]!.pos;
}`);
  accepted(lowered);
  expectHir(lowered.def("f"), `
// CHECK: const tmp#[[T:[0-9]+]]: Point = make@{{[0-9]+}}()
// CHECK-NEXT: const x#{{[0-9]+}}: i32 = tmp#[[T]].x
// CHECK-NEXT: const y#{{[0-9]+}}: i32 = tmp#[[T]].y
// CHECK-NEXT: const at#[[AT:[0-9]+]]: i32 = i#{{[0-9]+}} + 1
// CHECK-NEXT: const left#{{[0-9]+}}: i32 = narrow<some,assert>(units#{{[0-9]+}}[at#[[AT]]]).pos.x
// CHECK-NEXT: const top#{{[0-9]+}}: i32 = narrow<some,assert>(units#{{[0-9]+}}[at#[[AT]]]).pos.y
`);
});

test("a default applies to an absent part and disappears where the part is always present", () => {
  const lowered = lowerSource(`${TYPES}export function f(unit: Unit, xs: i32[]): void {
  const { size = 4, name = "none" } = unit;
  const [first, , third = 1] = xs;
}`);
  accepted(lowered);
  expectHir(lowered.def("f"), `
// CHECK: const size#{{[0-9]+}}: i32 = unit#{{[0-9]+}}.size ?? 4
// CHECK-NEXT: const name#{{[0-9]+}}: string = unit#{{[0-9]+}}.name
// CHECK-NEXT: const first#{{[0-9]+}}: i32 | undefined = xs#{{[0-9]+}}[0]
// CHECK-NEXT: const third#{{[0-9]+}}: i32 = xs#{{[0-9]+}}[2] ?? 1
`);
});

test("a default that runs code comes between two reads, so the object is held", () => {
  const lowered = lowerSource(`${TYPES}export function f(units: Unit[]): void {
  const { size = change(units), name } = units[0]!;
}
function change(units: Unit[]): i32 { units.pop(); return 1; }`);
  accepted(lowered);
  expectHir(lowered.def("f"), `
// CHECK: const tmp#[[T:[0-9]+]]: Unit = narrow<some,assert>(units#{{[0-9]+}}[0])
// CHECK-NEXT: const size#{{[0-9]+}}: i32 = tmp#[[T]].size ?? change@{{[0-9]+}}(units#{{[0-9]+}})
// CHECK-NEXT: const name#{{[0-9]+}}: string = tmp#[[T]].name
`);
});

test("the rest of an array is a new array, of a tuple the elements that remain, of an object its other properties", () => {
  const lowered = lowerSource(`${TYPES}export function f(xs: i32[], triple: [i32, string, i32], unit: { a: i32; readonly b: i32; c: i32 }): void {
  const [head, ...tail] = xs;
  const [one, ...others] = triple;
  const { a, ...rest } = unit;
}`);
  accepted(lowered);
  expectHir(lowered.def("f"), `
// CHECK: const head#{{[0-9]+}}: i32 | undefined = xs#{{[0-9]+}}[0]
// CHECK-NEXT: const tail#{{[0-9]+}}: i32[] = arr.slice(xs#{{[0-9]+}}, 1)
// CHECK-NEXT: const one#{{[0-9]+}}: i32 = triple#{{[0-9]+}}.0
// CHECK-NEXT: const others#{{[0-9]+}}: [string, i32] = tuple(triple#{{[0-9]+}}.1, triple#{{[0-9]+}}.2)
// CHECK-NEXT: const a#{{[0-9]+}}: i32 = unit#{{[0-9]+}}.a
// CHECK-NEXT: const rest#{{[0-9]+}}: { b: i32; c: i32 } = { b: unit#{{[0-9]+}}.b, c: unit#{{[0-9]+}}.c }
`);
});

test("an array literal on the right is not made", () => {
  const lowered = lowerSource(`export function f(n: i32): void {
  let [a, b]: [i32, string] = [n, "text"];
  const [c, d]: [i32, i32] = [1, n];
}`);
  accepted(lowered);
  expectHir(lowered.def("f"), `
// CHECK: let a#{{[0-9]+}}: i32 = n#0
// CHECK-NEXT: let b#{{[0-9]+}}: string = "text"
// CHECK-NEXT: const c#{{[0-9]+}}: i32 = 1
// CHECK-NEXT: const d#{{[0-9]+}}: i32 = n#0
`);
});

test("a string is taken apart into its code points", () => {
  const lowered = lowerSource(`export function f(text: string): void { const [a, b = "-"] = text; }`);
  accepted(lowered);
  expectHir(lowered.def("f"), `
// CHECK: const tmp#[[T:[0-9]+]]: string[] = str.chars(text#0)
// CHECK-NEXT: const a#{{[0-9]+}}: string | undefined = tmp#[[T]][0]
// CHECK-NEXT: const b#{{[0-9]+}}: string = tmp#[[T]][1] ?? "-"
`);
});

test("parameters and the variable of `for…of`", () => {
  const lowered = lowerSource(`${TYPES}export function f({ x, y = 2 }: { x: i32; y?: i32 }, [a]: [i32, i32] = [1, 2]): void {}
export function g(units: Unit[]): void {
  for (const { pos: { x }, name } of units) use(x);
  for (let [a, b] of [[1, 2]] as [i32, i32][]) { a = b; }
}`);
  accepted(lowered);
  expectHir(lowered.def("f"), `
// CHECK: function f@{{[0-9]+}}(param0#[[P:[0-9]+]]: { x: i32; y?: i32 }, let param1#[[Q:[0-9]+]]: [i32, i32] | undefined): void {
// CHECK-NEXT: let x#{{[0-9]+}}: i32 = param0#[[P]].x
// CHECK-NEXT: let y#{{[0-9]+}}: i32 = param0#[[P]].y ?? 2
// CHECK-NEXT: param1#[[Q]] ??= [1, 2]
// CHECK-NEXT: let a#{{[0-9]+}}: i32 = narrow<some,flow>(param1#[[Q]])[0]
`);
  expectHir(lowered.def("g"), `
// CHECK: for (item#[[I:[0-9]+]]: Unit of units#{{[0-9]+}}) {
// CHECK-NEXT: const x#[[X:[0-9]+]]: i32 = item#[[I]].pos.x
// CHECK-NEXT: const name#{{[0-9]+}}: string = item#[[I]].name
// CHECK-NEXT: use@{{[0-9]+}}(x#[[X]])
// CHECK: let a#[[A:[0-9]+]]: i32 = item#{{[0-9]+}}[0]
// CHECK-NEXT: let b#[[B:[0-9]+]]: i32 = item#{{[0-9]+}}[1]
// CHECK-NEXT: a#[[A]] = b#[[B]]
`);
});

test("what a pattern cannot name", () => {
  lowerRejected(`type Shape = { kind: "dot"; x: i32 } | { kind: "line"; x: i32; length: i32 };
export class Meter { read(): i32 { return 1; } }
export function f(shape: Shape, meter: Meter): void {
  const { kind, ...others } = shape; // @error MT2001 "the rest of a value of type Shape"
  const { read } = meter; // @error MT2001 "destructuring a method"
}
export function g(pair: { a: i32; b: i32 }, key: "a" | "b"): void {
  const { [key]: value } = pair; // @error MT2002 ""
}`);
});

test("a property with a getter is a call of it", () => {
  const lowered = lowerSource(`class Meter { get level(): i32 { return 1; } }
export function f(meter: Meter): i32 {
  const { level } = meter;
  return level;
}`);
  accepted(lowered);
  expectHir(lowered.def("f"), `// CHECK: const level#{{[0-9]+}}: i32 = Meter.level@{{[0-9]+}}(meter#{{[0-9]+}})`);
});
