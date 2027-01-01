// Constructors: the fields are locals until the object is made.
import { test } from "bun:test";
import { accepted, expectHir, lowerRejected, lowerSource } from "./kit.ts";

test("the initialisers run in source order before the parameters have their defaults; an absent field is absent", () => {
  const lowered = lowerSource(`export class Unit {
  hp = START;
  label: string = name();
  note?: string;
  target: i32 | undefined;
  constructor(readonly x: i32, private y: i32 = 2) {}
}
const START: u8 = 9;
function name(): string { return "n"; }`);
  accepted(lowered);
  expectHir(lowered.def("Unit"), `
// CHECK: constructor Unit@{{[0-9]+}}(let x#[[PX:[0-9]+]]: i32, let y#[[PY:[0-9]+]]: i32 | undefined): Unit {
// CHECK-NEXT: let hp#[[HP:[0-9]+]]: u8 = START@{{[0-9]+}}
// CHECK-NEXT: let label#[[L:[0-9]+]]: string = name@{{[0-9]+}}()
// CHECK-NEXT: y#[[PY]] ??= 2
// CHECK-NEXT: let y#[[VY:[0-9]+]]: i32 = narrow<some,flow>(y#[[PY]])
// CHECK-NEXT: let x#[[X:[0-9]+]]: i32 = x#[[PX]]
// CHECK-NEXT: let y#[[Y:[0-9]+]]: i32 = y#[[VY]]
// CHECK-NEXT: return Unit { x: x#[[X]], y: y#[[Y]], hp: hp#[[HP]], label: label#[[L]], target: none }
// CHECK-NEXT: }
`);
});

test("the name of a parameter property is the parameter and not the field", () => {
  const lowered = lowerSource(`export class A {
  constructor(public a: i32) { use(a); }
}
function use(n: i32): void {}`);
  accepted(lowered);
  expectHir(lowered.def("A"), `
// CHECK: constructor A@{{[0-9]+}}(let a#[[P:[0-9]+]]: i32)
// CHECK-NEXT: let a#[[F:[0-9]+]]: i32 = a#[[P]]
// CHECK-NEXT: use@{{[0-9]+}}(a#[[P]])
// CHECK-NEXT: return A { a: a#[[F]] }
`);
});

test("the first assignment of a field at the top of the body declares its local", () => {
  const lowered = lowerSource(`export class A {
  x: i32;
  y: i32;
  constructor(n: i32) {
    this.y = n;
    (this.x = one());
  }
}
function one(): i32 { return 1; }`);
  accepted(lowered);
  expectHir(lowered.def("A"), `
// CHECK: let y#[[Y:[0-9]+]]: i32 = n#
// CHECK-NEXT: let x#[[X:[0-9]+]]: i32 = one@{{[0-9]+}}()
// CHECK-NEXT: return A { x: x#[[X]], y: y#[[Y]] }
`);
});

test("the object is made before the first statement that needs it, and is `this` from there on", () => {
  const lowered = lowerSource(`export class A {
  x: i32;
  next: A | undefined;
  constructor(on: boolean) {
    this.x = 1;
    register(this);
    if (on) return;
    later(() => { register(this); });
  }
}
function register(a: A): void {}
function later(work: () => void): void { work(); }`);
  accepted(lowered);
  expectHir(lowered.text, `
// CHECK: constructor A@{{[0-9]+}}(
// CHECK-NEXT: let x#[[X:[0-9]+]]: i32 = 1
// CHECK-NEXT: const this#[[THIS:[0-9]+]]: A = A { x: x#[[X]], next: none }
// CHECK-NEXT: register@{{[0-9]+}}(this#[[THIS]])
// CHECK-NEXT: if (on#{{[0-9]+}}) {
// CHECK-NEXT: return this#[[THIS]]
// CHECK-NEXT: }
// CHECK-NEXT: later@{{[0-9]+}}(lambda(
// CHECK-NEXT: return this#[[THIS]]
// CHECK: register@{{[0-9]+}}(this#[[THIS]])
`);
});

