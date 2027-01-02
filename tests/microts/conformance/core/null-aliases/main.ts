// A name of an object in a place that can hold `null` is the object: a write through the name
// is a write of the place.
import type { i32 } from "@pocketjs/framework/solid/std";

interface Leaf {
  value: i32;
}
interface Holder {
  leaf: Leaf | null;
  both?: Leaf | null;
  readonly children: (Leaf | null)[];
}

const holder = (value: i32): Holder => ({ leaf: { value }, both: { value: value + 1 }, children: [{ value: value + 2 }, null] });

export function case_written_after_test(): Holder {
  const own = holder(1);
  const { leaf } = own;
  if (leaf !== null) leaf.value = 10;
  return own;
}

export function case_written_through_the_field(): Holder {
  const own = holder(1);
  if (own.leaf !== null) own.leaf.value += 5;
  if (own.both) own.both.value += 5;
  if (own.both != null) own.both.value += 5;
  own.leaf!.value *= 2;
  return own;
}

export function case_field_of_both(): Holder {
  const own = holder(1);
  const { both } = own;
  if (both !== undefined && both !== null) both.value = 20;
  return own;
}

export function case_early_return(): Holder[] {
  const grow = (own: Holder): void => {
    const { both } = own;
    if (both == null) return;
    both.value *= 3;
  };
  const full = holder(1);
  const empty: Holder = { leaf: null, both: null, children: [] };
  grow(full);
  grow(empty);
  return [full, empty];
}

export function case_element(): Holder {
  const own = holder(1);
  const first = own.children[0];
  if (first) first.value = 30;
  const second = own.children[1];
  if (second) second.value = 31;
  for (const child of own.children) if (child !== null) child.value++;
  return own;
}

export function case_found_element(): Holder {
  const own = holder(1);
  const found = own.children.find((child) => child !== null && child.value === 3);
  if (found) found.value = 33;
  return own;
}

const write = (leaf: Leaf | null, value: i32): boolean => {
  if (leaf === null) return false;
  leaf.value = value;
  return true;
};

export function case_mut_parameter(): boolean[] {
  const own = holder(1);
  const local: Leaf = { value: 0 };
  const empty: Holder = { leaf: null, children: [] };
  const done = [write(own.leaf, 40), write(local, 41), write(null, 42), write(empty.leaf, 43)];
  return [...done, own.leaf?.value === 40, local.value === 41, empty.leaf === null];
}

export function case_mut_parameter_shows_in_the_caller(): Holder {
  const own = holder(1);
  write(own.leaf, 50);
  return own;
}

const addTo = (list: i32[] | null, value: i32): void => {
  list?.push(value);
};

export function case_mut_array_parameter(): i32[] {
  const list: i32[] = [1];
  addTo(list, 2);
  addTo(null, 3);
  return list;
}

const writeBoth = (leaf: Leaf | null | undefined, value: i32): string => {
  if (leaf === undefined) return "undefined";
  if (leaf === null) return "null";
  leaf.value = value;
  return "written";
};

export function case_mut_parameter_of_both(): string[] {
  const own = holder(1);
  const empty: Holder = { leaf: null, children: [] };
  const cleared: Holder = { leaf: null, both: null, children: [] };
  const done = [writeBoth(own.both, 60), writeBoth(empty.both, 61), writeBoth(cleared.both, 62)];
  return [...done, `${own.both?.value}`];
}

const firstLeaf = (own: Holder): Leaf | null => own.leaf;
const childAt = (own: Holder, index: i32): Leaf | null => own.children[index] ?? null;

export function case_returned_place(): Holder {
  const own = holder(1);
  const leaf = firstLeaf(own);
  if (leaf !== null) leaf.value = 70;
  return own;
}

export function case_returned_element(): i32[] {
  const own = holder(1);
  const read = (index: i32): i32 => childAt(own, index)?.value ?? -1;
  return [read(0), read(1), read(2)];
}

const pick = (own: Holder, wanted: i32): Leaf | null => {
  if (wanted === 0) return null;
  return own.leaf;
};

export function case_returned_place_or_null(): Holder {
  const own = holder(1);
  const none = pick(own, 0);
  if (none) none.value = 80;
  const leaf = pick(own, 1);
  if (leaf) leaf.value = 81;
  return own;
}

// `x ?? null` and `x ?? undefined` change the absent value and name the same object.

export function case_absent_value_changed(): Holder {
  const own = holder(1);
  const leaf = own.both ?? null;
  if (leaf !== null) leaf.value = 100;
  const other = own.leaf ?? undefined;
  if (other !== undefined) other.value = 101;
  write(own.children[0] ?? null, 102);
  write(own.children[5] ?? null, 103);
  return own;
}

