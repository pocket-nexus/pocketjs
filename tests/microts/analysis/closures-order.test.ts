// The order of events against executions. Random functions assign variables and store
// closures that read them; they are run with arbitrary outcomes of every condition. A
// variable is "rejected" exactly when some run assigns an instance of it that a stored
// closure has captured. The analysis does not evaluate conditions either, so both
// directions have to hold once enough runs were made.

import { expect, test } from "bun:test";
import type { HirBlock, HirExpr, HirStmt } from "../../../microts/compiler/hir/nodes.ts";
import { printProgram } from "../../../microts/compiler/hir/print.ts";
import { completesNormally } from "../../../microts/compiler/hir/verify-flow.ts";
import type { DefId, LocalId } from "../../../microts/compiler/support/ids.ts";
import { type FnKit, SPAN } from "../hir/kit.ts";
import { random as integers } from "../support/random.ts";
import { type Analysis, analyseModule, type ClosureModule } from "./closures-kit.ts";

const PROGRAMS = 250;
const RUNS = 400;
const MAX_ROUNDS = 3;

type Random = () => number;
const pick = <T>(random: Random, items: readonly T[]): T => {
  const item = items[Math.floor(random() * items.length)];
  if (item === undefined) throw new Error("nothing to pick from");
  return item;
};

// Generation

class Generator {
  private count = 0;

  constructor(
    private readonly m: ClosureModule,
    private readonly random: Random,
    private readonly readers: LocalId,
    private readonly items: LocalId,
    private readonly flag: LocalId,
  ) {}

  /** `vars` are the variables in scope, `helpers` the nested functions, `jumps` what a jump can leave. */
  statements(f: FnKit, vars: readonly LocalId[], helpers: readonly DefId[], depth: number, jumps: readonly ("loop" | "switch")[]): void {
    const { m, random } = this;
    const { k } = m;
    const scope = [...vars];
    const known = [...helpers];
    const length = 1 + Math.floor(random() * 4);
    for (let i = 0; i < length; i++) {
      const v = pick(random, scope);
      const nested = (inner: readonly LocalId[] = [], jump: readonly ("loop" | "switch")[] = []) => () => this.statements(f, [...scope, ...inner], known, depth - 1, [...jumps, ...jump]);
      const roll = depth === 0 ? random() * 0.5 : random();
      if (roll < 0.17) f.do(this.assign(v));
      else if (roll < 0.34) f.do(this.store(f, v));
      else if (roll < 0.4) scope.push(f.var(`v${this.count++}`, k.i32(0)));
      else if (roll < 0.45) {
        const jump = pick(random, ["break", "continue", "return"] as const);
        const possible = jump === "return" || (jump === "break" ? jumps.length > 0 : jumps.includes("loop"));
        // A jump is conditional, so that the statements after it count.
        if (possible) f.add(m.if(f, this.unknown(), () => (jump === "return" ? f.return() : f.add(k.b.stmt(jump, { label: null }, SPAN)))));
      } else if (roll < 0.5) {
        if (known.length > 0) f.do(random() < 0.5 ? k.call(k.lambda(pick(random, known))) : m.forEach(this.items, this.callback(f, scope, known)));
      } else if (roll < 0.58) known.push(f.fn(`helper${this.count++}`, {}, (g) => this.statements(g, scope, known, depth - 1, [])));
      else if (roll < 0.66) f.add(m.if(f, this.unknown(), nested(), random() < 0.5 ? nested() : undefined));
      else if (roll < 0.74) f.add(m.while(f, this.unknown(), nested([], ["loop"])));
      else if (roll < 0.8) f.add(k.b.stmt("doWhile", { body: f.block(nested([], ["loop"])), cond: this.unknown() }, SPAN));
      else if (roll < 0.87) f.add(m.for(f, `i${this.count++}`, (variable) => nested([variable], ["loop"])()));
      else if (roll < 0.94) f.add(m.forOf(f, `item${this.count++}`, k.local(this.items), k.t.i32, () => nested([], ["loop"])()));
      else {
        const clause = (test: number | null) => {
          const body = f.block(() => {
            nested([], ["switch"])();
            if (random() < 0.5) f.add(k.b.stmt("break", { label: null }, SPAN));
          });
          return { tests: test === null ? [] : [k.i32(test)], isDefault: test === null, body, fallsThrough: completesNormally(k.t, body.stmts), span: SPAN };
        };
        const clauses = random() < 0.5 ? [clause(1), clause(null), clause(2)] : [clause(1), clause(2)];
        f.add(k.b.stmt("switch", { scrutinee: k.i32(0), clauses, exhaustive: false }, SPAN));
      }
    }
  }

