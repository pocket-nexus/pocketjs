// The key of a record is a variable or a field that another function assigns. The type the
// checker gives the key after the call is the one of an earlier value.
import type { i32 } from "@pocketjs/framework/solid/std";

type Side = "left" | "right";
type Slot = Side | "none";

const sizes = (): Record<Side, i32> => ({ left: 1, right: 2 });

export function case_variable(): i32 {
  const table = sizes();
  let side: Side = "left";
  const turn = (): void => {
    side = "right";
  };
  turn();
  return table[side];
}

class Door {
  side: Side = "left";

  turn(): void {
    this.side = "right";
  }

  size(table: Record<Side, i32>): i32 {
    this.side = "left";
    const before = table[this.side];
    this.turn();
    return before * 10 + table[this.side];
  }
}

export function case_field(): i32 {
  return new Door().size(sizes());
}

let current: Side = "left";
function select(side: Side): void {
  current = side;
}

export function case_module_variable(): i32 {
  current = "left";
  select("right");
  return sizes()[current];
}

export function case_write(): string {
  const table = sizes();
  let side: Side = "left";
  const turn = (): i32 => {
    side = "right";
    return 5;
  };
  const size = turn();
  table[side] = size;
  table[side] += 10;
  table[side]++;
  return `${table.left} ${table.right}`;
}

// A key that is tested has fewer values than its type, and the record has a property for each.
function sizeOf(slot: Slot, table: Record<Side, i32>): i32 {
  return slot === "none" ? 0 : table[slot];
}

export function case_tested_parameter(): i32 {
  return sizeOf("left", sizes()) * 100 + sizeOf("right", sizes()) * 10 + sizeOf("none", sizes());
}

export function case_tested_in_a_loop(): i32 {
  const table = sizes();
  let slot: Slot = "left";
  let sum: i32 = 0;
  for (let i: i32 = 0; i < 3; i++) {
    if (slot !== "none") sum = sum * 10 + table[slot];
    slot = slot === "left" ? "right" : "none";
  }
  return sum;
}

// The properties have different types, and no code assigns the parameter.
function describe(key: "count" | "label", entry: { count: i32; label: string }): string {
  return key === "count" ? `${entry[key] + 1}` : `${entry[key]}!`;
}

export function case_properties_of_two_types(): string {
  const entry = { count: 1, label: "one" };
  return describe("count", entry) + describe("label", entry);
}

type Shape = { kind: "circle"; radius: i32 } | { kind: "square"; width: i32 };
const sides: Record<Shape["kind"], i32> = { circle: 0, square: 4 };

export function case_discriminant(): i32 {
  const square: Shape = { kind: "square", width: 2 };
  let shape: Shape = square;
  const round = (): void => {
    shape = { kind: "circle", radius: 1 };
  };
  const before = sides[shape.kind];
  round();
  return before * 10 + sides[shape.kind] + sides[square.kind] * 100;
}

enum Level {
  Low,
  High,
}
const names: Record<Level, string> = { [Level.Low]: "low", [Level.High]: "high" };

export function case_member_of_an_enum(): string {
  let level: Level = Level.Low;
  const raise = (): void => {
    level = Level.High;
  };
  raise();
  return names[level] + names[Level.Low];
}

export function case_position_in_a_tuple(): i32 {
  const pair: [i32, i32] = [4, 5];
  let at: 0 | 1 = 0;
  const next = (): void => {
    at = 1;
  };
  next();
  return pair[at];
}
