// Structural equality of two programs that have a TypeInterner each. Spans are left out,
// and so are the interner's names and ids: a nominal type is the position of its layout.

import type {
  AggregateKind,
  CapKind,
  CellEquals,
  CellKind,
  ConstTree,
  DepKey,
  DepStep,
  DepVia,
  HostExport,
  Makes,
  MatchBind,
  MatchPattern,
  MirBlock,
  MirFn,
  MirLocal,
  MirProgram,
  MirStmt,
  MirWait,
  Operand,
  Place,
  PlaceBase,
  Projection,
  ReactionDef,
  RetRef,
  RtStatic,
  Rvalue,
  UnitDef,
} from "../../../microts/compiler/mir/nodes.ts";
import { constsEqual } from "../../../microts/compiler/mir/place.ts";
import { unreachable } from "../../../microts/compiler/support/assert.ts";
import type { AnyId, IdMap, TyId } from "../../../microts/compiler/support/ids.ts";
import type { Sample } from "./samples.ts";

/** What differs, one line per declaration. Empty for equal programs. */
export function programDifferences(a: Sample, b: Sample): string[] {
  return new Comparison(a, b).run();
}

type Same<T> = (a: T, b: T) => boolean;

const is = <T>(a: T, b: T): boolean => a === b;

function all<T>(a: Iterable<T>, b: Iterable<T>, same: Same<T>): boolean {
  const [left, right] = [[...a], [...b]];
  // Both lists have an entry at every index of the shorter one.
  return left.length === right.length && left.every((item, i) => same(item, right[i] as T));
}

function nullable<T>(a: T | null, b: T | null, same: Same<T>): boolean {
  return a === null || b === null ? a === b : same(a, b);
}

function makes(a: Makes | undefined, b: Makes | undefined): boolean {
  const note = (made: Makes | undefined) => (made?.kind === "same" || made?.kind === "content" ? made.note : null);
  return a?.kind === b?.kind && note(a) === note(b);
}

class Positions<I extends AnyId> {
  private readonly left: ReadonlyMap<I, number>;
  private readonly right: ReadonlyMap<I, number>;

  constructor(a: IdMap<I, unknown>, b: IdMap<I, unknown>) {
    this.left = new Map([...a.keys()].map((id, i) => [id, i]));
    this.right = new Map([...b.keys()].map((id, i) => [id, i]));
  }

  same(a: I, b: I): boolean {
    const position = this.left.get(a);
    return position !== undefined && position === this.right.get(b);
  }
}

class Comparison {
  private readonly differences: string[] = [];
  private readonly structs;
  private readonly enums;
  private readonly unions;
  private readonly newtypes;

  constructor(
    private readonly a: Sample,
    private readonly b: Sample,
  ) {
    const [left, right] = [a.program.types, b.program.types];
    this.structs = new Positions(left.structs, right.structs);
    this.enums = new Positions(left.enums, right.enums);
    this.unions = new Positions(left.unions, right.unions);
    this.newtypes = new Positions(left.newtypes, right.newtypes);
  }

