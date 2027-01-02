// What the members of a class are.
import { test } from "bun:test";
import { accepted, expectHir, lowerRejected, lowerSource } from "./kit.ts";

test("methods and accessors are functions with the instance first, and static members belong to the module", () => {
  const lowered = lowerSource(`export class Meter {
  get level(): i32 { return 1; }
  set level(value: i32) {}
  read(scale: i32): i32 { return scale; }
  self(): Meter { return this; }
  static start: i32 = Meter.make();
  static { Meter.note(); }
  static readonly after: i32 = 2;
  static make(): i32 { return 3; }
  static note(): void {}
}`);
  accepted(lowered);
  expectHir(lowered.text, `
// CHECK: module-init init@{{[0-9]+}}(): void {
// CHECK-NEXT: init Meter.start@[[START:[0-9]+]] = Meter.make@[[MAKE:[0-9]+]]()
// CHECK-NEXT: {
// CHECK-NEXT: Meter.note@{{[0-9]+}}()
// CHECK-NEXT: }
// CHECK-NEXT: init Meter.after@{{[0-9]+}} = 2
// CHECK-NEXT: }
// CHECK: export constructor Meter@{{[0-9]+}}(): Meter {
// CHECK-NEXT: return Meter {}
// CHECK: method Meter.level@{{[0-9]+}}(this#{{[0-9]+}}: Meter): i32 {
// CHECK: method Meter.level@{{[0-9]+}}(this#{{[0-9]+}}: Meter, let value#{{[0-9]+}}: i32): void {}
// CHECK: method Meter.read@{{[0-9]+}}(this#{{[0-9]+}}: Meter, let scale#{{[0-9]+}}: i32): i32 {
// CHECK: method Meter.self@{{[0-9]+}}(this#[[THIS:[0-9]+]]: Meter): Meter {
// CHECK-NEXT: return this#[[THIS]]
// CHECK: function Meter.make@[[MAKE]](): i32 {
// CHECK: let Meter.start@[[START]]: i32
// CHECK: const Meter.after@{{[0-9]+}}: i32
`);
});

test("each function of a generic class has its own copies of the type parameters", () => {
  const lowered = lowerSource(`export class Box<T> {
  constructor(public value: T) {}
  same(other: T): T { return other; }
  pick<U>(other: U): U { return other; }
  static of(): i32 { return 1; }
}`);
  accepted(lowered);
  expectHir(lowered.text, `
// CHECK: constructor Box@{{[0-9]+}}<T@[[A:[0-9]+]]>(let value#{{[0-9]+}}: T@[[A]]): Box<T@[[A]]> {
// CHECK: method Box.same@{{[0-9]+}}<T@[[B:[0-9]+]]>(this#{{[0-9]+}}: Box<T@[[B]]>, let other#{{[0-9]+}}: T@[[B]]): T@[[B]] {
// CHECK: method Box.pick@{{[0-9]+}}<T@[[C:[0-9]+]], U@[[U:[0-9]+]]>(this#{{[0-9]+}}: Box<T@[[C]]>, let other#{{[0-9]+}}: U@[[U]]): U@[[U]] {
// CHECK: function Box.of@{{[0-9]+}}(): i32 {
`);
});

test("`implements` has no code", () => {
  const lowered = lowerSource(`interface Named { name(): string }
export class Dog implements Named { name(): string { return "dog"; } }`);
  accepted(lowered);
  expectHir(lowered.text, `// CHECK: method Dog.name@{{[0-9]+}}(this#{{[0-9]+}}: Dog): string {`);
});

test("each member the language does not have is one diagnostic at its name", () => {
  lowerRejected(`export class Odd {
  "#hidden": i32 = 1; // @error MT2001 "quoted name starts with \`#\`"
  later!: i32; // @error MT2001 "\`!\` in the declaration of a field"
  many(a: i32): i32; // @error MT2001 "overloads"
  many(a: string): i32;
  many(a: i32 | string): i32 { return 1; }
  *values() {} // @error MT2001 "generator"
  maybe?(): void; // @error MT2001 "optional method"
  accessor level: i32 = 1; // @error MT2001 "accessor"
}`);
});

test("a private name is a member of its class, and a property of the same name is another one", () => {
  const lowered = lowerSource(`export class Meter {
  #level: i32 = 1;
  level: i32 = 2;
  #raise(by: i32): void { this.#level += by; }
  run(): i32 { this.#raise(this.level); return this.#level; }
}
export function bare(meter: Meter): { level: i32 } { return { ...meter }; }`);
  accepted(lowered);
  expectHir(lowered.text, `
// CHECK: method Meter.#raise@[[RAISE:[0-9]+]](this#{{[0-9]+}}: Meter, let by#{{[0-9]+}}: i32): void {
// CHECK: method Meter.run@
// CHECK: #raise@[[RAISE]](
// CHECK: function bare@
// CHECK-NOT: #level
`);
});

test("a class is one definition of its module without a base", () => {
  lowerRejected(`class Base {}
export class Derived extends Base {} // @error MT1037 "Derived"
export abstract class Shape { abstract area(): i32; } // @error MT2001 "abstract class"
export function f(): void {
  class Local {} // @error MT2001 "class inside a function"
}`);
});

test("a use of a rejected class says nothing more", () => {
  lowerRejected(`export function f(): void {
  class Local { static run(): void {} } // @error MT2001 "class inside a function"
  Local.run();
}`);
});

test("`this` outside of a method", () => {
  lowerRejected(`export class A {
  static own(): void { use(this); } // @error MT2001 "\`this\` outside of a method"
}
function use<T>(value: T): void {}`);
});

test("a static field without a value has to allow `undefined`", () => {
  lowerRejected(`export class A {
  static count: i32; // @error MT2001 "a static field without an initial value"
  static last: i32 | undefined;
}`);
});

test("a method of an object literal is a function without `this`", () => {
  const lowered = lowerSource(`export function f(n: i32): i32 {
  const counter = { read() { return n; } };
  return counter.read();
}`);
  accepted(lowered);
  expectHir(lowered.text, `
// CHECK: const counter#{{[0-9]+}}: { read: () => i32 } = { read: lambda(read@[[READ:[0-9]+]]) }
// CHECK: lambda read@[[READ]](): i32 in f@
`);
  lowerRejected(`interface Self { run(): Self }
export const self: Self = { run() { return this; } }; // @error MT2001 "\`this\` outside of a method"`);
});
