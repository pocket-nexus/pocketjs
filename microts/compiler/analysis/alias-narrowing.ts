// Flow narrowings: MT7033.
//
// The checker of TypeScript gives a property, an element or a captured variable a smaller
// type after a test and keeps it until it sees an assignment in the same function. It does
// not see a write in a callee, in a callback, or through another spelling of the place. In
// JavaScript the code then works with a value of another type; the output would read the
// payload of a union member that is not there.
//
// **Rule.** A use at a narrowed type is accepted when on every path to it, after the last
// write that can give the narrowed place another value, tests have left no value outside
// that type. A write can give a place another value when it assigns the place or something
// around it, or when the place is in an array and the write moves its element; an element
// that was found present keeps its place when others are appended. A write below the place
// changes the value and not which value it is. An assignment the checker sees is no such
// write: the place has the type of the value assigned, if that value has it. The value of an
// accessor property changes with everything its getter reads, and with each read when the
// getter asks the host. An operation of a dialect that can run an effect or another task
// writes every place but the variables that only running code of this function can name.
//
// **Why an accepted use is right.** `alias-narrow-flow.ts` keeps for every place the values
// it can have although the checker does not know it. The set is empty at the entry of a
// function, where the checker starts with declared types, and after an assignment of a value
// that has the type the checker gives it. It becomes the set of all values at each write in
// the record of the alias analysis, which has the writes of callees and lambdas with paths in
// the names of the caller; two paths that differ can be one slot only in a program that is
// rejected already. It gets smaller only by tests that have run since. So where no value of
// the set is outside the smaller type, the value at the place is one the type has.
//
// A test in a form that is not read (a predicate of several statements, a label of a `switch`
// that is no constant) does not make the set smaller. Without a write before it that costs
// nothing, because the checker has read the test.

import type { HirDef } from "../hir/nodes.ts";
import { unreachable } from "../support/assert.ts";
import type { DiagnosticLabel, Diagnostics } from "../support/diag.ts";
import type { DefId } from "../support/ids.ts";
import type { Span } from "../support/span.ts";
import { Endings } from "./alias-narrow-endings.ts";
import { type Broken, type Entry, NarrowFlow, type Reason } from "./alias-narrow-flow.ts";
import { isAtOrBelow, type Place, Places, placeText, prefixesOf } from "./alias-narrow-places.ts";
import type { Solution } from "./alias-solve.ts";

/** Checks the functions in which the alias analysis found nothing wrong: in another one a path does not name what it says. */
export function reportNarrowings(solution: Solution, diagnostics: Diagnostics): void {
  const { context, functions } = solution;
  const places = new Places(context);
  const endings = new Endings(solution);
  const flows = new Map<DefId, NarrowFlow>();
  for (const { fn, result, verdict } of functions) if (verdict.violations.length === 0) flows.set(fn.def.id, new NarrowFlow(context, places, endings, fn, result));
  const outerFirst = [...flows].sort(([a], [b]) => depthOf(solution, a) - depthOf(solution, b) || a - b);
  for (const [, flow] of outerFirst.toReversed()) flow.collect((lambda) => flows.get(lambda)?.captured() ?? []);
  const entries = new Map<DefId, Entry>();
  const broken: Broken[] = [];
  for (const [id, flow] of outerFirst) {
    const found = flow.run(entries.get(id) ?? new Map());
    broken.push(...found.broken);
    for (const [lambda, entry] of found.entries) entries.set(lambda, entry);
  }
  report(solution, broken, diagnostics);
}

/** How many functions are around the function. */
function depthOf({ context }: Solution, id: DefId): number {
  let depth = 0;
  for (let at: HirDef = context.program.defs.get(id); at.kind === "fn" && at.parent !== null; at = context.program.defs.get(at.parent)) depth++;
  return depth;
}

/** One report for each write and place: at the first use, and not again for what is below the place. */
function report(solution: Solution, broken: readonly Broken[], diagnostics: Diagnostics): void {
  const sorted = [...broken].sort((a, b) => compareSpans(a.expr.span, b.expr.span));
  const seen: { readonly at: Span | DefId; readonly place: Place }[] = [];
  for (const { expr, place: used, reason } of sorted) {
    // The name of a value behind `?.` is not in the source; the value is that of the place written.
    const place = reason.kind !== "getter" && isUnnamed(solution, used) ? reason.place : used;
    const at = reason.kind === "write" ? reason.write.span : reason.kind === "unknown" ? reason.span : reason.def;
    if (seen.some((other) => other.at === at && isAtOrBelow(place, other.place))) continue;
    seen.push({ at, place });
    const { program } = solution.context;
    const name = `\`${placeText(program, place)}\``;
    const changed = reason.kind === "getter" ? place : reason.place;
    const { message, labels } = describe(solution, name, changed === place ? "it" : `\`${placeText(program, changed)}\``, reason);
    const bind = `bind it to a \`const\` before the test and use the \`const\``;
    diagnostics.error("MT7033", expr.span, message, { labels, help: reason.kind === "getter" ? bind : `test ${name} again after that, or ${bind}` });
  }
}

function isUnnamed({ context: { program } }: Solution, { root }: Place): boolean {
  const origin = root?.kind === "local" ? program.locals.get(root.local).origin : null;
  return origin === "temp" || origin === "binder";
}

function describe({ context: { program } }: Solution, name: string, changed: string, reason: Reason): { readonly message: string; readonly labels: readonly DiagnosticLabel[] } {
  const message = (what: string): string => `the narrowing of ${name} does not hold here: ${what}`;
  switch (reason.kind) {
    case "write": {
      const { write } = reason;
      const isComputed = prefixesOf(reason.place).some(({ step }) => step?.kind === "getter");
      const verb = isComputed ? "change" : write.effect === "slot" ? "assign" : "move or remove";
      if (write.call === null) return { message: message(`a statement after the test can ${verb} ${changed}`), labels: [{ span: write.span, message: `this can ${verb} ${changed}` }] };
      const callee = program.defs.get(write.call.target);
      const isNamed = callee.kind === "fn" && callee.role !== "lambda" && callee.role !== "thunk";
      const what = isNamed ? `the call of \`${callee.name}\` after the test` : "a function called after the test";
      return {
        message: message(`${what} can ${verb} ${changed}`),
        labels: [
          { span: write.span, message: `this call can ${verb} ${changed}` },
          { span: write.call.inside, message: "the callee writes here" },
        ],
      };
    }
    case "unknown":
      return { message: message(`other code of the program can run after the test and assign ${changed}`), labels: [{ span: reason.span, message: "other code can run here" }] };
    case "getter": {
      const getter = program.defs.get(reason.def);
      return { message: message(`each read runs the getter \`${getter.name}\`, which can return another value`), labels: [{ span: getter.span, message: "the getter asks the host" }] };
    }
    default:
      return unreachable(reason, "reason");
  }
}

function compareSpans(a: Span, b: Span): number {
  return a.file - b.file || a.start - b.start || a.end - b.end;
}
