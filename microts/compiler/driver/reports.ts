// The parts of the output that are written for the author of the program.

import type { HirProgram } from "../hir/nodes.ts";
import type { MirProgram } from "../mir/nodes.ts";
import { printType } from "../mir/print.ts";
import { clonesOf } from "../passes/ownership/index.ts";
import type { SourceMap } from "../support/span.ts";
import type { TypeInterner } from "../types/interner.ts";
import type { ConstantValue } from "./config-members.ts";
import { forceText } from "./force.ts";
import type { Session } from "./session.ts";

/**
 * The configuration with its defaults filled in, one setting per line. Paths are relative to
 * the directory of the application, so the text is the same wherever that directory is.
 */
export function configText({ app, options }: Session): string {
  const { rootDir, entry, entryKind, framework, tickHz, theme, target, constants, regexpForm, lints } = app;
  const lines = [
    `entry ${entry.slice(rootDir.endsWith("/") ? rootDir.length : rootDir.length + 1)} (${entryKind})`,
    `framework ${framework}`,
    `tickHz ${tickHz}`,
    `theme ${theme === undefined ? "none" : "given"}`,
    `target.name ${JSON.stringify(target.name)}`,
    `target.doubleFpu ${target.doubleFpu}`,
    `target.stackBytes ${target.stackBytes ?? "not stated"}`,
    `target.jsonDepth ${target.jsonDepth}`,
    `target.stackArrayBytes ${target.stackArrayBytes}`,
    `target.regexpRetries ${target.regexpRetries}`,
    `target.regexpStackBytes ${target.regexpStackBytes}`,
    `regexpForm ${regexpForm}`,
    ...Object.entries(lints).map(([name, level]) => `lints.${name} ${level}`),
    ...[...constants].map(([name, value]) => `constants.${name} ${constantText(value)}`),
    ...(options.force.size === 0 ? [] : [`force ${forceText(options.force)}`]),
  ];
  return `${lines.join("\n")}\n`;
}

/** As JSON, except that -0 keeps its sign: a program can tell it from 0. */
function constantText(value: ConstantValue): string {
  if (Object.is(value, -0)) return "-0";
  if (typeof value !== "object" || value === null) return JSON.stringify(value);
  if (isList(value)) return `[${value.map(constantText).join(",")}]`;
  return `{${Object.entries(value).map(([name, field]) => `${JSON.stringify(name)}:${constantText(field)}`).join(",")}}`;
}

/** `Array.isArray` does not take a readonly array out of a union. */
function isList(value: ConstantValue): value is readonly ConstantValue[] {
  return Array.isArray(value);
}

/** An export of the entry module that is not in the export table of the MIR. */
export interface OmittedExport {
  readonly name: string;
  readonly reason: string;
}

/** The exports the lowering left out: the host has no function values and gives no type arguments. */
export function omittedExports(source: HirProgram, mono: HirProgram, { exports }: MirProgram): readonly OmittedExport[] {
  const present = new Set(exports.map(({ name }) => name));
  const instantiated = mono.modules.get(mono.entry.module).exports;
  const omitted: OmittedExport[] = [];
  for (const [name] of source.modules.get(source.entry.module).exports) {
    if (present.has(name)) continue;
    omitted.push({ name, reason: instantiated.has(name) ? "its type contains a function" : "it is generic" });
  }
  return omitted;
}

/** Rust comments, one line for each export. */
export function omittedText(omitted: readonly OmittedExport[]): string {
  return omitted.map(({ name, reason }) => `// The host cannot use the export ${JSON.stringify(name)}: ${reason}.\n`).join("");
}

/** One line for each copy the program makes: position, function, type and reason. The last line is the total. */
export function clonesText(program: MirProgram, types: TypeInterner, sources: SourceMap): string {
  const sites = clonesOf(program);
  const lines = sites.map(({ fn, span, ty, reason }) => `${sources.format(span)} ${program.fns.get(fn).name}: ${printType(ty, program, types)}, ${reason}`);
  return `${[...lines, `${sites.length} ${sites.length === 1 ? "clone" : "clones"}`].join("\n")}\n`;
}
