/** A guest with the semantics of the generated Rust: numbers at their declared
 *  width, value copies, and the compiled model's schedule. The differential
 *  tests run it beside the native build. Shipped guests run the sources as
 *  written (framework/compiler/jsx-plugin.ts). */
import type { SourceLowering } from "../../framework/compiler/jsx-plugin.ts";
import { transformCompiledModel } from "./aot-model-build.ts";
import { getSolidAotProgram } from "./aot-solid-browser.ts";
import { normalizeSolidAotSemantics } from "./aot-solid-semantics.ts";

export const referenceLowering: SourceLowering = (source, path, entry) => {
  const view = path.endsWith(".tsx") ? getSolidAotProgram(path, source, entry) : undefined;
  if (view) source = normalizeSolidAotSemantics(source, path, view);
  return { source: transformCompiledModel(source, path, entry) ?? source, classes: view && Object.keys(view.styles.ids), cache: !view };
};
