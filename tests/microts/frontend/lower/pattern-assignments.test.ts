// Destructuring assignments.
import { test } from "bun:test";
import { accepted, expectHir, lowerSource } from "./kit.ts";

test("a swap evaluates both values before it writes either", () => {
  const lowered = lowerSource(`export function f(xs: string[]): void {
  let a: i32 = 1, b: i32 = 2;
  [a, b] = [b, a];
  [xs[0], xs[1]] = [xs[1]!, xs[0]!];
}`);
  accepted(lowered);
  expectHir(lowered.def("f"), `
// CHECK: let a#[[A:[0-9]+]]: i32 = 1
// CHECK-NEXT: let b#[[B:[0-9]+]]: i32 = 2
// CHECK-NEXT: const tmp#[[T:[0-9]+]]: i32 = b#[[B]]
// CHECK-NEXT: const tmp#[[U:[0-9]+]]: i32 = a#[[A]]
// CHECK-NEXT: a#[[A]] = tmp#[[T]]
// CHECK-NEXT: b#[[B]] = tmp#[[U]]
// CHECK-NEXT: const tmp#[[V:[0-9]+]]: string = narrow<some,assert>(xs#0[1])
// CHECK-NEXT: const tmp#[[W:[0-9]+]]: string = narrow<some,assert>(xs#0[0])
// CHECK-NEXT: xs#0[0] = tmp#[[V]]
// CHECK-NEXT: xs#0[1] = tmp#[[W]]
`);
});

test("the targets are places, and the source is read from its place where no target can change it", () => {
  const lowered = lowerSource(`interface Point { x: i32; y: i32 }
export function f(from: Point, to: Point): void {
  let x: i32 = 0;
  let y: i32 = 0;
  ({ x, y } = from);
  ({ x: to.x, y: to.y = 3 } = from);
}`);
  accepted(lowered);
  expectHir(lowered.def("f"), `
// CHECK: x#{{[0-9]+}} = from#0.x
// CHECK-NEXT: y#{{[0-9]+}} = from#0.y
// CHECK-NEXT: const tmp#[[T:[0-9]+]]: Point = from#0
// CHECK-NEXT: to#1.x = tmp#[[T]].x
// CHECK-NEXT: to#1.y = tmp#[[T]].y
`);
});

test("the value of the assignment is that of its right side", () => {
  const lowered = lowerSource(`export function f(a: i32, b: i32): [i32, i32] { return ([a, b] = [b, a]); }`);
  accepted(lowered);
  expectHir(lowered.def("f"), `
// CHECK: return seq {
// CHECK-NEXT: const tmp#[[T:[0-9]+]]: i32 = b#1
// CHECK-NEXT: const tmp#[[U:[0-9]+]]: i32 = a#0
// CHECK: => [tmp#[[T]], tmp#[[U]]]
`);
});

test("a setter is called, and a loop can assign a pattern", () => {
  const lowered = lowerSource(`export class Meter { set level(n: i32) {} }
export function f(meter: Meter, pairs: [i32, i32][]): void {
  let a: i32 = 0;
  [meter.level] = [3];
  for ([a, meter.level] of pairs) {}
}`);
  accepted(lowered);
  expectHir(lowered.def("f"), `
// CHECK: const tmp#[[T:[0-9]+]]: i32 = 3
// CHECK-NEXT: Meter.level@[[SET:[0-9]+]](meter#{{[0-9]+}}, tmp#[[T]])
// CHECK-NEXT: for (item#[[I:[0-9]+]]: [i32, i32] of pairs#{{[0-9]+}}) {
// CHECK-NEXT: a#{{[0-9]+}} = item#[[I]][0]
// CHECK-NEXT: Meter.level@[[SET]](meter#{{[0-9]+}}, item#[[I]][1])
`);
});
