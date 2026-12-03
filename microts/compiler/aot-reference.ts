/** A guest with the semantics of the generated Rust: numbers at their declared
 *  width, value copies, and the compiled model's schedule. The differential
 *  tests run it beside the native build. Shipped guests run the sources as
 *  written (framework/compiler/jsx-plugin.ts). */
import { resolve } from "node:path";
import type { SourceLowering } from "../../framework/compiler/jsx-plugin.ts";
import { checkVueAotSource, getVueAotProgram, hasVueAotContract } from "./aot-browser.ts";
import { normalizeVueAotSemantics } from "./aot-browser-semantics.ts";
import { transformCompiledModel } from "./aot-model-build.ts";
import { getSolidAotProgram } from "./aot-solid-browser.ts";
import { normalizeSolidAotSemantics } from "./aot-solid-semantics.ts";

export const referenceLowering: SourceLowering = (source, path, entry) => {
  if (path.endsWith(".vue")) {
    if (hasVueAotContract(source, path)) checkVueAotSource(source, path);
    // A child without a contract of its own belongs to the program of its root.
    const program = getVueAotProgram(path, source);
    return { source: program ? normalizeVueAotSemantics(source, resolve(path), program) : source };
  }
  const view = path.endsWith(".tsx") ? getSolidAotProgram(path, source, entry) : undefined;
  if (view) source = normalizeSolidAotSemantics(source, path, view);
  return { source: transformCompiledModel(source, path, entry) ?? source, classes: view && Object.keys(view.styles.ids), cache: !view };
};
