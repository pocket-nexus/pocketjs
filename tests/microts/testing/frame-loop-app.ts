// Runs a headless case inside a mounted application, as a host runs it: `render()` installs
// `globalThis.frame`, a button press reaches a handler in each frame, and the handler calls the
// next case function. Prints `log` and `result` lines in the format of the conformance harness.
//
//   bun frame-loop-app.ts <solid|vue-vapor> <entry> <function>...

import { drainMicrotasks } from "bun:jsc";
import { fileURLToPath } from "node:url";
import { jsxPlugin, parseFramework } from "../../../framework/compiler/jsx-plugin.ts";
import { canon } from "../../../microts/compiler/testing/canon.ts";
import { formatObservation, INIT } from "../../../microts/compiler/testing/observation.ts";
import type { Observation } from "../../../microts/compiler/testing/observation.ts";

interface AppBundle {
  readonly module: Readonly<Record<string, () => unknown>>;
  readonly mount: (press: () => void) => void;
}

const [frameworkName, entry, ...functions] = process.argv.slice(2);
if (frameworkName === undefined || entry === undefined) throw new Error("usage: frame-loop-app.ts <framework> <entry> <function>...");
const framework = parseFramework(frameworkName, "the first argument");
const source = (path: string): string => JSON.stringify(fileURLToPath(new URL(`../../../${path}`, import.meta.url)));
const files =
  framework === "solid"
    ? { root: "index.ts", renderer: "renderer-solid.ts", frame: "frame.ts" }
    : { root: "index-vue-vapor.ts", renderer: "renderer-vue-vapor.ts", frame: "frame-vue-vapor.ts" };

const main = `
import { render } from ${source(`framework/src/${files.root}`)};
import { createElement } from ${source(`framework/src/${files.renderer}`)};
import { onButtonPress } from ${source(`framework/src/${files.frame}`)};
import { BTN } from ${source("contracts/spec/spec.ts")};
import * as module from ${JSON.stringify(entry)};
let next = 2;
const noop = () => {};
const ops = { createNode: () => next++, destroyNode: noop, insertBefore: noop, removeChild: noop,
  setStyle: noop, setProp: noop, setText: noop, replaceText: noop, uploadTexture: () => 0,
  setImage: noop, setSprite: noop, animate: () => 1, cancelAnim: noop, setFocus: noop, measureText: () => 0 };
let press = noop;
render(() => {
  const node = createElement("view");
  for (const button of [BTN.LEFT, BTN.RIGHT]) onButtonPress(button, () => press(), {}, node);
  return node;
}, { ops, styles: {} });
export const buttons = [BTN.LEFT, BTN.RIGHT];
export const mount = (callback) => { press = callback; };
export { module };
`;

const emit = (observation: Observation): void => {
  process.stdout.write(`${formatObservation(observation)}\n`);
};
let running = INIT;
console.log = (...args: readonly unknown[]): void => emit({ kind: "log", fn: running, text: args.map(String).join(" ") });

const path = "/frame-loop-app.js";
const { outputs } = await Bun.build({
  entrypoints: [path],
  files: { [path]: main },
  target: "browser",
  format: "esm",
  conditions: ["browser"],
  define: { "process.env.NODE_ENV": '"production"', ...(framework === "solid" ? {} : { document: "globalThis.__pocketDocument" }) },
  plugins: [jsxPlugin(framework, { entry })],
});
const app: AppBundle & { readonly buttons: readonly number[] } = await import(
  URL.createObjectURL(new Blob([(await outputs[0]?.text()) ?? ""], { type: "text/javascript" }))
);
drainMicrotasks();

const frame: unknown = Reflect.get(globalThis, "frame");
if (typeof frame !== "function") throw new Error("render() installed no frame handler");
functions.forEach((name, index) => {
  running = name;
  let value: unknown;
  let calls = 0;
  app.mount(() => {
    calls++;
    value = app.module[name]?.();
  });
  // A button that is down in one frame and up in the next gives a press in every frame.
  frame(app.buttons[index % 2], 0x8080);
  drainMicrotasks();
  if (calls !== 1) throw new Error(`${name} was called ${calls} times`);
  emit({ kind: "result", fn: name, text: canon(value) });
});
process.exit(0);