  run(): string[] {
    const { program: a } = this.a;
    const { program: b } = this.b;
    this.expect("phase", a.phase === b.phase);
    this.expect("dialect", a.dialect === b.dialect);
    this.nominal(a.types, b.types);
    this.table("cap", a.caps, b.caps, (x, y) => x.id === y.id && this.capKind(x.kind, y.kind));
    this.table("unit", a.units, b.units, (x, y) => this.unit(x, y));
    this.table("cell", a.cells, b.cells, (x, y) => x.id === y.id && x.unit === y.unit && this.ty(x.ty, y.ty) && this.cellKind(x.kind, y.kind));
    this.table("reaction", a.reactions, b.reactions, (x, y) => this.reaction(x, y));
    this.table("task", a.tasks, b.tasks, (x, y) =>
      x.id === y.id && x.unit === y.unit && x.fn === y.fn && x.state === y.state && x.cell === y.cell && x.resume === y.resume && this.ty(x.result, y.result),
    );
    this.table("handler", a.handlers, b.handlers, (x, y) =>
      x.id === y.id && x.unit === y.unit && x.fn === y.fn && x.source === y.source && x.event === y.event,
    );
    this.table("static", a.statics, b.statics, (x, y) => {
      const value = x.value.kind === "bytes" ? y.value.kind === "bytes" && x.value.path === y.value.path : y.value.kind === "const" && this.tree(x.value.value, y.value.value);
      return x.id === y.id && this.ty(x.ty, y.ty) && value;
    });
    this.table("extern", a.externs, b.externs, (x, y) => x.module === y.module && x.cap === y.cap && all(x.fns, y.fns, is));
    this.table("export", a.exports, b.exports, (x, y) => this.export(x, y));
    const entry = (p: MirProgram) => [p.entry.init, p.entry.unmount, p.entry.runReaction, p.entry.runHandler, p.entry.resumeTask];
    this.expect("entry", all(entry(a), entry(b), is));
    this.table("fn", a.fns, b.fns, (x, y) => this.fn(x, y));
    return this.differences;
  }

  private expect(what: string, same: boolean): void {
    if (!same) this.differences.push(what);
  }

  private table<T extends { readonly name: string }>(what: string, a: Iterable<T>, b: Iterable<T>, same: Same<T>): void {
    const [left, right] = [[...a], [...b]];
    this.expect(`the number of entries "${what}"`, left.length === right.length);
    left.forEach((x, i) => {
      const y = right[i];
      if (y !== undefined) this.expect(`${what} #${i} ${x.name}`, x.name === y.name && same(x, y));
    });
  }

  // Types

  private readonly ty = (left: TyId, right: TyId): boolean => {
    const [a, b] = [this.a.types.get(left), this.b.types.get(right)];
    switch (a.kind) {
      case "error":
      case "never":
      case "unit":
      case "null":
      case "bool":
      case "usize":
      case "str":
      case "view":
      case "noderef":
      case "instance":
        return b.kind === a.kind;
      case "int":
        return b.kind === a.kind && a.bits === b.bits && a.signed === b.signed;
      case "float":
        return b.kind === a.kind && a.bits === b.bits;
      case "enum":
        return b.kind === a.kind && this.enums.same(a.def, b.def);
      case "newtype":
        return b.kind === a.kind && this.newtypes.same(a.def, b.def);
      case "union":
        return b.kind === a.kind && this.unions.same(a.def, b.def);
      case "object":
        return b.kind === a.kind && this.structs.same(a.shape, b.shape);
      case "sum":
        return b.kind === a.kind && a.def === b.def;
      case "unitref":
      case "unitdata":
        return b.kind === a.kind && a.unit === b.unit;
      case "array":
        return b.kind === a.kind && this.ty(a.elem, b.elem);
      case "fixed":
        return b.kind === a.kind && a.len === b.len && this.ty(a.elem, b.elem);
      case "tuple":
        return b.kind === a.kind && all(a.elems, b.elems, this.ty);
      case "option":
        return b.kind === a.kind && a.absent === b.absent && this.ty(a.inner, b.inner);
      case "cap":
        return b.kind === a.kind && a.capacity === b.capacity && this.ty(a.inner, b.inner);
      case "task":
        return b.kind === a.kind && this.ty(a.result, b.result);
      // Not MIR types.
      case "fn":
      case "cell":
      case "param":
        return false;
      default:
        return unreachable(a, "type");
    }
  };

