// The entry point of the frontend: a TypeScript program to HIR.
import type { Session } from "../../driver/session.ts";
import type { HirEntry, HirProgram } from "../../hir/nodes.ts";
import { assert, bug, unreachable } from "../../support/assert.ts";
import { NO_SPAN } from "../../support/span.ts";
import type { TsProgram } from "../../syntax/program.ts";
import { type ModuleContext, ProgramContext } from "./context.ts";
import { declareExterns } from "./externs.ts";
import type { DialectHooks } from "./hooks.ts";
import { collectModules, declareModules, defineModule, finishModule } from "./modules.ts";

/** `file` is an absolute path. */
export type ProgramEntry =
  /** A module without a view: the host drives its exports. */
  | { readonly kind: "headless"; readonly file: string }
  /** `component` is the exported name of the root component: "default" for a default export. */
  | { readonly kind: "app"; readonly file: string; readonly component: string };

/**
 * Lowers every module reachable from the entry. Problems of the program are diagnostics of
 * the session, and the result then contains `error` nodes where they are. Null when
 * TypeScript reports errors in files of the application, or the entry does not exist:
 * nothing was lowered.
 */
export function lowerProgram(session: Session, program: TsProgram, entry: ProgramEntry, hooks: DialectHooks | null = null): HirProgram | null {
  if (program.reportTsDiagnostics()) return null;
  const file = program.sourceFile(entry.file);
  if (file === undefined) {
    session.diagnostics.error("MT0002", NO_SPAN, `the entry ${entry.file} is not a file of the program`);
    return null;
  }
  const cx = new ProgramContext(session, program, hooks);
  const before = session.diagnostics.errorCount;
  const modules = declareModules(cx, collectModules(cx, file));
  for (const module of modules) if (module.kind === "extern") declareExterns(module);
  for (const module of modules) defineModule(module);
  for (const module of modules) finishModule(module);
  assert(cx.poisonedCount === 0 || session.diagnostics.errorCount > before, "a part of the program was dropped and nothing was reported");
  const root = modules[modules.length - 1] ?? bug("a program has an entry module");
  const hirEntry = entryOf(root, entry);
  return hirEntry === null ? null : cx.hir.finish(hirEntry);

  function entryOf(module: ModuleContext, from: ProgramEntry): HirEntry | null {
    switch (from.kind) {
      case "headless":
        return { kind: "headless", module: module.id };
      case "app": {
        const { symbol } = module.unit;
        const exported = symbol === null ? undefined : cx.checker.getExportsOfModule(symbol).find((candidate) => candidate.name === from.component);
        const entity = exported === undefined ? undefined : cx.entities.get(exported);
        if (entity?.kind === "function") return { kind: "app", module: module.id, component: entity.def };
        if (entity?.kind === "variable" && entity.binding?.kind === "global") return { kind: "app", module: module.id, component: entity.binding.def };
        if (session.diagnostics.errorCount === before) {
          session.diagnostics.error("MT0002", NO_SPAN, `the entry ${from.file} does not export the component ${from.component}`);
        }
        return null;
      }
      default:
        return unreachable(from, "program entry");
    }
  }
}
