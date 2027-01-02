// A union with members of its own type, walked by a recursive function.
import type { f64, i32 } from "@pocketjs/framework/solid/std";

type Json = { tag: "number"; value: f64 } | { tag: "array"; items: Json[] };

const leaves = (json: Json): i32 => {
  if (json.tag === "number") return 1;
  let n: i32 = 0;
  for (const item of json.items) n += leaves(item);
  return n;
};

const total = (json: Json): f64 => (json.tag === "number" ? json.value : json.items.reduce((t, item) => t + total(item), 0));

const double = (json: Json): void => {
  if (json.tag === "number") json.value *= 2;
  else for (const item of json.items) double(item);
};

const sample = (): Json => ({
  tag: "array",
  items: [{ tag: "number", value: 1 }, { tag: "array", items: [{ tag: "number", value: 2.5 }, { tag: "array", items: [] }] }],
});

export function case_leaves(): i32 {
  return leaves(sample());
}

export function case_total(): f64 {
  return total(sample());
}

export function case_written(): Json {
  const json = sample();
  double(json);
  return json;
}
