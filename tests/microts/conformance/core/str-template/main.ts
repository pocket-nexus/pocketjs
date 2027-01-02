import type { f64, i32, i64, i8, u32, u8 } from "@pocketjs/framework/solid/std";

type Direction = "left" | "right";

interface Player {
  name: string;
  hp: i32;
  title?: string;
}

export function case_integers(): string {
  const a: i8 = -7;
  const b: u8 = 255;
  const c: i32 = -2147483648;
  const d: u32 = 4294967295;
  const e: i64 = -9007199254740991;
  return `${a} ${b} ${c} ${d} ${e}`;
}

export function case_float(): string {
  const x: f64 = 2.50;
  const whole: f64 = 3;
  return `${x} ${whole} ${x / 3}`;
}

export function case_boolean(): string {
  const on = true;
  return `${on} ${!on}`;
}

export function case_string(): string {
  const name = "掌机";
  return `[${name}] [${""}] [${"😀"}]`;
}

export function case_enum(): string {
  const direction: Direction = "left";
  return `turn ${direction}`;
}

export function case_undefined(): string {
  const absent: i32 | undefined = undefined;
  const present: i32 | undefined = 4;
  return `${absent} ${present}`;
}

export function case_optional_property(): string[] {
  const players: Player[] = [
    { name: "ada", hp: 3 },
    { name: "bob", hp: 5, title: "sir" },
  ];
  return players.map((player) => `${player.title} ${player.name}:${player.hp}`);
}

export function case_array(): string {
  const values: i32[] = [1, 2, 3];
  const empty: i32[] = [];
  return `<${values}> <${empty}>`;
}

export function case_expressions(): string {
  const n: i32 = 6;
  return `${n + 1}, ${n > 5 ? "big" : "small"}, ${n * n}`;
}

export function case_nested(): string {
  const count: i32 = 2;
  return `You have ${count > 0 ? `${count} item${count === 1 ? "" : "s"}` : "nothing"}.`;
}

export function case_multiline(): string {
  const body = "text";
  return `first
  ${body}
last`;
}

export function case_escapes(): string {
  return `\`quoted\` \${not} tab\tnew\nline \u00e9 \u{1F600} \x41 \\`;
}

export function case_without_parts(): string[] {
  return [``, `plain`];
}

export function case_method_calls_inside(): string {
  const name = "ada";
  return `${name.toUpperCase()}-${name.length}-${name.slice(1)}`;
}