  private callback(f: FnKit, vars: readonly LocalId[], helpers: readonly DefId[]): HirExpr {
    return f.lambda(`each${this.count++}`, { params: [["x", this.m.k.t.i32]] }, (g) => this.statements(g, vars, helpers, 0, []));
  }

  private assign(variable: LocalId): HirExpr {
    const { k } = this.m;
    const write = k.set(k.local(variable), k.i32(1));
    if (this.random() < 0.7) return write;
    // An operand that is not always evaluated.
    return k.cond(this.unknown(), write, k.i32(0));
  }

  private store(f: FnKit, variable: LocalId): HirExpr {
    return this.m.push(this.readers, this.m.read(f, `read${this.count++}`, variable));
  }

  private unknown(): HirExpr {
    return this.m.k.local(this.flag);
  }
}

// Execution

type Completion = "normal" | "break" | "continue" | "return";

interface Instance {
  captured: boolean;
}

/** Runs functions; the instances of variables follow the scopes of JavaScript. */
class Run {
  private readonly bindings = new Map<LocalId, Instance>();
  private steps = 0;

  constructor(
    private readonly a: Analysis,
    private readonly random: Random,
    private readonly rejected: Set<LocalId>,
  ) {}

  /** Every function once: one that nothing calls is analysed like any other. */
  all(): void {
    for (const def of this.a.program.defs) {
      if (def.kind !== "fn") continue;
      this.steps = 0;
      // A nested function that is not called has no variables around it.
      this.bindings.clear();
      this.block(def.body);
    }
  }

  private body(def: DefId): void {
    const fn = this.a.program.defs.get(def);
    if (fn.kind === "fn") this.block(fn.body);
  }

  private block({ stmts }: HirBlock): Completion {
    this.create(stmts);
    return this.sequence(stmts);
  }

  private create(stmts: readonly HirStmt[]): void {
    for (const stmt of stmts) if (stmt.kind === "let") this.bindings.set(stmt.local, { captured: false });
  }

  private sequence(stmts: readonly HirStmt[]): Completion {
    for (const stmt of stmts) {
      const completion = this.stmt(stmt);
      if (completion !== "normal") return completion;
    }
    return "normal";
  }

  private holds(): boolean {
    return this.steps++ < 200 && this.random() < 0.6;
  }

  /** Runs a loop body; whether the loop goes on. */
  private round(body: HirBlock): Completion {
    const completion = this.block(body);
    return completion === "continue" ? "normal" : completion;
  }

