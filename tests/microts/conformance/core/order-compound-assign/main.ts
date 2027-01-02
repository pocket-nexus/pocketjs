// A compound assignment reads its target, evaluates the right side and then stores. The right
// side writes the target here, replaces the object that holds it or changes the index: the
// operator gets the value from before, and the result goes to the place that was found first.
import { f64, type f32, type i32, type i64, type u32, type u8 } from "@pocketjs/framework/solid/std";

interface Meter {
  level: i32;
  ratio: f64;
  name: string;
}

let whole: i32 = 0;
let bits: u32 = 0;
let small: u8 = 0;
let wide: i64 = 0;
let single: f32 = 0;
let real: f64 = 0;
let text = "";
let flag = false;
let maybe: i32 | null = null;
let calls: i32 = 0;
let meter: Meter = { level: 0, ratio: 0, name: "" };
let cells: i32[] = [];
let at: i32 = 0;

function setWhole(next: i32, result: i32): i32 {
  whole = next;
  return result;
}

function setBits(next: u32, result: u32): u32 {
  bits = next;
  return result;
}

function setReal(next: f64, result: f64): f64 {
  real = next;
  return result;
}

function setText(next: string, result: string): string {
  text = next;
  return result;
}

export function case_integer_operators(): i32[] {
  const out: i32[] = [];
  whole = 12;
  whole += setWhole(100, 5);
  out.push(whole);
  whole = 12;
  whole -= setWhole(100, 5);
  out.push(whole);
  whole = 12;
  whole *= setWhole(100, 5);
  out.push(whole);
  whole = 12;
  whole %= setWhole(100, 5);
  out.push(whole);
  whole = 12;
  whole <<= setWhole(100, 2);
  out.push(whole);
  whole = -12;
  whole >>= setWhole(100, 2);
  out.push(whole);
  whole = 12;
  whole &= setWhole(3, 10);
  out.push(whole);
  whole = 12;
  whole |= setWhole(64, 3);
  out.push(whole);
  whole = 12;
  whole ^= setWhole(64, 10);
  out.push(whole);
  return out;
}

export function case_unsigned_operators(): u32[] {
  bits = 0xf0000000;
  bits >>>= setBits(1, 28);
  const shifted = bits;
  bits = 7;
  bits += setBits(1000, 1);
  return [shifted, bits];
}

export function case_real_operators(): f64[] {
  const out: f64[] = [];
  real = 9;
  real += setReal(100, 2);
  out.push(real);
  real = 9;
  real -= setReal(100, 2);
  out.push(real);
  real = 9;
  real *= setReal(100, 2);
  out.push(real);
  real = 9;
  real /= setReal(100, 2);
  out.push(real);
  real = 9;
  real %= setReal(100, 2);
  out.push(real);
  real = 9;
  real **= setReal(100, 2);
  out.push(real);
  return out;
}

export function case_other_widths(): string {
  const setSmall = (next: u8): u8 => {
    small = next;
    return 2;
  };
  const setWide = (next: i64): i64 => {
    wide = next;
    return 2;
  };
  const setSingle = (next: f32): f32 => {
    single = next;
    return 2;
  };
  small = 20;
  small += setSmall(90);
  wide = 20;
  wide *= setWide(90);
  single = 1.5;
  single *= setSingle(90);
  return `${small} ${wide} ${single}`;
}

export function case_written_out(): string {
  whole = 1;
  whole = whole + setWhole(10, 1);
  const sum = whole;
  whole = 1;
  whole = setWhole(10, 1) + whole;
  const late = whole;
  real = 8;
  real = real / setReal(100, 2);
  text = "a";
  text = text + setText("b", "c");
  return `${sum} ${late} ${real} ${text}`;
}

export function case_text(): string {
  text = "a";
  text += setText("b", "c");
  const first = text;
  text += `${setText("x", "y")}${text}`;
  return `${first} ${text}`;
}

