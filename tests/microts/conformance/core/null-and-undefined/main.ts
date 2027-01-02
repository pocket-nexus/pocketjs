// A place that admits `undefined` and `null` has three states.
import type { i32 } from "@pocketjs/framework/solid/std";

interface Entry {
  readonly name: string;
  note?: string | null;
}

const state = (value: i32 | null | undefined): string => (value === undefined ? "undefined" : value === null ? "null" : `${value}`);

export function case_three_states(): string[] {
  return [state(undefined), state(null), state(0)];
}

export function case_stored(): (i32 | null | undefined)[] {
  return [undefined, null, 1];
}

export function case_optional_property(): Entry[] {
  return [{ name: "left out" }, { name: "undefined", note: undefined }, { name: "null", note: null }, { name: "text", note: "n" }];
}

export function case_property_states(): string[] {
  const show = ({ note }: Entry): string => (note === undefined ? "-" : note === null ? "0" : note);
  return [show({ name: "a" }), show({ name: "b", note: null }), show({ name: "c", note: "x" })];
}

export function case_property_changes(): (string | null | undefined)[] {
  const entry: Entry = { name: "e" };
  const seen: (string | null | undefined)[] = [entry.note];
  entry.note = null;
  seen.push(entry.note);
  entry.note = "text";
  seen.push(entry.note);
  entry.note = undefined;
  seen.push(entry.note);
  return seen;
}

const withDefault = (value: i32 | null = 5): string => `${value}`;

export function case_default_for_undefined_only(): string[] {
  return [withDefault(), withDefault(undefined), withDefault(null), withDefault(1)];
}

const nullDefault = (value: i32 | null = null): i32 | null => value;

export function case_default_null(): (i32 | null)[] {
  return [nullDefault(), nullDefault(undefined), nullDefault(null), nullDefault(2)];
}

const optional = (value?: i32 | null): string => state(value);

export function case_optional_parameter(): string[] {
  return [optional(), optional(undefined), optional(null), optional(3)];
}

export function case_destructured_default(): string[] {
  const show = ({ note = "default" }: Entry): string => `${note}`;
  return [show({ name: "a" }), show({ name: "b", note: null }), show({ name: "c", note: "x" })];
}

export function case_narrow_removes_one(): string[] {
  const notUndefined = (value: i32 | null | undefined): i32 | null => (value !== undefined ? value : -1);
  const notNull = (value: i32 | null | undefined): i32 | undefined => (value !== null ? value : -1);
  const given = [undefined, null, 4];
  return given.map((value) => `${notUndefined(value)} ${notNull(value)}`);
}

export function case_loose_removes_both(): i32[] {
  const or = (value: i32 | null | undefined): i32 => (value == null ? -1 : value + 1);
  const and = (value: i32 | null | undefined): i32 => (value != undefined ? value + 1 : -1);
  return [or(undefined), or(null), or(1), and(undefined), and(null), and(1)];
}

export function case_truth_removes_both(): i32[] {
  const show = (value: i32 | null | undefined): i32 => (value ? value : -1);
  return [show(undefined), show(null), show(0), show(2)];
}

export function case_typeof(): string[] {
  const show = (value: string | null | undefined): string => {
    if (typeof value === "undefined") return "u";
    if (typeof value === "object") return "n";
    return value;
  };
  return [show(undefined), show(null), show("s")];
}

export function case_switch(): string[] {
  const show = (value: i32 | null | undefined): string => {
    switch (value) {
      case undefined:
        return "u";
      case null:
        return "n";
      case 1:
        return "one";
    }
    return "many";
  };
  return [show(undefined), show(null), show(1), show(2)];
}

export function case_equality(): boolean[] {
  const values: (i32 | null | undefined)[] = [undefined, null, 1];
  const found: boolean[] = [];
  for (const a of values) for (const b of values) found.push(a === b);
  return found;
}

export function case_explicit_conversion(): string[] {
  const toNull = (value: i32 | undefined): i32 | null => value ?? null;
  const toUndefined = (value: i32 | null): i32 | undefined => value ?? undefined;
  return [`${toNull(undefined)}`, `${toNull(1)}`, `${toUndefined(null)}`, `${toUndefined(2)}`];
}

export function case_widened(): string[] {
  const some: i32 = 1;
  const orNull: i32 | null = some;
  const orBoth: i32 | null | undefined = orNull;
  const none: i32 | null = null;
  const noneOfBoth: i32 | null | undefined = none;
  const orUndefined: i32 | undefined = undefined;
  const missing: i32 | null | undefined = orUndefined;
  return [state(orBoth), state(noneOfBoth), state(missing)];
}

