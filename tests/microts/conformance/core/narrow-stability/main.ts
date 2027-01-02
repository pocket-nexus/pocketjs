// A narrowed field, element, variable or accessor keeps its type across code that cannot assign
// it, and has the type of its value again after a second test.
import type { i32 } from "@pocketjs/framework/solid/std";

type Shape = { kind: "circle"; r: i32 } | { kind: "square"; side: i32 } | { kind: "dot" };

const area = (shape: Shape): i32 => (shape.kind === "circle" ? shape.r * shape.r * 3 : shape.kind === "square" ? shape.side * shape.side : 1);

class Canvas {
  shape: Shape = { kind: "circle", r: 2 };
  note: string | undefined = "new";
  moves: i32 = 0;
  shapes: Shape[] = [
    { kind: "circle", r: 1 },
    { kind: "square", side: 2 },
  ];
  selected: i32 = 0;

  move(): void {
    this.moves++;
  }

  grow(): void {
    if (this.shape.kind === "circle") this.shape.r += 10;
    else if (this.shape.kind === "square") this.shape.side += 10;
  }

  swap(): void {
    this.shape = this.shape.kind === "circle" ? { kind: "square", side: this.shape.r } : { kind: "circle", r: 7 };
    this.note = this.note === undefined ? "again" : undefined;
  }

  get current(): Shape | undefined {
    return this.shapes[this.selected];
  }

  /** The call writes another field of the same object. */
  acrossAnotherField(): i32 {
    if (this.shape.kind !== "circle") return -1;
    this.move();
    this.move();
    return this.shape.r + this.moves;
  }

  /** The call writes below the place. */
  acrossAWriteBelow(): i32 {
    if (this.shape.kind !== "circle") return -1;
    this.grow();
    this.shape.r++;
    return this.shape.r;
  }

  testedAgain(): i32[] {
    const out: i32[] = [];
    for (let i = 0; i < 4; i++) {
      if (this.shape.kind === "circle") {
        out.push(this.shape.r);
        this.swap();
        if (this.shape.kind === "circle") out.push(-this.shape.r);
      } else if (this.shape.kind === "square") {
        out.push(this.shape.side * 100);
        this.swap();
      }
    }
    return out;
  }

  presentAgain(): string {
    let out = "";
    if (this.note !== undefined) {
      out += this.note;
      this.swap();
      out += this.note !== undefined ? this.note : "-";
      this.swap();
      if (this.note !== undefined) out += this.note;
    }
    return out;
  }

  bound(): i32 {
    const shape = this.shape;
    if (shape.kind !== "circle") return -1;
    this.swap();
    return shape.r * 1000 + area(this.shape);
  }

  /** The checker sees the assignment after the call. */
  assignedAfterTheCall(): i32 {
    if (this.shape.kind !== "circle") return -1;
    this.swap();
    this.shape = { kind: "circle", r: 9 };
    return this.shape.r;
  }

  inEveryClause(): i32 {
    switch (this.shape.kind) {
      case "circle":
        this.move();
        return this.shape.r;
      case "square":
        this.swap();
        return area(this.shape);
      case "dot":
        return 0;
    }
  }

  acrossAccessor(): i32 {
    if (this.current === undefined || this.current.kind !== "circle") return -1;
    this.move();
    this.swap();
    return this.current.r;
  }
}

export function case_another_field(): i32 {
  return new Canvas().acrossAnotherField();
}

export function case_write_below(): i32 {
  return new Canvas().acrossAWriteBelow();
}

export function case_tested_again(): i32[] {
  return new Canvas().testedAgain();
}

export function case_present_again(): string {
  return new Canvas().presentAgain();
}

export function case_bound_before_the_test(): i32 {
  return new Canvas().bound();
}

export function case_assigned_after_the_call(): i32 {
  return new Canvas().assignedAfterTheCall();
}

export function case_clauses(): i32[] {
  const canvas = new Canvas();
  const first = canvas.inEveryClause();
  canvas.swap();
  return [first, canvas.inEveryClause()];
}

export function case_accessor(): i32 {
  return new Canvas().acrossAccessor();
}

export function case_element_across_an_append(): i32[] {
  const shapes: Shape[] = [{ kind: "circle", r: 5 }];
  if (shapes[0]?.kind !== "circle") return [];
  shapes.push({ kind: "dot" });
  shapes.push({ kind: "square", side: shapes[0].r });
  return [shapes[0].r, shapes.length, area(shapes[2]!)];
}

export function case_element_across_the_next_one(): i32 {
  const counts: (i32 | undefined)[] = [4, 5, 6];
  let total: i32 = 0;
  for (let i: i32 = 0; i + 1 < counts.length; i++) {
    const at = i;
    if (counts[at] !== undefined) {
      counts[at + 1] = undefined;
      total += counts[at];
    }
  }
  return total;
}

let mode: Shape = { kind: "circle", r: 3 };
let ticks: i32 = 0;

function tick(): void {
  ticks++;
}

function change(): void {
  mode = mode.kind === "circle" ? { kind: "dot" } : { kind: "circle", r: ticks };
}

export function case_module_binding(): i32[] {
  const out: i32[] = [];
  for (let i = 0; i < 3; i++) {
    if (mode.kind === "circle") {
      tick();
      out.push(mode.r);
      change();
      if (mode.kind === "circle") out.push(-1);
    } else {
      change();
      out.push(0);
    }
  }
  return out;
}

export function case_callback_that_reads(): i32 {
  const canvas = new Canvas();
  let sum: i32 = 0;
  if (canvas.shape.kind === "circle") {
    [1, 2, 3].forEach((n: i32) => {
      sum += n * area(canvas.shape);
      canvas.moves++;
    });
    return sum + canvas.shape.r + canvas.moves;
  }
  return sum;
}

export function case_best_in_a_callback(): i32 {
  let best: i32 | undefined = undefined;
  [3, 9, 4].forEach((n: i32) => {
    if (best === undefined || n > best) best = n;
  });
  return best ?? -1;
}

export function case_captured_variable_tested_again(): i32[] {
  let left: i32 | undefined = 2;
  const take = (): void => {
    left = left !== undefined && left > 0 ? left - 1 : undefined;
  };
  const out: i32[] = [];
  while (left !== undefined) {
    out.push(left);
    take();
  }
  return out;
}

interface Node {
  value: i32;
  next?: Node;
}

/** A variable that moves along a list: the value it gets is read before it changes. */
export function case_cursor(): i32 {
  const head: Node = { value: 1, next: { value: 2, next: { value: 3 } } };
  let sum: i32 = 0;
  let at: Node | undefined = head;
  while (at !== undefined) {
    sum = sum * 10 + at.value;
    at = at.next;
  }
  return sum;
}

interface Holder {
  inner?: { shape: Shape };
  count: i32;
}

const isCircle = (shape: Shape): shape is { kind: "circle"; r: i32 } => shape.kind === "circle";

function replaceInner(holder: Holder): void {
  holder.inner = { shape: { kind: "circle", r: holder.count } };
}

export function case_behind_an_optional_field(): i32[] {
  const holder: Holder = { inner: { shape: { kind: "circle", r: 1 } }, count: 8 };
  if (holder.inner?.shape.kind !== "circle") return [];
  holder.count++;
  const before = holder.inner.shape.r;
  replaceInner(holder);
  if (holder.inner === undefined || !isCircle(holder.inner.shape)) return [before];
  return [before, holder.inner.shape.r];
}
