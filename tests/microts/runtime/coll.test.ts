import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { collectionsFixture, COLLECTIONS_FIXTURE, COMMITTED } from "./coll.ts";
import { KEY_KINDS } from "./coll-keys.ts";
import { sequence } from "./coll-sequence.ts";

const lines = collectionsFixture().trimEnd().split("\n");

test("the committed sequences are what this engine observes", () => {
  const committed = readFileSync(COLLECTIONS_FIXTURE, "utf8").trimEnd().split("\n");
  expect(committed.length).toBe(COMMITTED.count);
  // Seeds rather than texts: a line has hundreds of characters.
  expect(lines.flatMap((line, i) => line === committed[i] ? [] : [COMMITTED.first + i])).toEqual([]);
});

test("a sequence is a function of its seed", () => {
  expect(sequence(77)).toBe(sequence(77));
  expect(sequence(77).slice(3)).not.toBe(sequence(78).slice(3));
});

test("the committed sequences reach every event and every collection", () => {
  const events = new Set<string>(), collections = new Set<string>(), modes = new Set<string>();
  for (const line of lines) {
    const [, shape = "", kind = "", mode = "", , , text = ""] = line.split("\t");
    collections.add(`${shape} ${kind}`);
    modes.add(mode);
    for (const event of text.split(" ")) events.add(event.split(":")[0] ?? "");
  }
  expect([...events].sort()).toEqual([..."+ANCPcdefghlnpqrstuvwxz"].sort());
  expect([...modes].sort()).toEqual(["fixed", "pinned", "walked"]);
  const all = Object.entries(KEY_KINDS).flatMap(([shape, kinds]) => [...new Set<string>(kinds)].map((kind) => `${shape} ${kind}`));
  expect([...collections].sort()).toEqual(all.sort());
});

test("the committed sequences store the edge keys", () => {
  // The keys at which a comparison, a conversion or the enumeration order changes.
  const wanted: readonly (readonly [string, readonly string[]])[] = [
    ["f64", ["NaN", "0", "-0", "Infinity", "-Infinity", "4294967294", "4294967295", "9007199254740992", "1e+21", "5e-324"]],
    ["str", ["", "0", "-0", "01", "10", "4294967294", "4294967295", "NaN", "1e3", "18446744073709551617"]],
    ["u32", ["0", "4294967294", "4294967295"]],
    ["i64", ["0", "-1", "4294967294", "4294967295", "9007199254740992"]],
    ["single", ["0.1", "4294960000", "4294970000", "1e+21"]],
    ["str?", ["?"]],
    ["f64?", ["?", "0"]],
  ];
  for (const [kind, keys] of wanted) {
    const stored = new Set<string>();
    for (const line of lines) {
      const [, , ofKind, , pool = "", , events = ""] = line.split("\t");
      if (ofKind !== kind) continue;
      const names = pool.split("|");
      for (const event of events.split(" ")) {
        const [operation, , key] = event.split(":");
        if (operation === "s") stored.add(names[Number(key)] ?? "");
      }
    }
    expect({ kind, missing: keys.filter((key) => !stored.has(key)) }).toEqual({ kind, missing: [] });
  }
});
