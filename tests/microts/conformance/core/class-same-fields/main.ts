// Classes with the same fields and different methods: the class of a value decides which
// method runs, whatever the value went through.
import type { i32 } from "@pocketjs/framework/solid/std";

class Metres {
  constructor(public value: i32) {}
  show(): string { return `${this.value} m`; }
  grow(by: i32): void { this.value += by; }
  static unit(): string { return "metre"; }
}

class Feet {
  constructor(public value: i32) {}
  show(): string { return `${this.value} ft`; }
  grow(by: i32): void { this.value += by * 3; }
  static unit(): string { return "foot"; }
}

// Classes without a field have the same fields too.
class On { label(): string { return "on"; } }
class Off { label(): string { return "off"; } }

/** Holds a value of one class. Its own fields are the same for every class. */
class Slot<T> {
  private uses: i32 = 0;
  constructor(private item: T) {}
  get(): T { this.uses += 1; return this.item; }
  set(item: T): void { this.item = item; }
  count(): i32 { return this.uses; }
}

/** The fields of `Slot` with another meaning. */
class Shelf<T> {
  private uses: i32 = 10;
  constructor(private item: T) {}
  get(): T { this.uses -= 1; return this.item; }
  count(): i32 { return this.uses; }
}

interface Amount { readonly value: i32 }

export function case_locals(): string {
  const a = new Metres(3);
  const b = new Feet(3);
  const same = a;
  let last = new Feet(1);
  last = new Feet(7);
  return `${a.show()} ${b.show()} ${same.show()} ${last.show()}`;
}

const showMetres = (x: Metres): string => x.show();
const showFeet = (x: Feet): string => x.show();
function growBoth(a: Metres, b: Feet): void {
  a.grow(1);
  b.grow(1);
}

export function case_parameters(): string {
  const a = new Metres(1);
  const b = new Feet(1);
  growBoth(a, b);
  growBoth(a, b);
  return `${showMetres(a)} ${showFeet(b)} ${showMetres(new Metres(9))} ${showFeet(new Feet(9))}`;
}

export function case_arrays(): string {
  const walls = [new Metres(1), new Metres(2)];
  const boards: Feet[] = [new Feet(1)];
  boards.push(new Feet(2));
  for (const wall of walls) wall.grow(10);
  for (const board of boards) board.grow(10);
  return [...walls.map((x) => x.show()), ...boards.map((x) => x.show())].join(", ");
}

export function case_generic_class(): string {
  const a = new Slot(new Metres(1));
  const b = new Slot<Feet>(new Feet(1));
  a.get().grow(1);
  b.get().grow(1);
  b.set(new Feet(b.get().value + 1));
  const shelf = new Shelf(new Metres(5));
  return `${a.get().show()} ${b.get().show()} ${shelf.get().show()} ${a.count()} ${b.count()} ${shelf.count()}`;
}

function largest<T>(items: readonly T[], size: (item: T) => i32): T | undefined {
  let best: T | undefined = undefined;
  let most: i32 = -1;
  for (const item of items) {
    const own = size(item);
    if (own <= most) continue;
    best = item;
    most = own;
  }
  return best;
}

function read<T extends Amount>(item: T, show: (item: T) => string): string {
  return `${item.value}=${show(item)}`;
}

export function case_generic_functions(): string {
  const wall = largest([new Metres(2), new Metres(4)], (x) => x.value);
  const board = largest([new Feet(2), new Feet(6), new Feet(1)], (x) => x.value);
  return `${wall?.show()} ${board?.show()} ${read(new Metres(3), (x) => x.show())} ${read(new Feet(3), (x) => x.show())}`;
}

export function case_without_fields(): string {
  const on = new On();
  const off = new Off();
  return [on.label(), off.label(), new Slot(on).get().label(), new Slot(off).get().label()].join(" ");
}

export function case_in_fields(): string {
  const pair = { a: new Metres(1), b: new Feet(1) };
  pair.a.grow(4);
  pair.b.grow(4);
  const { a, b } = pair;
  const row: [Metres, Feet] = [new Metres(8), new Feet(8)];
  return `${a.show()} ${b.show()} ${row[0].show()} ${row[1].show()}`;
}

export function case_optional(): string {
  const find = (n: i32): Feet | undefined => (n > 0 ? new Feet(n) : undefined);
  const other = (n: i32): Metres | undefined => (n > 0 ? new Metres(n) : undefined);
  return `${find(1)?.show()} ${find(0)?.show() ?? "none"} ${other(1)?.show()} ${(other(0) ?? new Metres(2)).show()}`;
}

const total = (amounts: readonly Amount[]): i32 => amounts.reduce((sum, amount) => sum + amount.value, 0);
const valueOf = (amount: Amount): i32 => amount.value;

// An object type without methods reads the fields of either class.
export function case_as_data(): i32[] {
  const a = new Metres(4);
  const b = new Feet(5);
  return [valueOf(a), valueOf(b), total([a, b]), total([new Metres(1), { value: 2 }])];
}

export function case_static(): string {
  return `${Metres.unit()} ${Feet.unit()}`;
}

class Loud { constructor(public say: (text: string) => string) {} run(): string { return this.say("loud"); } }
class Quiet { constructor(public say: (text: string) => string) {} run(): string { return this.say("quiet"); } }

export function case_function_fields(): string {
  const loud = new Loud((text) => text.toUpperCase());
  const quiet = new Quiet((text) => `(${text})`);
  const more = [new Loud((text) => `${text}!`), loud];
  return `${loud.run()} ${quiet.run()} ${more.map((x) => x.run()).join()}`;
}
