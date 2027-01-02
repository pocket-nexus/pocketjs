// A newtype over a text has the members of a text, and a value of a newtype is the operand of a `switch`.
import { codePoints, type f64, type i32 } from "@pocketjs/framework/solid/std";

type UserId = i32 & { readonly __newtype?: "UserId" };
type Name = string & { readonly __newtype?: "Name" };
type Flag = boolean & { readonly __newtype?: "Flag" };
type Meters = f64 & { readonly __newtype?: "Meters" };
type Side = ("left" | "right") & { readonly __newtype?: "Side" };

const KEY: UserId = 2;

function idOf(value: i32): UserId {
  return value;
}

function nameOf(value: string): Name {
  return value;
}

function flagOf(value: boolean): Flag {
  return value;
}

function sideOf(isLeft: boolean): Side {
  return isLeft ? "left" : "right";
}

function found(value: i32): UserId | undefined {
  return value > 0 ? value : undefined;
}

function named(value: boolean): Name | undefined {
  return value ? "xy" : undefined;
}

function wordOf(id: UserId): string {
  switch (id) {
    case 1: return "one";
    case 2: return "two";
    default: return "many";
  }
}

export function case_switch_number(): string {
  return [idOf(1), idOf(2), idOf(3)].map((id) => wordOf(id)).join();
}

function letterOf(name: Name): string {
  switch (name) {
    case "a": return "A";
    case "b":
    case "c": return "BC";
    default: return "-";
  }
}

export function case_switch_text(): string {
  return letterOf("a") + letterOf(nameOf("c")) + letterOf("d");
}

export function case_switch_flag(): string {
  let word = "";
  switch (flagOf(false)) { case true: word = "on"; break; case false: word = "off"; break; }
  return word;
}

export function case_switch_fraction(): string {
  const length: Meters = 1.5;
  switch (length) {
    case 2: return "two";
    case 1.5: return "one and a half";
    default: return "other";
  }
}

export function case_switch_side(): string {
  let word = "";
  switch (sideOf(true)) { case "left": word = "L"; break; case "right": word = "R"; break; }
  return word;
}

function presence(id: UserId | undefined): string {
  switch (id) {
    case undefined: return "none";
    case 1: return "first";
    default: return "other";
  }
}

export function case_switch_optional(): string {
  return [presence(found(0)), presence(found(1)), presence(found(2))].join();
}

export function case_switch_falls_through(): i32 {
  let sum: i32 = 0;
  switch (idOf(2)) {
    case 1: sum += 1;
    case 2: sum += 2;
    case 3: sum += 4; break;
    default: sum = 9;
  }
  return sum;
}

export function case_switch_constant(): string {
  switch (idOf(2)) { case KEY: return "key"; default: return "no"; }
}

export function case_switch_variable(): string {
  const key = idOf(2);
  switch (idOf(2)) { case key: return "key"; default: return "no"; }
}

export function case_methods(): string {
  const name: Name = "abc";
  return name.toUpperCase() + name.slice(1) + name.charAt(0) + name.repeat(2) + name.padStart(5, "-");
}

export function case_searches(): i32[] {
  const name: Name = "abc";
  return [name.length, name.indexOf("c"), name.charCodeAt(1), name.startsWith("a") ? 1 : 0, name.includes(name) ? 1 : 0];
}

export function case_characters(): string {
  const name: Name = "abc";
  const last: i32 = 2;
  return `${name[1] ?? ""}${name[last] ?? ""}${name[3] ?? "!"}`;
}

export function case_iterated(): string {
  const name: Name = "abc";
  let out = "";
  for (const character of name) out = character + out;
  return out;
}

export function case_taken_apart(): string {
  const name: Name = "abc";
  const [first, second] = name;
  return `${first}${second}${[...name, "d"].length}${Array.from(name).length}`;
}

export function case_split(): string[] {
  const name: Name = "a,b";
  return name.split(",");
}

export function case_order(): boolean[] {
  const a: Name = "a";
  const b: Name = "b";
  return [a < b, a > "b", a === "a", a === b];
}

export function case_optional_members(): string {
  return `${named(true)?.length ?? 0}${named(false)?.length ?? 0}${named(true)?.toUpperCase() ?? "-"}${named(false)?.toUpperCase() ?? "-"}`;
}

export function case_as_argument(): string {
  const name: Name = "abc";
  const part: Name = "b";
  return name.replace(part, "X").concat(name);
}

export function case_appended(): string {
  let out = "x";
  const name: Name = "abc";
  out += name;
  return out;
}

export function case_read_as_number(): f64 {
  const name: Name = "12";
  return Number(name);
}

export function case_code_points(): i32[] {
  const name: Name = "ab";
  return codePoints(name);
}

export function case_field(): i32 {
  const user = { name: nameOf("abcd") };
  return user.name.length;
}

export function case_of_a_literal_set(): string {
  const side = sideOf(false);
  return `${side.length}${side.toUpperCase()}${side[0]}`;
}

export function case_literal_set_as_text(): string {
  const side: Side = "left";
  const plain: "left" | "right" = side;
  return side === "left" ? plain : "no";
}