  private nominal(a: MirProgram["types"], b: MirProgram["types"]): void {
    const [left, right] = [this.a.types, this.b.types];
    this.table("struct", a.structs.values(), b.structs.values(), (x, y) => {
      const [p, q] = [left.shape(x.shape), right.shape(y.shape)];
      return (
        all(x.fields, y.fields, (f, g) => f.name === g.name && f.boxed === g.boxed && this.ty(f.ty, g.ty)) &&
        p.decl?.kind === q.decl?.kind &&
        p.decl?.name === q.decl?.name &&
        all(p.declOrder, q.declOrder, is) &&
        all(p.fields, q.fields, (f, g) => f.name === g.name && f.optional === g.optional && f.readonly === g.readonly && this.ty(f.ty, g.ty))
      );
    });
    this.table("enum", a.enums.values(), b.enums.values(), (x, y) =>
      all(x.variantNames, y.variantNames, is) && all(left.enumDef(x.def).variants, right.enumDef(y.def).variants, is),
    );
    this.table("union", a.unions.values(), b.unions.values(), (x, y) => {
      const [p, q] = [left.unionDef(x.def), right.unionDef(y.def)];
      const members = all(p.variants, q.variants, (v, w) => v.tag === w.tag && this.structs.same(v.shape, w.shape));
      return all(x.variantNames, y.variantNames, is) && p.discriminant === q.discriminant && members;
    });
    this.table("newtype", a.newtypes.values(), b.newtypes.values(), (x, y) => {
      const [p, q] = [left.newtype(x.def), right.newtype(y.def)];
      return p.name === q.name && p.unit === q.unit && this.ty(p.base, q.base);
    });
    this.table("sum", a.sums, b.sums, (x, y) =>
      x.id === y.id &&
      x.origin === y.origin &&
      all(x.variants, y.variants, (v, w) => v.name === w.name && all(v.fields, w.fields, (f, g) => f.name === g.name && f.boxed === g.boxed && this.ty(f.ty, g.ty))),
    );
  }

  // Tables

  private capKind(a: CapKind, b: CapKind): boolean {
    switch (a.kind) {
      case "unit":
        return b.kind === a.kind && a.unit === b.unit;
      case "extern":
        return b.kind === a.kind && a.module === b.module;
      case "ui":
      case "sched":
      case "host":
        return b.kind === a.kind;
      default:
        return unreachable(a, "capability");
    }
  }

  private unit(a: UnitDef, b: UnitDef): boolean {
    const capacity = ({ storage }: UnitDef) => (storage.kind === "pool" ? storage.capacity : null);
    return (
      a.id === b.id &&
      a.kind === b.kind &&
      a.lexical === b.lexical &&
      a.link === b.link &&
      a.storage.kind === b.storage.kind &&
      capacity(a) === capacity(b) &&
      a.cap === b.cap &&
      a.origin.def === b.origin.def &&
      all(a.cells, b.cells, is) &&
      all(a.reactions, b.reactions, is) &&
      all(a.tasks, b.tasks, is) &&
      all(a.children, b.children, (x, y) => x.unit === y.unit && x.via === y.via && x.controller === y.controller) &&
      a.setup === b.setup &&
      a.dispose === b.dispose
    );
  }

  private cellKind(a: CellKind, b: CellKind): boolean {
    switch (a.kind) {
      case "signal":
        return b.kind === a.kind && this.equals(a.equals, b.equals);
      case "ref":
      case "reactive":
        return b.kind === a.kind && a.deep === b.deep;
      case "memo":
        return b.kind === a.kind && a.reaction === b.reaction && this.equals(a.equals, b.equals);
      case "computed":
      case "reactionState":
        return b.kind === a.kind && a.reaction === b.reaction;
      case "rowItem":
        return b.kind === a.kind && a.storage === b.storage;
      case "plain":
      case "prop":
      case "node":
      case "link":
        return b.kind === a.kind;
      default:
        return unreachable(a, "cell kind");
    }
  }

  private equals(a: CellEquals, b: CellEquals): boolean {
    return a.kind === "fn" ? b.kind === "fn" && a.fn === b.fn : a.kind === b.kind;
  }