test("a field that is assigned in a branch has its local before the statement", () => {
  const lowered = lowerSource(`export class A {
  x: i32;
  y: i32;
  next: A | undefined;
  constructor(on: boolean) {
    if (on) { this.x = 1; } else { this.x = 2; this.next = undefined; }
    this.y = this.x + 1;
    this.y += 1;
    this.step();
    this.y = 5;
  }
  step(): void {}
}`);
  accepted(lowered);
  expectHir(lowered.def("A"), `
// CHECK: let x#[[X:[0-9]+]]: i32{{$}}
// CHECK-NEXT: let next#[[N:[0-9]+]]: A | undefined = none
// CHECK-NEXT: if (on#{{[0-9]+}}) {
// CHECK-NEXT: x#[[X]] = 1
// CHECK: let y#[[Y:[0-9]+]]: i32 = x#[[X]] + 1
// CHECK-NEXT: y#[[Y]] += 1
// CHECK-NEXT: const this#[[THIS:[0-9]+]]: A = A { x: x#[[X]], y: y#[[Y]], next: next#[[N]] }
// CHECK-NEXT: A.step@{{[0-9]+}}(this#[[THIS]])
// CHECK-NEXT: this#[[THIS]].y = 5
// CHECK-NEXT: return this#[[THIS]]
`);
});

test("one branch is not every path", () => {
  lowerRejected(`export class A {
  x: i32;
  constructor(on: boolean) {
    if (on) this.x = 1;
    this.step(); // @error MT2011 "before \`x\` has a value"
    this.x = 2;
  }
  step(): void {}
}
export class B {
  x: i32;
  constructor(on: boolean) {
    if (on) { this.x = 1; } else { throw new Error("off"); }
    this.step();
  }
  step(): void {}
}`);
});

test("a `return` before the object exists makes it there", () => {
  const lowered = lowerSource(`export class A {
  x: i32 = 1;
  constructor(on: boolean) { if (on) return; run(); }
}
function run(): void {}`);
  accepted(lowered);
  expectHir(lowered.def("A"), `
// CHECK: let x#[[X:[0-9]+]]: i32 = 1
// CHECK-NEXT: if (on#{{[0-9]+}}) {
// CHECK-NEXT: return A { x: x#[[X]] }
// CHECK-NEXT: }
// CHECK-NEXT: run@{{[0-9]+}}()
// CHECK-NEXT: return A { x: x#[[X]] }
`);
});

test("the object cannot be used before every field has a value on every path", () => {
  lowerRejected(`export class A {
  x: i32;
  constructor(on: boolean) {
    use(this); // @error MT2011 "before \`x\` has a value"
    this.x = 1;
    use(this);
  }
}
export class B {
  run = () => { useB(this); }; // @error MT2011 "before the object exists"
}
function use(a: A): void {}
function useB(b: B): void {}`);
});

test("a constructor does not choose another object", () => {
  lowerRejected(`export class A {
  constructor(other: A) { return other; } // @error MT2001 "constructor that returns a value"
}`);
});

test("an initialiser without an annotation that depends on a type parameter needs one", () => {
  lowerRejected(`export class A<T> {
  kept = pass(1);
  same = (value: T) => value;
  count = (value: T) => 1; // @error MT2009 "type parameter of the class"
}
function pass(n: i32): i32 { return n; }`);
});

test("the end of a constructor that is not reached makes no object", () => {
  const lowered = lowerSource(`export class Never { x: i32; constructor() { throw new Error("no"); } }`);
  accepted(lowered);
  expectHir(lowered.def("Never"), `
// CHECK: constructor Never@{{[0-9]+}}(): Never {
// CHECK-NEXT: throw "no"
// CHECK-NEXT: }
`);
});

test("an assignment in a loop counts where the constructor returns, and in a `do` also before that", () => {
  const lowered = lowerSource(`export class Found {
  x: i32;
  constructor(n: i32) { while (true) { if (n > 1) { this.x = n; break; } n++; } }
}
export class Once {
  y: i32;
  constructor() { do { this.y = 1; } while (false); this.step(); }
  step(): void {}
}`);
  accepted(lowered);
  expectHir(lowered.def("Found"), `
// CHECK: let x#[[X:[0-9]+]]: i32{{$}}
// CHECK-NEXT: while (true) {
// CHECK: return Found { x: x#[[X]] }
`);
  expectHir(lowered.def("Once"), `// CHECK: const this#{{[0-9]+}}: Once = Once { y: y#`);
});

test("an object cannot hold a function that holds the object", () => {
  lowerRejected(`export class A {
  items: i32[] = [];
  count: () => i32;
  constructor() {
    this.count = () => this.items.length; // @error MT2011 "before \`count\` has a value"
  }
}`);
});

test("the uses of `this` in one initialiser are one error", () => {
  lowerRejected(`class A {
  x: i32 = 1;
  y: i32 = 2;
  f: () => i32 = () => this.x + this.y; // @error MT2011 "before the object exists"
  g: () => i32 = () => this.x * this.y; // @error MT2011 "before the object exists"
}
export const a = new A();`);
});
