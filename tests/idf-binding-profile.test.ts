// The ESP-IDF guest binds only the ops in UI_IDF_OPS. An op family the
// ESP-IDF runtime archive implements must be in that list, or an
// application admitted with the capability boots without its ops and fails
// when it first calls one.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { UI_IDF_OPS, UI_OPS } from "../contracts/spec/ui-ops.ts";

const root = resolve(import.meta.dir, "..");
const archive = readFileSync(resolve(root, "programs/esp-idf/archive/Cargo.toml"), "utf8");

describe("ESP-IDF binding profile", () => {
  test("binds the physics ops while the ESP-IDF archive builds the physics engine", () => {
    const physics = UI_OPS.filter(op => "capability" in op && op.capability === "physics").map(op => op.id);
    expect(physics.length).toBe(5);
    const builtWithPhysics = /pocket-archive\s*=\s*\{[^}]*features\s*=\s*\[[^\]]*"physics"/.test(archive);
    expect(builtWithPhysics).toBe(true);
    for (const id of physics) expect(UI_IDF_OPS as readonly number[]).toContain(id!);
  });

  test("lists only numbered ops, once each", () => {
    const numbered = new Set(UI_OPS.map(op => op.id).filter(id => id !== null));
    expect(new Set(UI_IDF_OPS).size).toBe(UI_IDF_OPS.length);
    for (const id of UI_IDF_OPS) expect(numbered.has(id)).toBe(true);
  });
});
