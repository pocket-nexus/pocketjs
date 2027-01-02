// The places of the alias analysis in the notation of the source, for its diagnostics.

import { unreachable } from "../support/assert.ts";
import type { LocalId } from "../support/ids.ts";
import type { Span } from "../support/span.ts";
import { END, type Index, isExact, ORIGIN } from "./alias-index.ts";
import type { CallInfo, IndexExpr, Op, Ref, RefStep } from "./alias-ops.ts";
import type { Path, Root } from "./alias-paths.ts";
import type { Solution } from "./alias-solve.ts";

/** Paths in the notation of the source. */
export class Names {
  /** What the values in flight are in the source: an argument, a receiver, the result of a call. */
  private readonly temporaries = new Map<LocalId, Ref | CallInfo>();

  constructor(private readonly solution: Solution) {
    for (const { fn } of solution.functions) for (const { ops } of fn.body.blocks) for (const op of ops) this.addOperation(op);
  }

  private addOperation(op: Op): void {
    if (op.kind === "arg") this.temporaries.set(op.local, op.src);
    else if (op.kind === "hold") this.temporaries.set(op.local, op.place);
    else if (op.kind === "copy" && op.origin !== "chosen") this.temporaries.set(op.local, op.src);
    else if (op.kind === "bind" && this.isHidden(op.local)) this.temporaries.set(op.local, op.src);
    else if (op.kind === "call") this.temporaries.set(op.call.result, op.call);
  }

  local(id: LocalId): string {
    return this.solution.context.program.locals.get(id).name;
  }

  /** Whether the object got a second name at the span as the left side of `a ?? b`, where `a` is the variable. */
  hasDefault(local: LocalId, at: Span): boolean {
    const isLeft = (op: Op): boolean => op.kind === "copy" && op.hasDefault && op.src.root.kind === "local" && op.src.root.local === local && op.span.file === at.file && op.span.start === at.start;
    return this.solution.functions.some(({ fn }) => fn.body.blocks.some(({ ops }) => ops.some(isLeft)));
  }

  /** A variable of the analysis or of the frontend, which the source does not have. */
  private isHidden(local: LocalId): boolean {
    const { program, paths } = this.solution.context;
    return paths.isTemporary(local) || program.locals.get(local).origin === "temp";
  }

  /** Whether the path starts at a variable of the source. */
  isNamed({ root }: Path): boolean {
    return root.kind === "global" || ((root.kind === "local" || root.kind === "cell" || root.kind === "foreign") && !this.isHidden(root.local));
  }

  /** The object at the path, or the one around what the path leads to. */
  object(path: Path): string {
    return this.of(this.solution.context.paths.objectAt(path));
  }

  of(path: Path): string {
    const root = this.root(path.root);
    if (root === null) return path.steps.length === 0 ? "a value" : `\`…${this.steps(path)}\``;
    return `\`${root}${this.steps(path)}\``;
  }

  private root(root: Root): string | null {
    const { program } = this.solution.context;
    switch (root.kind) {
      case "local":
      case "cell":
      case "foreign":
        return this.isHidden(root.local) ? this.temporary(root.local) : program.locals.get(root.local).name;
      case "global":
        return program.defs.get(root.def).name;
      case "old":
        return this.root(root.of);
      case "ret":
      case "opaque":
        return null;
      default:
        return unreachable(root, "root");
    }
  }

  /** The source of a value in flight. Each one comes from a name or from an earlier one. */
  private temporary(local: LocalId): string | null {
    const from = this.temporaries.get(local);
    if (from === undefined) return null;
    if ("targets" in from) {
      const name = from.direct === null ? null : this.solution.context.program.defs.get(from.direct).name;
      return name === null ? null : `${name.slice(name.lastIndexOf(".") + 1)}(…)`;
    }
    const root = this.root(from.root);
    return root === null ? null : `${root}${from.steps.map((step) => this.sourceStep(step)).join("")}`;
  }

  private sourceStep(step: RefStep): string {
    switch (step.kind) {
      case "field":
        return `.${step.name}`;
      case "tupleField":
        return `[${step.index}]`;
      case "elem":
        return `[${this.position(step.index)}]`;
      case "keyed":
        return `[${this.position(step.key)}]`;
      case "length":
        return ".length";
      case "some":
      case "variant":
      case "presence":
        return "";
      default:
        return unreachable(step, "step");
    }
  }

  private position(index: IndexExpr): string {
    if (index.kind !== "affine") return "…";
    return index.base === null ? String(index.offset) : this.affine(index.base, index.offset) ?? "…";
  }

  /** `i`, `i + 1`; null for a position that is no variable of the source. */
  private affine(base: LocalId, by: number): string | null {
    if (this.solution.context.paths.isTemporary(base)) return null;
    return `${this.local(base)}${by === 0 ? "" : by > 0 ? ` + ${by}` : ` - ${-by}`}`;
  }

  private steps({ steps }: Path): string {
    return steps
      .map((step) => {
        switch (step.kind) {
          case "field":
            return `.${step.name}`;
          case "tupleField":
            return `[${step.index}]`;
          case "elem":
            return `[${this.index(step.index)}]`;
          case "keyed":
            return `[${this.index(step.key)}]`;
          case "capture":
            return `.${this.solution.context.program.locals.get(step.local).name}`;
          case "length":
            return ".length";
          case "presence":
            return "";
          default:
            return unreachable(step, "step");
        }
      })
      .join("");
  }

  private index(index: Index): string {
    for (const t of index) {
      if (!isExact(t)) continue;
      if (t.base === ORIGIN) return String(t.lo);
      if (t.base === END) continue;
      // Every base but the two constants is the id of an integer variable.
      const name = this.affine(t.base as LocalId, t.lo);
      if (name !== null) return name;
    }
    return "…";
  }
}