export function case_array_reads(): string[] {
  const row: (i32 | null)[] = [1, null];
  const [first, second, third] = row;
  return [state(row[0]), state(row[1]), state(row[2]), state(row.at(-1)), state(first), state(second), state(third)];
}

export function case_array_searches(): string[] {
  const row: (i32 | null)[] = [1, null, 3];
  return [state(row.find((value) => value === null)), state(row.find((value) => value === 9)), state(row.pop()), state(row.pop()), state(row.pop()), state(row.pop())];
}

// ---------------------------------------------------------------- generics

const isUndefined = <T>(value: T): boolean => value === undefined;
const isNull = <T>(value: T): boolean => value === null;
const isNothing = <T>(value: T): boolean => value == null;

export function case_generic_tests(): boolean[] {
  return [isUndefined<i32>(1), isUndefined<i32 | undefined>(undefined), isUndefined<i32 | null>(null), isNull<i32>(1), isNull<i32 | undefined>(undefined), isNull<i32 | null>(null)];
}

export function case_generic_tests_of_both(): boolean[] {
  const all: (i32 | null | undefined)[] = [undefined, null, 1];
  return [...all.map((value) => isUndefined(value)), ...all.map((value) => isNull(value)), ...all.map((value) => isNothing(value))];
}

const orNull = <T>(value: T | undefined): T | null => (value === undefined ? null : value);

export function case_generic_result(): string[] {
  return [`${orNull<i32>(undefined)}`, `${orNull<i32>(1)}`, `${orNull<i32 | null>(undefined)}`, `${orNull<i32 | null>(null)}`];
}

const present = <T>(value: T | null, fallback: T): T => (value !== null ? value : fallback);

export function case_generic_instances(): (i32 | null | undefined)[] {
  return [present<i32>(null, 1), present<i32>(2, 1), present<i32 | undefined>(undefined, 3), present<i32 | undefined>(null, 3), present<i32 | null>(null, 4)];
}

class Slot<T> {
  value: T | null = null;
  set(value: T): void {
    this.value = value;
  }
  take(): T | null {
    const { value } = this;
    this.value = null;
    return value;
  }
}

export function case_generic_class(): (i32 | null | undefined)[] {
  const plain = new Slot<i32>();
  const open = new Slot<i32 | undefined>();
  plain.set(1);
  open.set(undefined);
  return [plain.take(), plain.take(), open.take(), open.take()];
}

const same = <T>(a: T, b: T): boolean => a === b;

export function case_generic_equality(): boolean[] {
  return [same(null, null), same<i32 | null>(null, 1), same<i32 | null | undefined>(null, undefined), same<null | undefined>(null, undefined), same<null | undefined>(null, null)];
}

const fill = <T>(box: { value?: T | null }, value: T): T => (box.value ??= value);

export function case_generic_assignment(): (i32 | null | undefined)[] {
  const cleared: { value?: i32 | null } = { value: null };
  const empty: { value?: i32 | null | undefined } = {};
  return [fill<i32>(cleared, 4), cleared.value, fill<i32 | undefined>(empty, undefined), empty.value];
}

const firstOr = <T>(values: T[], other: T | null): T | null => values[0] ?? other;

export function case_generic_coalesce(): (i32 | null | undefined)[] {
  return [firstOr<i32>([], null), firstOr<i32>([1], null), firstOr<i32 | undefined>([undefined], 2), firstOr<i32 | null>([null], 3), firstOr<i32 | undefined>([undefined], undefined)];
}

export function case_equality_of_different_types(): boolean[] {
  const a = (x: i32 | null, y: i32 | undefined): boolean => x === y;
  const b = (x: i32 | null, y: i32 | null | undefined): boolean => x === y;
  const loose = (x: i32 | null, y: i32 | null | undefined): boolean => x == y;
  return [a(1, 1), a(null, undefined), a(null, 1), b(null, undefined), b(null, null), b(2, 2), loose(null, undefined), loose(null, null), loose(1, 1), loose(1, null), loose(null, 1)];
}

export function case_state_kept_by_a_closure(): string[] {
  let current: i32 | null | undefined;
  const step = (): void => {
    current = current === undefined ? null : current === null ? 1 : undefined;
  };
  const seen: string[] = [];
  for (let i = 0; i < 4; i++) {
    step();
    seen.push(state(current));
  }
  return seen;
}

export function case_null_or_undefined(): string[] {
  const values: (null | undefined)[] = [null, undefined];
  return [...values.map((value) => `${value}`), `${values.indexOf(undefined)}`, values.join()];
}

export function case_spread(): Entry[] {
  const base: Entry = { name: "base", note: "n" };
  const part: { note?: string | null } = { note: null };
  const empty: { note?: string | null } = {};
  return [{ ...base, note: null }, { ...base, ...part }, { ...base, ...empty }];
}
