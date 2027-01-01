// Fields whose types come from their values, and accessors without annotations.
import type { i32 } from "@pocketjs/framework/solid/std";

class Fields {
  first = 2;
  double = this.first * 2;
  // The type of `count` is asked for before the constructor declares `list`.
  list: i32[] = [this.first, this.double];
  count = this.list.length + 1;
  note?: string;
  copy = this.note;
  constructor(readonly key: i32, start = key + 1) {
    this.first = start;
  }
}

export function case_field_of_an_earlier_field(): string {
  const fields = new Fields(5);
  return `${fields.first} ${fields.double} ${fields.list.join()} ${fields.count} ${fields.copy} ${fields.key}`;
}

class Level {
  private stored = 0;
  get value() {
    return this.stored;
  }
  set value(next) {
    this.stored = next < 0 ? 0 : next;
  }
}

class Box<T extends {}> {
  constructor(private held: T) {}
  get value(): T {
    return this.held;
  }
  set value(next) {
    this.held = next;
  }
}

export function case_setter_without_an_annotation(): string {
  const level = new Level();
  level.value = -4;
  level.value += 3;
  level.value++;
  const box = new Box<i32>(1);
  box.value += 10;
  const text = new Box("a");
  text.value = `${text.value}!`;
  return `${level.value} ${box.value} ${text.value}`;
}

class Size {
  width: i32;
  height: i32;
  constructor(kind: i32) {
    switch (kind) {
      case 0:
        this.width = 1;
        this.height = 2;
        break;
      case 1: {
        this.width = 3;
      }
      default:
        this.width = 5;
        this.height = 4;
    }
    this.grow();
  }
  grow(): void {
    this.width *= 10;
  }
}

export function case_fields_from_a_switch(): string {
  return [0, 1, 2].map((kind) => new Size(kind)).map((size) => `${size.width}x${size.height}`).join();
}