  private reaction(a: ReactionDef, b: ReactionDef): boolean {
    const key = (x: DepKey, y: DepKey) => x.cell === y.cell && this.via(x.via, y.via) && all(x.path, y.path, (s, t) => this.depStep(s, t));
    const keys = (x: readonly DepKey[], y: readonly DepKey[]) => all(x, y, key);
    return (
      a.id === b.id && a.unit === b.unit && a.role === b.role && a.body === b.body && a.refresh === b.refresh && a.dynamicDeps === b.dynamicDeps &&
      keys(a.mayRead, b.mayRead) && keys(a.mayWrite, b.mayWrite) && this.info(a.info, b.info)
    );
  }

  private via(a: DepVia, b: DepVia): boolean {
    switch (a.kind) {
      case "up":
        return b.kind === a.kind && a.levels === b.levels;
      case "self":
      case "singleton":
      case "dynamic":
        return b.kind === a.kind;
      default:
        return unreachable(a, "dependency instance");
    }
  }

  private depStep(a: DepStep, b: DepStep): boolean {
    switch (a.kind) {
      case "field":
        return b.kind === a.kind && a.name === b.name;
      case "elem":
      case "length":
        return b.kind === a.kind;
      default:
        return unreachable(a, "dependency step");
    }
  }

  private info(a: ReactionDef["info"], b: ReactionDef["info"]): boolean {
    switch (a.dialect) {
      case "solid":
        return b.dialect === a.dialect && a.firstRun === b.firstRun && a.explicitDeps === b.explicitDeps && a.defer === b.defer;
      case "vue":
        return b.dialect === a.dialect && a.flush === b.flush && a.explicitDeps === b.explicitDeps && a.immediate === b.immediate && a.once === b.once;
      default:
        return unreachable(a, "reaction info");
    }
  }

  private tree(a: ConstTree, b: ConstTree): boolean {
    if (a.kind === "scalar") return b.kind === "scalar" && constsEqual(a.value, b.value);
    return b.kind === "aggregate" && a.variant === b.variant && all(a.items, b.items, (x, y) => this.tree(x, y));
  }

  private export(a: HostExport, b: HostExport): boolean {
    return a.kind === "fn" ? b.kind === "fn" && a.fn === b.fn : b.kind === "state" && a.cell === b.cell && a.writable === b.writable;
  }

  // Functions

  private fn(a: MirFn, b: MirFn): boolean {
    const local = (x: MirLocal, y: MirLocal) => x.name === y.name && x.mutable === y.mutable && x.binding === y.binding && this.ty(x.ty, y.ty);
    return (
      a.id === b.id && a.role === b.role && a.origin.def === b.origin.def && a.async === b.async && a.labelCount === b.labelCount &&
      all(a.caps, b.caps, (x, y) => x.cap === y.cap && x.mode === y.mode) &&
      all(a.params, b.params, is) &&
      this.ty(a.ret, b.ret) &&
      nullable(a.retRef, b.retRef, (x, y) => this.retRef(x, y)) &&
      all(a.locals, b.locals, local) &&
      nullable(a.body, b.body, this.block)
    );
  }

  private retRef(a: RetRef, b: RetRef): boolean {
    switch (a.kind) {
      case "param":
        return b.kind === a.kind && a.local === b.local;
      case "cap":
        return b.kind === a.kind && a.cap === b.cap;
      default:
        return unreachable(a, "reference result");
    }
  }

  private readonly block = (a: MirBlock, b: MirBlock): boolean => all(a.stmts, b.stmts, (x, y) => this.stmt(x, y));