  private stmt(stmt: HirStmt): Completion {
    switch (stmt.kind) {
      case "let":
        if (stmt.init !== null) this.expr(stmt.init);
        this.write(stmt.local);
        return "normal";
      case "expr":
        this.expr(stmt.expr);
        return "normal";
      case "return":
      case "break":
      case "continue":
        return stmt.kind;
      case "if":
        if (this.holds()) return this.block(stmt.then);
        return stmt.else === null ? "normal" : this.block(stmt.else);
      case "while":
        while (this.holds()) {
          const completion = this.round(stmt.body);
          if (completion !== "normal") return completion === "break" ? "normal" : completion;
        }
        return "normal";
      case "doWhile":
        do {
          const completion = this.round(stmt.body);
          if (completion !== "normal") return completion === "break" ? "normal" : completion;
        } while (this.holds());
        return "normal";
      case "for":
        this.create(stmt.init);
        this.sequence(stmt.init);
        this.create(stmt.init);
        while (this.holds()) {
          const completion = this.round(stmt.body);
          if (completion !== "normal") return completion === "break" ? "normal" : completion;
          this.create(stmt.init);
          if (stmt.step !== null) this.expr(stmt.step);
        }
        return "normal";
      case "forOf":
        for (let i = 0; i < MAX_ROUNDS && this.holds(); i++) {
          const completion = this.round(stmt.body);
          if (completion !== "normal") return completion === "break" ? "normal" : completion;
        }
        return "normal";
      case "switch": {
        this.create(stmt.clauses.flatMap(({ body }) => body.stmts));
        const fallback = stmt.clauses.findIndex((clause) => clause.isDefault);
        const chosen = Math.floor(this.random() * (stmt.clauses.length + 1));
        let at = stmt.clauses[chosen]?.isDefault === false ? chosen : fallback;
        for (; at >= 0 && at < stmt.clauses.length; at++) {
          const clause = stmt.clauses[at];
          if (clause === undefined) break;
          const completion = this.sequence(clause.body.stmts);
          if (completion !== "normal") return completion === "break" ? "normal" : completion;
          if (!clause.fallsThrough) break;
        }
        return "normal";
      }
      default:
        throw new Error(`the generator makes no ${stmt.kind}`);
    }
  }

  private expr(expr: HirExpr): void {
    switch (expr.kind) {
      case "assign":
        if (expr.place.kind === "local") this.write(expr.place.local);
        return;
      case "cond":
        return this.expr(this.holds() ? expr.then : expr.else);
      case "call":
        if (expr.callee.kind === "lambda") this.body(expr.callee.def);
        return;
      case "intrinsic": {
        const argument = expr.args[1];
        if (argument?.kind !== "lambda") return;
        if (expr.op === "arr.push") return this.capture(argument.def);
        for (let i = 0; i < MAX_ROUNDS && this.holds(); i++) this.body(argument.def);
        return;
      }
      default:
        return;
    }
  }

  private capture(reader: DefId): void {
    for (const { local } of this.a.facts.lambda(reader).captures) {
      const instance = this.bindings.get(local);
      if (instance !== undefined) instance.captured = true;
    }
  }

  private write(local: LocalId): void {
    if (this.bindings.get(local)?.captured === true) this.rejected.add(local);
  }
}

test("a variable is rejected exactly when an execution assigns it after a stored closure captured it", () => {
  const integer = integers(20270101);
  const random: Random = () => integer(2 ** 24) / 2 ** 24;
  let rejections = 0;
  let copies = 0;
  for (let i = 0; i < PROGRAMS; i++) {
    const [a] = analyseModule((m) => {
      m.fn("main", { params: [["items", m.k.t.array(m.k.t.i32)], ["flag", m.k.t.bool]] }, (f, items, flag) => {
        const readers = m.readers(f);
        const first = f.var("first", m.k.i32(0));
        new Generator(m, random, readers, items, flag).statements(f, [first], [], 3, []);
      });
    });
    const expected = new Set<LocalId>();
    for (let run = 0; run < RUNS; run++) new Run(a, random, expected).all();

    const storage = new Map<LocalId, string>();
    for (const { captures } of a.facts.lambdas) for (const { local, storage: how } of captures) if (how !== "variable") storage.set(local, how);
    const found = [...storage].filter(([, how]) => how === "rejected").map(([local]) => local);
    const wrong = [...found.filter((local) => !expected.has(local)), ...[...expected].filter((local) => !found.includes(local))];
    if (wrong.length > 0) throw new Error(`program ${i}, locals ${wrong.join(", ")}:\n${printProgram(a.program, a.types)}`);
    expect(a.diagnostics.length).toBe(found.length);
    rejections += found.length;
    copies += storage.size - found.length;
  }
  // Both outcomes are common enough for the comparison to mean something.
  expect(Math.min(rejections, copies)).toBeGreaterThan(50);
});
