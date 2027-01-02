// The function writes a parameter that can be absent. A given object is the object of the caller;
// without one the function writes a new object, and a variable of the caller stays undefined.
import type { i32 } from "@pocketjs/framework/solid/std";

interface Box {
  count: i32;
  log: string[];
}

const box = (count: i32): Box => ({ count, log: [] });

function append(line: string, into: string[] = ["start"]): i32 {
  into.push(line);
  return into.length;
}

const lines = (given: boolean): string[] | undefined => (given ? ["own"] : undefined);

export function case_default_omitted(): i32[] {
  return [append("a"), append("b")];
}

export function case_default_with_an_absent_variable(): string {
  const none = lines(false);
  return `${append("a", none)} ${append("b", none)} ${none === undefined}`;
}

export function case_default_with_a_present_variable(): string[] {
  const some = lines(true);
  append("a", some);
  append("b", some);
  return some ?? [];
}

export function case_default_with_an_array(): string[] {
  const own: string[] = [];
  append("a", own);
  append("b", own);
  return own;
}

interface Job {
  name: string;
  log?: string[];
}

export function case_default_with_an_optional_field(): (string[] | undefined)[] {
  const silent: Job = { name: "s" };
  const loud: Job = { name: "l", log: [] };
  append(silent.name, silent.log);
  append(loud.name, loud.log);
  return [silent.log, loud.log];
}

export function case_default_is_made_for_an_absent_argument(): i32[] {
  let made: i32 = 0;
  const make = (): i32[] => {
    made += 1;
    return [made * 10];
  };
  const add = (value: i32, into: i32[] = make()): i32 => {
    into.push(value);
    return into[0]!;
  };
  const own: i32[] = [5];
  return [add(1), add(2, own), add(3, undefined), own.length, made];
}

function collect(value: i32, into?: i32[]): i32 {
  into ??= [];
  into.push(value);
  into.push(into.length);
  return into.length;
}

export function case_assigned_when_absent(): i32[] {
  const own: i32[] = [1];
  const length = collect(7, own);
  return [collect(1), length, collect(2, undefined), ...own];
}

// The function passes its parameter on to another one that writes it.
function appendTwice(line: string, into: string[] = []): i32 {
  append(line, into);
  append(line, into);
  return into.length;
}

export function case_passed_on(): i32[] {
  const own: string[] = ["x"];
  return [appendTwice("a"), appendTwice("b", own), own.length, appendTwice("c", lines(false))];
}

function hit(target?: Box): boolean {
  if (target === undefined) return false;
  target.count += 1;
  target.log.push(`${target.count}`);
  return true;
}

export function case_optional_object(): string {
  const own = box(1);
  const first = hit(own);
  hit(own);
  return `${first} ${hit()} ${hit(undefined)} ${own.count} ${own.log.join("")}`;
}

export function case_optional_object_is_an_element(): i32[] {
  const boxes = [box(1), box(2)];
  hit(boxes[1]);
  hit(boxes[5]);
  for (let i: i32 = 0; i < 3; i++) hit(boxes[i]);
  return boxes.map(({ count }) => count);
}

export function case_optional_object_is_a_field(): (i32 | undefined)[] {
  const state: { selected?: Box; spare?: Box } = { selected: box(10) };
  hit(state.selected);
  hit(state.spare);
  return [state.selected?.count, state.spare?.count];
}

function mark(text: string, target?: Box): void {
  target?.log.push(text);
  if (target) target.count -= 1;
}

export function case_optional_chain(): Box {
  const own = box(0);
  mark("a", own);
  mark("b");
  mark("c", own);
  return own;
}

const hitTwice = (target?: Box): boolean => hit(target) && hit(target);

export function case_optional_object_is_passed_on(): string {
  const own = box(3);
  return `${hitTwice(own)} ${hitTwice()} ${own.count}`;
}

class Recorder {
  total: i32 = 0;

  add(value: i32, counts: i32[] = []): void {
    counts.push(value);
    this.total += counts.length;
  }
}

export function case_method(): i32[] {
  const recorder = new Recorder();
  const own: i32[] = [0, 0];
  recorder.add(1);
  recorder.add(2, own);
  recorder.add(3, own);
  return [recorder.total, ...own];
}