  private stmt(a: MirStmt, b: MirStmt): boolean {
    switch (a.kind) {
      case "let":
        return b.kind === a.kind && a.local === b.local && nullable(a.value, b.value, this.rvalue);
      case "assign":
        return b.kind === a.kind && this.place(a.place, b.place) && this.rvalue(a.value, b.value);
      case "eval":
        return b.kind === a.kind && this.rvalue(a.value, b.value);
      case "if":
        return b.kind === a.kind && this.operand(a.cond, b.cond) && this.block(a.then, b.then) && nullable(a.else, b.else, this.block);
      case "match":
        return (
          b.kind === a.kind && a.exhaustive === b.exhaustive && this.place(a.scrutinee, b.scrutinee) &&
          all(a.arms, b.arms, (x, y) => this.pattern(x.pattern, y.pattern) && this.binds(x.binds, y.binds) && this.block(x.body, y.body))
        );
      case "unwrap":
        return b.kind === a.kind && a.trap === b.trap && this.place(a.place, b.place) && this.pattern(a.pattern, b.pattern) && this.binds(a.binds, b.binds);
      case "sortBy":
        return b.kind === a.kind && a.a === b.a && a.b === b.b && a.result === b.result && this.place(a.target, b.target) && this.block(a.body, b.body);
      case "loop":
      case "block":
        return b.kind === a.kind && a.label === b.label && this.block(a.body, b.body);
      case "forRange":
        return (
          b.kind === a.kind && a.label === b.label && a.local === b.local && a.reverse === b.reverse &&
          this.operand(a.from, b.from) && this.operand(a.to, b.to) && this.block(a.body, b.body)
        );
      case "forEach":
        return b.kind === a.kind && a.label === b.label && a.item === b.item && a.index === b.index && this.operand(a.source, b.source) && this.block(a.body, b.body);
      case "break":
      case "continue":
        return b.kind === a.kind && a.label === b.label;
      case "return":
        return b.kind === a.kind && nullable(a.value, b.value, this.operand);
      case "trap":
        return b.kind === a.kind && a.reason === b.reason && nullable(a.message, b.message, this.operand);
      case "note":
        return b.kind === a.kind && a.id === b.id && a.shared === b.shared && this.place(a.place, b.place);
      default:
        return unreachable(a, "statement");
    }
  }

  private binds(a: readonly MatchBind[], b: readonly MatchBind[]): boolean {
    return all(a, b, (x, y) => x.field === y.field && x.local === y.local);
  }

  private pattern(a: MatchPattern, b: MatchPattern): boolean {
    switch (a.kind) {
      case "variant":
        return b.kind === a.kind && a.name === b.name;
      case "const":
        return b.kind === a.kind && all(a.values, b.values, constsEqual);
      case "some":
      case "none":
      case "default":
        return b.kind === a.kind;
      default:
        return unreachable(a, "pattern");
    }
  }

  private readonly rvalue = (a: Rvalue, b: Rvalue): boolean => {
    switch (a.kind) {
      case "use":
        return b.kind === a.kind && this.operand(a.value, b.value) && makes(a.makes, b.makes);
      case "unary":
        return b.kind === a.kind && a.op === b.op && this.operand(a.value, b.value);
      case "binary":
        return b.kind === a.kind && a.op === b.op && this.operand(a.left, b.left) && this.operand(a.right, b.right);
      case "cast":
        return b.kind === a.kind && this.ty(a.to, b.to) && this.operand(a.value, b.value);
      case "aggregate":
        return (
          b.kind === a.kind && this.ty(a.ty, b.ty) && this.how(a.how, b.how) && makes(a.makes, b.makes) &&
          all(a.fields, b.fields, (x, y) => x.name === y.name && this.operand(x.value, y.value))
        );
      case "array":
        return b.kind === a.kind && this.ty(a.elem, b.elem) && all(a.items, b.items, this.operand);
      case "call":
        return b.kind === a.kind && a.fn === b.fn && all(a.args, b.args, this.operand);
      case "rt":
        return (
          b.kind === a.kind && a.op === b.op && all(a.tyArgs, b.tyArgs, this.ty) && all(a.statics, b.statics, (x, y) => this.rtStatic(x, y)) &&
          all(a.args, b.args, this.operand) && this.ty(a.ty, b.ty) && makes(a.makes, b.makes)
        );
      case "await":
        return b.kind === a.kind && this.wait(a.wait, b.wait);
      case "ref":
        return b.kind === a.kind && a.mutable === b.mutable && this.place(a.place, b.place);
      case "take":
        return b.kind === a.kind && this.place(a.place, b.place);
      case "replace":
        return b.kind === a.kind && this.place(a.place, b.place) && this.operand(a.value, b.value);
      case "clone":
        return b.kind === a.kind && a.reason === b.reason && this.operand(a.value, b.value);
      default:
        return unreachable(a, "rvalue");
    }
  };

