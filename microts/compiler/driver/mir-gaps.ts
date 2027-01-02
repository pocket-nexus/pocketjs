/**
 * The constructs of MIR that a stage has no code for yet.
 *
 * The lowering of TypeScript reports such a construct at its source and makes no MIR for it, so
 * the passes and the emitter take its presence for a defect of the compiler. The text form of
 * MIR can state the whole language, and its author made no mistake that a verifier could find.
 * So the driver asks here before it runs a stage, and reports what the stage lacks. A stage
 * that is built takes its lines out of this file.
 */

import type { ConstTree, MirFn, MirProgram } from "../mir/nodes.ts";
import { unionMember } from "../mir/place.ts";
import { forEachPlace, forEachRvalue, forEachStmt, usedRtOps } from "../mir/visit.ts";
import { unreachable } from "../support/assert.ts";
import type { FnId, TyId } from "../support/ids.ts";
import { NO_SPAN, type Span } from "../support/span.ts";
import type { TypeInterner } from "../types/interner.ts";

export interface MirGap {
  readonly what: string;
  readonly span: Span;
}

/** The passes that lower a part of the language that is not built. */
export type LoweringPass = "lower-tasks" | "lower-view" | "lower-reactive";

/** What the pass has no lowering for. */
export function gapsOfPass(pass: LoweringPass, program: MirProgram): readonly MirGap[] {
  return [...lowered(program)].filter((gap) => gap.pass === pass).map(({ what, span }) => ({ what, span }));
}

/** What the emitter has no form for. */
export function gapsOfEmitter(program: MirProgram, types: TypeInterner): readonly MirGap[] {
  return [...new EmitterGaps(program, types).all()];
}

// ------------------------------------------------------------------------------------
// The passes
// ------------------------------------------------------------------------------------

interface PassGap extends MirGap {
  readonly pass: LoweringPass;
}

function* lowered(program: MirProgram): Generator<PassGap> {
  const spanOf = (fn: FnId): Span => program.fns.get(fn).origin.span;
  for (const { name, fn } of program.tasks) yield { pass: "lower-tasks", what: `the task "${name}"`, span: spanOf(fn) };
  for (const { name, fn } of program.handlers) yield { pass: "lower-view", what: `the handler "${name}"`, span: spanOf(fn) };
  for (const { name, role, body } of program.reactions) {
    yield { pass: role === "render" || role === "region" ? "lower-view" : "lower-reactive", what: `the ${role} reaction "${name}"`, span: spanOf(body) };
  }
  for (const { name, kind, span } of program.cells) {
    if (kind.kind !== "plain") yield { pass: kind.kind === "node" || kind.kind === "rowItem" ? "lower-view" : "lower-reactive", what: `the ${kind.kind} cell "${name}"`, span };
  }
  for (const fn of program.fns) yield* loweredInBody(program, fn);
}

function* loweredInBody(program: MirProgram, fn: MirFn): Generator<PassGap> {
  const at = (pass: LoweringPass, what: string): PassGap => ({ pass, what: `${what} "${fn.name}"`, span: fn.origin.span });
  if (fn.async) yield at("lower-tasks", "the async function");
  let hasAwait = false;
  forEachRvalue(fn, ({ kind }) => (hasAwait ||= kind === "await"));
  if (hasAwait) yield at("lower-tasks", "an await in");
  for (const op of usedRtOps(fn)) if (op === "cell.notify" || op === "cell.track") yield at("lower-reactive", `the operation "${op}" in`);
  if (fn.body === null) return;
  const accesses = new Set<string>();
  forEachStmt(fn.body, (stmt) =>
    forEachPlace(stmt, fn, ({ base }) => {
      if (base.kind === "cell" && base.access !== "raw") accesses.add(`the ${base.access} access to the cell "${program.cells.get(base.cell).name}" in`);
    }),
  );
  for (const what of accesses) yield at("lower-reactive", what);
}

// ------------------------------------------------------------------------------------
// The emitter
// ------------------------------------------------------------------------------------

/** The parts of the state that views and tasks bring, and values that a static cannot hold. */
class EmitterGaps {
  /** Whether a type has a part without a form. False for a type whose parts are being looked at. */
  private readonly formless = new Map<TyId, boolean>();
  /** The types of the fields that are stored behind a box. */
  private readonly boxed: ReadonlySet<TyId>;

  constructor(
    private readonly program: MirProgram,
    private readonly types: TypeInterner,
  ) {
    const { structs, sums } = program.types;
    const fields = [...[...structs.values()].flatMap((struct) => struct.fields), ...[...sums].flatMap(({ variants }) => variants.flatMap((variant) => variant.fields))];
    this.boxed = new Set(fields.filter(({ boxed }) => boxed).map(({ ty }) => ty));
  }

