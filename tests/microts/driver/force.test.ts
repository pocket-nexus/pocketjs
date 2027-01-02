// The names a test can force, and which of them have an effect.
import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { FORCES, type ForceName, forceNames, forceText, isForceName } from "../../../microts/compiler/driver/force.ts";
import { memorySession, reported } from "./fixtures.ts";

const COMPILER = fileURLToPath(new URL("../../../microts/compiler/", import.meta.url));
/** The directories whose code runs in a compilation. */
const STAGES_IN = ["analysis", "backend", "driver", "frontend", "hir", "lower", "mir", "passes", "syntax", "types"];

/**
 * The names a stage asks for, with the file that asks. A step that gives a name its effect adds
 * it here. The other names are legal and change nothing.
 */
const READ: Partial<Record<ForceName, string[]>> = {};

/**
 * The member `force` is read in these files alone: by the command line, which refuses the argument,
 * where the options are made and checked, by the report, and by the session.
 */
const HOLDS_THE_SET = ["driver/main.ts", "driver/options.ts", "driver/reports.ts", "driver/session.ts"];

test("the table", () => {
  expect(forceNames()).toEqual([
    "numbers.f64", "state.scope", "errors.result", "identity.all", "dyn.tree", "binary.bytes", "binary.window", "regexp.table",
    "solid.links", "solid.bindings",
    "vue.keys", "vue.then", "vue.pools", "vue.modes", "vue.links", "vue.bindings",
  ]);
  for (const name of forceNames()) {
    expect(FORCES[name].meaning).not.toBe("");
    expect(FORCES[name].stage).not.toBe("");
  }
  expect(["numbers.f64", "numbers", "toString", ""].map(isForceName)).toEqual([true, false, false, false]);
});

test("the names that a stage reads", () => {
  const read: Partial<Record<ForceName, string[]>> = {};
  const direct: string[] = [];
  for (const directory of STAGES_IN) {
    for (const file of readdirSync(join(COMPILER, directory), { recursive: true, encoding: "utf8" })) {
      const path = join(COMPILER, directory, file);
      if (!path.endsWith(".ts")) continue;
      const text = readFileSync(path, "utf8");
      if (readsTheSet(path, text)) direct.push(relative(COMPILER, path));
      for (const name of askedNames(path, text)) (read[name] ??= []).push(relative(COMPILER, path));
    }
  }
  expect(read).toEqual(READ);
  // A name that is read past the session is missing in the list above.
  expect(direct.sort()).toEqual(HOLDS_THE_SET);
});

/** The arguments of the calls `….isForced("name")`. An argument that is not written out hides what a stage reads. */
function askedNames(path: string, text: string): readonly ForceName[] {
  if (!text.includes("isForced")) return [];
  const names: ForceName[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === "isForced") {
      const [name] = node.arguments;
      if (name === undefined || !ts.isStringLiteral(name) || !isForceName(name.text)) throw new Error(`${path}: isForced takes a name of the table as a string literal`);
      names.push(name.text);
    }
    ts.forEachChild(node, visit);
  };
  visit(ts.createSourceFile(path, text, ts.ScriptTarget.ESNext, true));
  return names;
}

/** Whether the file takes the member `force` out of an object: `….force`, `…["force"]` or `{ force } = …`. */
function readsTheSet(path: string, text: string): boolean {
  if (!text.includes("force")) return false;
  const isForce = (node: ts.Node | undefined): boolean => node !== undefined && (ts.isIdentifier(node) || ts.isStringLiteralLike(node)) && node.text === "force";
  const visit = (node: ts.Node): boolean => {
    if (ts.isPropertyAccessExpression(node) && isForce(node.name)) return true;
    if (ts.isElementAccessExpression(node) && isForce(node.argumentExpression)) return true;
    if (ts.isBindingElement(node) && isForce(node.propertyName ?? node.name)) return true;
    return ts.forEachChild(node, (child) => visit(child) || undefined) ?? false;
  };
  return visit(ts.createSourceFile(path, text, ts.ScriptTarget.ESNext, true));
}

test("a read past the session is found", () => {
  for (const text of [
    'options.force.has("dyn.tree")',
    'session.options?.force',
    'options["force"]',
    "const { force } = options",
    "const { force: set } = options",
    "run: (unit, { options: { force } }) => force",
  ]) expect(readsTheSet("a.ts", text)).toBe(true);
  for (const text of ["const force = 1", "{ force: 1 }", 'session.isForced("dyn.tree")', "other.forced"]) expect(readsTheSet("a.ts", text)).toBe(false);
});

test("the call that reads a name is found", () => {
  expect(askedNames("a.ts", 'run: (x, session) => session.isForced("dyn.tree") && session.isForced("state.scope")')).toEqual(["dyn.tree", "state.scope"]);
  expect(() => askedNames("a.ts", "session.isForced(name)")).toThrow("string literal");
});

test("a session answers for its own set", () => {
  const session = memorySession({ options: { force: new Set<ForceName>(["state.scope"]) } });
  expect([session.isForced("state.scope"), session.isForced("numbers.f64"), memorySession().isForced("state.scope")]).toEqual([true, false, false]);
});

test("equal sets have one text", () => {
  expect(forceText(new Set<ForceName>(["vue.keys", "numbers.f64"]))).toBe("numbers.f64,vue.keys");
  expect(forceText(new Set<ForceName>(["numbers.f64", "vue.keys"]))).toBe("numbers.f64,vue.keys");
  expect(forceText(new Set())).toBe("");
});

test("an unknown name in the options is an error", () => {
  // A caller without types.
  const options = JSON.parse('{ "names": ["numbers.f32"] }');
  const session = memorySession({ options: { force: new Set(options.names) } });
  expect(reported(session)).toEqual(['MT0004 force has the unknown name "numbers.f32"']);
  expect(session.diagnostics.all()[0]?.notes[0]).toContain("numbers.f64, state.scope");
});

test("the configuration of an application cannot force a form", () => {
  const app = { rootDir: "/app", entry: "/app/App.tsx", framework: "solid", force: ["numbers.f64"] } as const;
  const session = memorySession({ app });
  expect(reported(session)).toEqual(['MT0001 the configuration has the unknown member "force"']);
  expect(session.options.force.size).toBe(0);
});
