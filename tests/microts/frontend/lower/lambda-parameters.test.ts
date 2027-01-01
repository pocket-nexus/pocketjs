// Parameters: defaults, optional and rest parameters, and functions passed at another signature.
import { test } from "bun:test";
import { accepted, expectHir, lowerRejected, lowerSource } from "./kit.ts";

test("a default is applied at the start of the body, and the name is the value that is then present", () => {
  const lowered = lowerSource(`export function f(a: i32 = 1, b = text(), c = b): string { return c; }
function text(): string { return "t"; }`);
  accepted(lowered);
  expectHir(lowered.def("f"), `
// CHECK: function f@{{[0-9]+}}(let a#[[PA:[0-9]+]]: i32 | undefined, let b#[[PB:[0-9]+]]: string | undefined, let c#[[PC:[0-9]+]]: string | undefined): string {
// CHECK-NEXT: a#[[PA]] ??= 1
// CHECK-NEXT: let a#{{[0-9]+}}: i32 = narrow<some,flow>(a#[[PA]])
// CHECK-NEXT: b#[[PB]] ??= text@{{[0-9]+}}()
// CHECK-NEXT: let b#[[B:[0-9]+]]: string = narrow<some,flow>(b#[[PB]])
// CHECK-NEXT: c#[[PC]] ??= b#[[B]]
// CHECK-NEXT: let c#[[C:[0-9]+]]: string = narrow<some,flow>(c#[[PC]])
// CHECK-NEXT: return c#[[C]]
`);
});

test("where the declared type allows `undefined`, the parameter itself has the name", () => {
  const lowered = lowerSource(`export function f(a: i32 | undefined = 1, b?: i32, c = b): i32 | undefined { return c; }`);
  accepted(lowered);
  expectHir(lowered.def("f"), `
// CHECK: function f@{{[0-9]+}}(let a#[[A:[0-9]+]]: i32 | undefined, let b#[[B:[0-9]+]]: i32 | undefined, let c#[[C:[0-9]+]]: i32 | undefined): i32 | undefined {
// CHECK-NEXT: a#[[A]] ??= 1
// CHECK-NEXT: c#[[C]] ??= b#[[B]]
// CHECK-NEXT: return c#[[C]]
`);
});

test("a rest parameter is an array, and a rest parameter of a tuple type is one parameter per element", () => {
  const lowered = lowerSource(`export function all(...rest: i32[]): i32[] { return rest; }
export function pair(...args: [i32, string]): [i32, string] { return args; }`);
  accepted(lowered);
  expectHir(lowered.text, `
// CHECK: function all@{{[0-9]+}}(let rest#[[R:[0-9]+]]: i32[]): i32[] {
// CHECK-NEXT: return rest#[[R]]
// CHECK: function pair@{{[0-9]+}}(args0#[[A:[0-9]+]]: i32, args1#[[B:[0-9]+]]: string): [i32, string] {
// CHECK-NEXT: let args#[[T:[0-9]+]]: [i32, string] = tuple(args0#[[A]], args1#[[B]])
// CHECK-NEXT: return args#[[T]]
`);
});

test("a function written for the position has every parameter of it", () => {
  const lowered = lowerSource(`export function f(): i32 { return apply((a) => a); }
function apply(work: (a: i32, b: string) => i32): i32 { return work(1, "s"); }`);
  accepted(lowered);
  expectHir(lowered.text, `// CHECK: lambda lambda@{{[0-9]+}}(let a#{{[0-9]+}}: i32, unused1#{{[0-9]+}}: string): i32 in f@`);
});

test("a function passed at another signature gets a wrapper that has it", () => {
  const lowered = lowerSource(`export function f(): void {
  apply(short);
  apply(wide);
}
function apply(work: (a: i32, b: i32) => void): void { work(1, 2); }
function short(a: i32): i32 { return a; }
function wide(a: i32 | undefined, b: i32, c?: i32): void {}`);
  accepted(lowered);
  expectHir(lowered.text, `
// CHECK: apply@{{[0-9]+}}(lambda(adapter@[[ONE:[0-9]+]]))
// CHECK-NEXT: apply@{{[0-9]+}}(lambda(adapter@[[TWO:[0-9]+]]))
// CHECK: lambda adapter@[[ONE]](arg0#[[A:[0-9]+]]: i32, arg1#{{[0-9]+}}: i32): void in f@
// CHECK-NEXT: short@{{[0-9]+}}(arg0#[[A]])
// CHECK: lambda adapter@[[TWO]](arg0#[[C:[0-9]+]]: i32, arg1#[[D:[0-9]+]]: i32): void in f@
// CHECK-NEXT: wide@{{[0-9]+}}(coerce<some>(arg0#[[C]]), arg1#[[D]], none)
`);
});

test("the value behind a wrapper is evaluated once, where the function is passed", () => {
  const lowered = lowerSource(`export function f(): void { apply(make()); }
function apply(work: (a: i32) => void): void { work(1); }
function make(): () => void { return () => {}; }`);
  accepted(lowered);
  expectHir(lowered.text, `
// CHECK: apply@{{[0-9]+}}(seq {
// CHECK-NEXT: const [[NAME:[a-z]+#[0-9]+]]: () => void = make@{{[0-9]+}}()
// CHECK: lambda adapter@{{[0-9]+}}(arg0#{{[0-9]+}}: i32): void in f@
// CHECK-NEXT: [[NAME]]()
`);
});

test("a default that needs its own function for its type", () => {
  lowerRejected(`export function f(n = f(1)): i32 { return 1; } // @error MT2009 "parameter of f"`);
});
