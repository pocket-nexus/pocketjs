// Declarations and labels. The target is structured Rust, so a local is usable in the
// block that declares it, after the declaration, and in the blocks nested there. That
// is stronger than dominance: a declaration in a block that always runs does not reach
// the statements after the block.

import { unreachable } from "../support/assert.ts";
import type { LabelId, MirLocalId } from "../support/ids.ts";
import type { MirBlock, MirFn, MirStmt } from "./nodes.ts";
import type { VerifyContext } from "./verify-report.ts";
import { forEachDeclaredLocal, forEachNestedBlock, forEachPlace, forEachStmt } from "./walk.ts";

export function checkDeclarations(cx: VerifyContext, fn: MirFn, body: MirBlock): void {
  const times = new Map<MirLocalId, number>();
  const declare = (local: MirLocalId) => void times.set(local, (times.get(local) ?? 0) + 1);
  fn.params.forEach(declare);
  forEachStmt(body, (stmt) => forEachDeclaredLocal(stmt, declare));
  for (const [id, { name }] of fn.locals.entries()) {
    const count = times.get(id) ?? 0;
    if (count !== 1) cx.report("local-declaration", `the local _${id}${name === "" ? "" : ` ("${name}")`} is declared ${count} times`, fn);
  }
  // A local with no declaration or with two has no scope to compare its uses with.
  const scoped = new Set([...times].flatMap(([id, count]) => (count === 1 ? [id] : [])));
  new ScopeWalk(cx, fn, scoped).block(body);
}

class ScopeWalk {
  private readonly visible: Set<MirLocalId>;

  constructor(
    private readonly cx: VerifyContext,
    private readonly fn: MirFn,
    private readonly scoped: ReadonlySet<MirLocalId>,
  ) {
    this.visible = new Set(fn.params);
  }

  block({ stmts }: MirBlock): void {
    const declared: MirLocalId[] = [];
    for (const stmt of stmts) {
      this.uses(stmt);
      // These two are visible to the statements that follow, every other local in the block it is declared for.
      if (stmt.kind === "let" || stmt.kind === "unwrap") {
        forEachDeclaredLocal(stmt, (local) => {
          this.visible.add(local);
          declared.push(local);
        });
      } else if (stmt.kind === "match") {
        for (const { binds, body } of stmt.arms) this.within(binds.map(({ local }) => local), () => this.block(body));
      } else {
        const variables: MirLocalId[] = [];
        forEachDeclaredLocal(stmt, (local) => variables.push(local));
        this.within(variables, () => forEachNestedBlock(stmt, (nested) => this.block(nested)));
      }
    }
    for (const local of declared) this.visible.delete(local);
  }

  private within(locals: readonly MirLocalId[], run: () => void): void {
    for (const local of locals) this.visible.add(local);
    run();
    for (const local of locals) this.visible.delete(local);
  }

  private uses(stmt: MirStmt): void {
    forEachPlace(stmt, this.fn, ({ base }) => {
      if (base.kind !== "local" || this.visible.has(base.local) || !this.scoped.has(base.local)) return;
      this.cx.report("local-scope", `the local _${base.local} is used outside the scope of its declaration`, this.fn, stmt);
    });
  }
}

export function checkLabels(cx: VerifyContext, fn: MirFn, body: MirBlock): void {
  const declared = new Set<LabelId>();
  /** The enclosing labels; the value says whether `continue` may name the label. */
  const enclosing = new Map<LabelId, boolean>();
  const bad = (message: string, stmt: MirStmt) => cx.report("label", message, fn, stmt);

  if (!Number.isSafeInteger(fn.labelCount) || fn.labelCount < 0) cx.report("label", `the number of labels is ${fn.labelCount}`, fn);

  const visitBlock = (block: MirBlock) => block.stmts.forEach(visit);
  const within = (label: LabelId, isLoop: boolean, stmt: MirStmt, inner: MirBlock) => {
    if (declared.has(label)) bad(`the label ${label} is declared twice`, stmt);
    declared.add(label);
    enclosing.set(label, isLoop);
    visitBlock(inner);
    enclosing.delete(label);
  };
  function visit(stmt: MirStmt): void {
    switch (stmt.kind) {
      case "loop":
      case "forRange":
      case "forEach":
        return within(stmt.label, true, stmt, stmt.body);
      case "block":
        return stmt.label === null ? visitBlock(stmt.body) : within(stmt.label, false, stmt, stmt.body);
      case "break":
        if (!enclosing.has(stmt.label)) bad(`no enclosing statement has the label ${stmt.label}`, stmt);
        return;
      case "continue":
        if (!enclosing.has(stmt.label)) bad(`no enclosing statement has the label ${stmt.label}`, stmt);
        else if (enclosing.get(stmt.label) === false) bad(`the label ${stmt.label} is on a block, which has no next turn`, stmt);
        return;
      case "if":
      case "match":
      case "sortBy":
        return forEachNestedBlock(stmt, visitBlock);
      case "let":
      case "assign":
      case "eval":
      case "unwrap":
      case "return":
      case "trap":
      case "note":
        return;
      default:
        return unreachable(stmt, "statement");
    }
  }
  visitBlock(body);
}
