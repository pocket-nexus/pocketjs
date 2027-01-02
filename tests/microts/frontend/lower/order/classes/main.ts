// The order of field initialisers, accessors and the parts of a write through a setter.
import type { i32 } from "@pocketjs/framework/solid/std";

let trace = "";

function at(name: string, value: i32): i32 {
  trace += name;
  return value;
}

function taken(): string {
  const all = trace;
  trace = "";
  return all;
}

class Box {
  first: i32 = at("f", 1);
  second: i32;
  private held: i32 = at("h", this.first + 1);
  private note?: string;
  static made: i32 = at("m", 0);

  constructor(
    readonly size: i32,
    start: i32 = at("p", 5),
  ) {
    at("c", 0);
    this["second"] = start + this.held;
  }

  get value(): i32 {
    trace += "g";
    return this.held;
  }

  set value(next: i32) {
    trace += "s";
    this.held = next;
  }

  get label(): string | undefined {
    trace += "l";
    return this.note;
  }

  set label(next: string | undefined) {
    trace += "L";
    this.note = next;
  }

  static get count(): i32 {
    trace += "G";
    return Box.made;
  }

  static set count(next: i32) {
    trace += "S";
    Box.made = next;
  }
}

const shared = new Box(3);

function box(name: string): Box {
  trace += name;
  return shared;
}

export function case_construction(): string {
  const before = taken();
  const made = new Box(at("a", 1), at("b", 2));
  return `${before} ${taken()} ${made.first} ${made.second} ${made.size}`;
}

export function case_accessor_assignments(): string {
  box("a").value = at("b", 4);
  box("c").value += at("d", 3);
  const used = (box("e").value = at("f", 6));
  const old = box("i").value++;
  const next = ++box("j")["value"];
  return `${taken()} ${used} ${old} ${next} ${shared.value}`;
}

export function case_accessor_logical(): string {
  const first = (box("a").label ??= "x");
  const second = (box("b").label ??= "y");
  box("c").value &&= at("d", 9);
  box("e").value ||= at("f", 1);
  return `${taken()} ${first} ${second} ${shared.value}`;
}

export function case_static_accessor(): string {
  Box.count += at("a", 2);
  Box.count ||= at("b", 7);
  const seen = (Box.count = at("c", 1));
  return `${taken()} ${seen} ${Box.made}`;
}

export function case_accessor_in_a_pattern(): string {
  const { value, first } = box("a");
  let label: string | undefined;
  ({ label } = box("b"));
  [box("c").value, label] = [at("d", 11), "z"];
  return `${taken()} ${value} ${first} ${label} ${shared.value}`;
}