export function case_field_written(): string {
  const set = (): i32 => {
    meter.level = 50;
    meter.ratio = 50;
    meter.name = "late";
    return 2;
  };
  meter = { level: 7, ratio: 7, name: "early" };
  meter.level += set();
  const level = meter.level;
  meter = { level: 7, ratio: 7, name: "early" };
  meter.ratio /= f64(set());
  const ratio = meter.ratio;
  meter = { level: 7, ratio: 7, name: "early" };
  meter.name += set();
  return `${level} ${ratio} ${meter.name} ${meter.level}`;
}

function setCells(index: i32, next: i32): i32 {
  cells[index] = next;
  return 1;
}

export function case_element_written(): i32[] {
  cells = [1, 2, 3];
  cells[1]! += setCells(1, 40);
  at = 2;
  cells[at]! -= setCells(2, 40);
  return cells;
}

export function case_index_changed(): string {
  const move = (): i32 => {
    at = 0;
    return 5;
  };
  cells = [1, 2, 3];
  at = 2;
  cells[at]! += move();
  const first = `${cells.join()} ${at}`;
  at = 1;
  cells[at]! = cells[at]! * move();
  return `${first} ${cells.join()} ${at}`;
}

export function case_index_steps(): string {
  const values: i32[] = [1, 2, 3, 4];
  let i: i32 = 0;
  values[i++]! += i * 10;
  values[i++]! *= i++;
  return `${values.join()} ${i}`;
}

export function case_array_grows(): i32[] {
  const values: i32[] = [1, 2];
  const grow = (): i32 => {
    for (let i: i32 = 0; i < 40; i++) values.push(i);
    return values.length;
  };
  values[0]! += grow();
  return [...values.slice(0, 3), values.length];
}

export function case_captured_local(): string {
  let count: i32 = 3;
  let line = "-";
  const next = (): i32 => {
    count = 30;
    line = "+";
    return 4;
  };
  count *= next();
  const product = count;
  line += next();
  return `${product} ${count} ${line}`;
}

class Account {
  balance: i32 = 10;
  log = "";
  readonly parts: i32[] = [1, 2];

  private reset(): i32 {
    this.balance = 1000;
    this.log = "reset";
    this.parts[0] = 1000;
    return 5;
  }

  run(): string {
    this.balance += this.reset();
    const sum = this.balance;
    this.balance = this.balance - this.reset();
    this.parts[0] = 2;
    this.parts[0]! *= this.reset();
    this.log = "start";
    this.log += this.reset();
    return `${sum} ${this.parts.join()} ${this.log} ${this.balance}`;
  }
}

export function case_through_this(): string {
  return new Account().run();
}

function answer(result: boolean): boolean {
  calls++;
  flag = !result;
  return result;
}

export function case_logical_decided(): string {
  calls = 0;
  flag = false;
  flag &&= answer(true);
  const and = flag;
  flag = true;
  flag ||= answer(false);
  const or = flag;
  maybe = 4;
  maybe ??= setMaybe(9, 1);
  text = "set";
  text ||= setText("other", "unused");
  return `${and} ${or} ${maybe} ${text} ${calls}`;
}

function setMaybe(next: i32 | null, result: i32): i32 {
  calls++;
  maybe = next;
  return result;
}

export function case_logical_evaluated(): string {
  calls = 0;
  flag = true;
  flag &&= answer(false);
  const and = flag;
  flag = false;
  flag ||= answer(true);
  const or = flag;
  maybe = null;
  maybe ??= setMaybe(9, 1);
  text = "";
  text ||= setText("other", "used");
  return `${and} ${or} ${maybe} ${text} ${calls}`;
}

export function case_value_of_the_assignment(): string {
  whole = 2;
  const value = (whole += setWhole(50, 3)) + whole;
  cells = [5];
  const element = (cells[0]! += setCells(0, 70)) * 2;
  return `${value} ${element}`;
}

export function case_nested(): i32 {
  whole = 1;
  whole += (whole += setWhole(10, 2)) * 10;
  return whole;
}
