// Programs whose result depends on the order in which JavaScript evaluates the parts of a
// statement, in `order/`. Each has the format of a conformance case.
import { expect, test } from "bun:test";
import { fileURLToPath } from "node:url";
import { compareWithGuest, errorsOf, lowerSuite } from "./suites.ts";

test("the parts of an expression are evaluated once and from left to right", async () => {
  const suite = lowerSuite(fileURLToPath(new URL("./order", import.meta.url)));
  expect(suite.problems).toEqual([]);
  expect(suite.cases.length).toBeGreaterThan(0);
  expect(errorsOf(suite)).toEqual([]);
  expect(await compareWithGuest(suite)).toEqual([]);
}, 60_000);