  *all(): Generator<MirGap> {
    const { entry, caps, units, cells, fns, statics } = this.program;
    for (const slot of ["runReaction", "runHandler", "resumeTask"] as const) {
      const fn = entry[slot];
      if (fn !== null) yield { what: `the entry "${slot}"`, span: fns.get(fn).origin.span };
    }
    for (const { name, kind } of caps) {
      if (kind.kind !== "unit" && kind.kind !== "host") yield { what: `the capability "${name}" of the kind "${kind.kind}"`, span: NO_SPAN };
    }
    for (const { name, storage, origin } of units) {
      if (storage.kind !== "singleton") yield { what: `the unit "${name}" with the storage "${storage.kind}"`, span: origin.span };
    }
    for (const { name, ty, span } of cells) if (this.isFormless(ty)) yield { what: `the type of the cell "${name}"`, span };
    for (const { name, body, ret, locals, origin } of fns) {
      if (body === null) yield { what: `the extern function "${name}"`, span: origin.span };
      else if (this.isFormless(ret) || [...locals].some(({ ty }) => this.isFormless(ty))) yield { what: `a type in the function "${name}"`, span: origin.span };
    }
    for (const { name, ty, value } of statics) {
      // A text that is a static of its own has a form; one inside another value allocates.
      if (value.kind !== "const" || value.value.kind === "scalar") continue;
      const part = this.allocated(value.value, ty);
      if (part !== null) yield { what: `the static "${name}" with ${part} inside`, span: NO_SPAN };
    }
  }

  private isFormless(id: TyId): boolean {
    const known = this.formless.get(id);
    if (known !== undefined) return known;
    this.formless.set(id, false);
    const found = this.hasFormlessPart(id);
    this.formless.set(id, found);
    return found;
  }

  private hasFormlessPart(id: TyId): boolean {
    const { types, program } = this;
    const ty = types.get(id);
    const some = (parts: readonly TyId[]): boolean => parts.some((part) => this.isFormless(part));
    switch (ty.kind) {
      case "cell":
      case "view":
      case "noderef":
      case "task":
      case "instance":
      case "fn":
      case "param":
      case "error":
        return true;
      case "unitref":
      case "unitdata":
        return program.units.get(ty.unit).storage.kind !== "singleton";
      case "option":
      case "cap":
        return some([ty.inner]);
      case "array":
      case "fixed":
        return some([ty.elem]);
      case "tuple":
        return some(ty.elems);
      case "newtype":
        return some([types.newtype(ty.def).base]);
      case "object":
        return some(program.types.structs.get(ty.shape).fields.map((field) => field.ty));
      case "union":
        return some(types.unionDef(ty.def).variants.map(({ shape }) => types.object(shape)));
      case "sum":
        return some(program.types.sums.get(ty.def).variants.flatMap(({ fields }) => fields.map((field) => field.ty)));
      case "never":
      case "unit":
      case "null":
      case "bool":
      case "int":
      case "usize":
      case "float":
      case "str":
      case "enum":
        return false;
      default:
        return unreachable(ty, "type");
    }
  }

  /** The first part of a constant that Rust cannot build at compile time: one that allocates, or a value without a constant form. */
  private allocated(tree: ConstTree, id: TyId): string | null {
    const { types, program } = this;
    if (tree.kind === "scalar") return tree.value.kind === "str" && tree.value.value !== "" ? "a text" : null;
    const ty = types.get(id);
    const { items, variant } = tree;
    /** `parts` has the types of the items. */
    const first = (parts: readonly TyId[]): string | null => {
      for (const [i, part] of parts.entries()) {
        const item = items[i];
        const found = item === undefined ? null : this.allocated(item, part);
        if (found !== null) return found;
      }
      return null;
    };
    switch (ty.kind) {
      case "object": {
        const { fields } = program.types.structs.get(ty.shape);
        return fields.some((field) => field.boxed) ? "a boxed field" : first(fields.map((field) => field.ty));
      }
      case "tuple":
        return first(ty.elems);
      case "fixed":
        return first(items.map(() => ty.elem));
      case "array":
        return items.length > 0 ? "an array that is not empty" : null;
      case "option":
        return this.boxed.has(id) ? "a boxed value" : first([ty.inner]);
      case "newtype":
        return first([types.newtype(ty.def).base]);
      case "union": {
        const member = variant === null ? undefined : unionMember(types, program.types, ty.def, variant);
        return first(member === undefined ? [] : [member]);
      }
      default:
        // A buffer and a closure have no constant form, and every other type has no parts.
        return `a value of the kind "${ty.kind}"`;
    }
  }
}