  private how(a: AggregateKind, b: AggregateKind): boolean {
    const variant = (how: AggregateKind) => (how.kind === "union" || how.kind === "sum" ? how.variant : null);
    return a.kind === b.kind && variant(a) === variant(b);
  }

  private rtStatic(a: RtStatic, b: RtStatic): boolean {
    switch (a.kind) {
      case "cell":
        return b.kind === a.kind && a.cell === b.cell;
      case "reaction":
        return b.kind === a.kind && a.reaction === b.reaction;
      case "unit":
        return b.kind === a.kind && a.unit === b.unit;
      case "task":
        return b.kind === a.kind && a.task === b.task;
      case "handler":
        return b.kind === a.kind && a.handler === b.handler;
      case "fn":
        return b.kind === a.kind && a.fn === b.fn;
      case "static":
        return b.kind === a.kind && a.static === b.static;
      case "name":
      case "int":
        return b.kind === a.kind && a.value === b.value;
      default:
        return unreachable(a, "static argument");
    }
  }

  private wait(a: MirWait, b: MirWait): boolean {
    switch (a.kind) {
      case "frames":
        return b.kind === a.kind && this.operand(a.count, b.count);
      case "after":
        return b.kind === a.kind && this.operand(a.ms, b.ms);
      case "until":
        return b.kind === a.kind && a.fn === b.fn && all(a.args, b.args, this.operand);
      case "task":
      case "join":
        return b.kind === a.kind && this.operand(a.task, b.task);
      case "all":
      case "any":
        return b.kind === a.kind && all(a.members, b.members, (x, y) => this.wait(x, y));
      case "animation":
        return b.kind === a.kind && this.operand(a.animation, b.animation);
      case "request":
        return b.kind === a.kind && this.operand(a.request, b.request);
      case "flush":
        return b.kind === a.kind;
      default:
        return unreachable(a, "wait");
    }
  }

  private readonly operand = (a: Operand, b: Operand): boolean => {
    if (a.kind === "const") return b.kind === "const" && constsEqual(a.value, b.value) && this.ty(a.ty, b.ty);
    return b.kind === a.kind && this.place(a.place, b.place);
  };

  private place(a: Place, b: Place): boolean {
    return (
      this.base(a.base, b.base) && all(a.proj, b.proj, (x, y) => this.step(x, y)) && this.ty(a.ty, b.ty) &&
      a.of?.note === b.of?.note && a.of?.depth === b.of?.depth
    );
  }

  private base(a: PlaceBase, b: PlaceBase): boolean {
    switch (a.kind) {
      case "local":
        return b.kind === a.kind && a.local === b.local;
      case "cell":
        return b.kind === a.kind && a.cell === b.cell && a.access === b.access && this.operand(a.instance, b.instance);
      case "cap":
        return b.kind === a.kind && a.cap === b.cap;
      case "static":
        return b.kind === a.kind && a.static === b.static;
      default:
        return unreachable(a, "place base");
    }
  }

  private step(a: Projection, b: Projection): boolean {
    switch (a.kind) {
      case "field":
      case "variant":
        return b.kind === a.kind && a.name === b.name;
      case "variantField":
        return b.kind === a.kind && a.variant === b.variant && a.field === b.field;
      case "tupleField":
        return b.kind === a.kind && a.index === b.index;
      case "index":
        return b.kind === a.kind && this.operand(a.index, b.index);
      case "unit":
        return b.kind === a.kind && this.operand(a.instance, b.instance);
      case "cell":
        return b.kind === a.kind && a.cell === b.cell;
      case "some":
      case "inner":
        return b.kind === a.kind;
      default:
        return unreachable(a, "projection");
    }
  }
}