const find = (own: Holder, value: i32): Leaf | null => own.children.find((child) => child?.value === value) ?? null;

export function case_returned_with_another_absent_value(): boolean[] {
  const own = holder(1);
  const found = find(own, 3);
  if (found) found.value = 110;
  const missing = find(own, 4);
  return [missing === null, own.children[0]?.value === 110];
}

export function case_replaced_by_null(): Holder {
  const own = holder(1);
  own.leaf = null;
  own.children[0] = null;
  own.both = null;
  return own;
}

export function case_moved_out(): (Leaf | null)[] {
  const own = holder(1);
  const { leaf } = own;
  own.leaf = null;
  if (leaf !== null) leaf.value = 90;
  return [leaf, own.leaf];
}

let selected: Leaf | null = null;

export function case_module_variable(): i32[] {
  const before = selected === null ? 0 : 1;
  selected = { value: 1 };
  selected.value = 2;
  const now = selected;
  now.value++;
  return [before, selected.value];
}

export function case_module_variable_kept(): Leaf | null {
  if (selected !== null) selected.value *= 2;
  return selected;
}

// ---------------------------------------------------------------- results

const bothOf = (own: Holder): Leaf | null | undefined => own.both;
const widened = (own: Holder): Leaf | null | undefined => own.leaf;
const child = (own: Holder, index: i32): Leaf | null | undefined => own.children[index];

export function case_returned_place_of_both(): Holder {
  const own = holder(1);
  const both = bothOf(own);
  if (both) both.value = 7;
  const again = bothOf(own);
  if (again !== undefined && again !== null) again.value++;
  const leaf = widened(own);
  if (leaf) leaf.value = 8;
  return own;
}

export function case_returned_element_of_both(): boolean[] {
  const own = holder(1);
  const first = child(own, 0);
  if (first) first.value = 7;
  return [child(own, 1) === null, child(own, 2) === undefined, own.children[0]?.value === 7];
}

const fill = (own: Holder): Leaf => (own.both ??= { value: 50 });

export function case_returned_filled_field(): Holder[] {
  const full = holder(1);
  const cleared: Holder = { leaf: null, both: null, children: [] };
  const empty: Holder = { leaf: null, children: [] };
  fill(full).value++;
  fill(cleared).value++;
  const made = fill(empty);
  made.value += 2;
  return [full, cleared, empty];
}

const ensured = (leaf?: Leaf | null): Leaf => {
  leaf ??= { value: 3 };
  leaf.value++;
  return leaf;
};

export function case_returned_filled_parameter(): i32[] {
  const own = holder(1);
  const result = ensured(own.both).value;
  return [result, own.both!.value, ensured().value, ensured(null).value];
}

export function case_reassigned_parameter(): i32[] {
  const clear = (leaf: Leaf | null | undefined): i32 => {
    const old = leaf?.value ?? 0;
    leaf = null;
    return leaf === null ? old : -1;
  };
  const own = holder(1);
  return [clear(own.both), clear(own.leaf), clear(null), own.both!.value];
}

// ---------------------------------------------------------------- objects that leave their place

export function case_removed_elements(): (Leaf | null | undefined)[] {
  const own = holder(1);
  const last = own.children.pop();
  const first = own.children.pop();
  const none = own.children.pop();
  if (first) first.value = 4;
  return [last, first, none];
}

export function case_swapped_with_an_element(): (Leaf | null)[] {
  const own = holder(1);
  const { leaf } = own;
  own.leaf = own.children[0] ?? null;
  own.children[0] = leaf;
  return [own.leaf, ...own.children];
}

// ---------------------------------------------------------------- the legal forms of the programs the compiler rejects

export function case_nullable_argument(): i32 {
  // The callee that writes is given the field, which has the type of its parameter.
  const own: { leaf?: Leaf | null } = { leaf: { value: 1 } };
  writeBoth(own.leaf, 2);
  return own.leaf?.value ?? -1;
}

export function case_nullable_elements(): i32[] {
  const plain: i32[] = [1];
  const length = plain.length;
  const open: (i32 | null)[] = plain;
  open.push(null);
  return [length, open.length];
}

export function case_nullable_field(): i32 {
  const first: Holder = { leaf: { value: 1 }, children: [] };
  if (first.leaf !== null) first.leaf.value = 9;
  const second: Holder = { leaf: first.leaf, children: [] };
  return second.leaf?.value ?? 0;
}
