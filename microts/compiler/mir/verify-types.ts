// Types: every type a program stores or names is one MIR has, and every nominal type
// has a layout.
//
// The walk does not enter the definition of an object type: the fields of every
// `StructDef` are visited once, and they have the types of the shape.

import { unreachable } from "../support/assert.ts";
import type { MirLocalId, SumId, TyId } from "../support/ids.ts";
import { OWNED_REPR, TypeFacts } from "../types/facts.ts";
import type { MirFn, MirStmt, Rvalue } from "./nodes.ts";
import { type MirRule, sumFieldTypes, type VerifyContext } from "./verify-report.ts";
import { forEachOperand, forEachStmt, rvalueOf } from "./walk.ts";

interface Defect {
  readonly rule: MirRule;
  readonly what: string;
}

export function checkTypes(cx: VerifyContext): void {
  new TypeChecker(cx).program();
}

class TypeChecker {
  /** What is wrong inside a type, each rule once. */
  private readonly known = new Map<TyId, readonly Defect[]>();

  constructor(private readonly cx: VerifyContext) {}

  program(): void {
    const { program, types } = this.cx;
    const { structs, sums, newtypes } = program.types;
    this.layouts();
    for (const def of structs.values()) for (const f of def.fields) this.use(f.ty, `the field "${def.name}.${f.name}"`);
    for (const id of newtypes.keys()) this.use(types.newtype(id).base, `the newtype "${newtypes.get(id).name}"`);
    for (const sum of sums) {
      for (const v of sum.variants) for (const f of v.fields) this.use(f.ty, `the field "${sum.name}::${v.name}.${f.name}"`);
    }
    for (const cell of program.cells) this.use(cell.ty, `the cell "${cell.name}"`);
    for (const task of program.tasks) this.use(task.result, `the result of the task "${task.name}"`);
    for (const def of program.statics) this.use(def.ty, `the static "${def.name}"`);
    for (const fn of program.fns) this.fn(fn);
  }

  private fn(fn: MirFn): void {
    const { entry } = this.cx.program;
    const dispatches = fn.id === entry.runReaction || fn.id === entry.runHandler || fn.id === entry.resumeTask;
    const erased = new Set<MirLocalId>(dispatches ? fn.params : []);
    if (fn.body !== null) {
      forEachStmt(fn.body, (stmt) => {
        if (stmt.kind === "let" && stmt.value !== null && erases(stmt.value)) erased.add(stmt.local);
      });
    }
    for (const [id, local] of fn.locals.entries()) {
      const allowed = local.binding !== "value" ? "unitdata-type" : erased.has(id) ? "instance-type" : null;
      this.use(local.ty, `the local _${id}`, fn, null, allowed);
    }
    this.use(fn.ret, "the return type", fn);
    if (fn.body === null) return;
    forEachStmt(fn.body, (stmt) => {
      const value = rvalueOf(stmt);
      if (value !== null) for (const ty of typesIn(value)) this.use(ty, "a value", fn, stmt, erases(value) ? "instance-type" : null);
      forEachOperand(stmt, (operand) => {
        if (operand.kind === "const") this.use(operand.ty, "a constant", fn, stmt);
      });
    });
  }

  /** `allowed` is the rule that does not apply here to the type itself; it still applies to what the type contains. */
  private use(ty: TyId, where: string, fn: MirFn | null = null, stmt: MirStmt | null = null, allowed: MirRule | null = null): void {
    const { kind } = this.cx.types.get(ty);
    const exempt = kind === "instance" || kind === "unitdata" ? allowed : null;
    for (const { rule, what } of this.defects(ty)) {
      if (rule !== exempt) this.cx.report(rule, `${where} has the type ${this.cx.show(ty)}: ${what}`, fn, stmt);
    }
  }

  private defects(id: TyId): readonly Defect[] {
    let known = this.known.get(id);
    if (known === undefined) {
      known = this.find(id);
      this.known.set(id, known);
    }
    return known;
  }

  private find(id: TyId): readonly Defect[] {
    const { program, types } = this.cx;
    const nominal = program.types;
    const layout = (present: boolean): readonly Defect[] => (present ? [] : [{ rule: "type-layout", what: `${this.cx.show(id)} has no layout` }]);
    const ty = types.get(id);
    switch (ty.kind) {
      case "error":
      case "param":
      case "fn":
      case "cell":
        return [{ rule: "type-kind", what: `"${ty.kind}" is not a type of MIR` }];
      case "view":
        return [{ rule: "view-value", what: "a view is not a value of the finished program" }];
      case "never":
      case "unit":
      case "bool":
      case "int":
      case "usize":
      case "float":
      case "str":
      case "noderef":
        return [];
      case "array":
      case "fixed":
        return this.defects(ty.elem);
      case "option":
      case "cap":
        return this.defects(ty.inner);
      case "task":
        return this.defects(ty.result);
      case "tuple": {
        const all = ty.elems.flatMap((elem) => this.defects(elem));
        return all.filter((defect, i) => all.findIndex((other) => other.rule === defect.rule) === i);
      }
      case "object":
        return layout(nominal.structs.has(ty.shape));
      case "enum":
        return layout(nominal.enums.has(ty.def));
      case "union":
        return layout(nominal.unions.has(ty.def));
      case "newtype":
        return layout(nominal.newtypes.has(ty.def));
      case "sum":
        return nominal.sums.has(ty.def) ? [] : [{ rule: "dangling-id", what: `the sum ${ty.def} does not exist` }];
      case "unitref":
        return program.units.has(ty.unit) ? [] : [{ rule: "dangling-id", what: `the unit ${ty.unit} does not exist` }];
      case "instance":
        return [{ rule: "instance-type", what: "a reference to an instance of any unit is not stored" }];
      case "unitdata": {
        const exists = program.units.has(ty.unit);
        return [exists ? { rule: "unitdata-type", what: "the storage of an instance is not a value" } : { rule: "dangling-id", what: `the unit ${ty.unit} does not exist` }];
      }
      default:
        return unreachable(ty, "type");
    }
  }

  /** Field and variant lists against the definitions in the interner. */
  private layouts(): void {
    const { program, types } = this.cx;
    const { structs, enums, unions } = program.types;
    const bad = (message: string) => this.cx.report("type-layout", message);
    for (const { shape, name, fields } of structs.values()) {
      if (!types.isShapeDefined(shape)) {
        bad(`the shape of the struct "${name}" is not defined`);
        continue;
      }
      const expected = new Set(types.shape(shape).declOrder);
      const fits = fields.length === expected.size && fields.every((f) => expected.has(f.name));
      if (!fits) bad(`the struct "${name}" does not have the fields of its shape`);
      for (const field of fields) {
        const def = types.fieldOf(shape, field.name);
        const source = def && types.valueType(def);
        if (source === undefined || source === field.ty) continue;
        bad(`the field "${name}.${field.name}" has the type ${this.cx.show(field.ty)}, the shape ${this.cx.show(source)}`);
      }
    }
    for (const { def, name, variantNames } of enums.values()) {
      if (variantNames.length !== types.enumDef(def).variants.length) bad(`the enum "${name}" does not have one name per variant`);
    }
    for (const { def, name, variantNames } of unions.values()) {
      const { variants } = types.unionDef(def);
      if (variantNames.length !== variants.length) bad(`the union "${name}" does not have one name per variant`);
      for (const { tag, shape } of variants) if (!structs.has(shape)) bad(`the member "${tag}" of the union "${name}" has no struct`);
    }
  }
}

function erases(value: Rvalue): boolean {
  return value.kind === "rt" && value.op === "unit.erase";
}

/** The rules about sums that need every sum of the program to exist. */
export function checkSums(cx: VerifyContext): void {
  const { sums } = cx.program.types;
  const events = [...sums].filter((sum) => sum.origin === "input-event");
  for (const { name } of events.slice(1)) cx.report("input-event-sum", `"${name}" is a second sum with the origin input-event`);
  if (cx.facts === null) return;
  for (const { id, name, variants } of sums) {
    if (!cx.facts.recursive(cx.types.sum(id))) continue;
    for (const variant of variants) {
      for (const field of variant.fields) {
        if (!field.boxed && storesSum(cx, id, field.ty)) cx.report("sum-boxed", `the field "${name}::${variant.name}.${field.name}" stores a value of its own sum and is not boxed`);
      }
    }
  }
}

/** Whether a value of the type `part` holds one of the sum inline: the sum with this field alone is recursive. */
function storesSum({ program, types }: VerifyContext, sum: SumId, part: TyId): boolean {
  const facts = new TypeFacts(types, OWNED_REPR, { fields: (id) => (id === sum ? [part] : sumFieldTypes(program, id)) });
  return facts.recursive(types.sum(sum));
}

/** The types an rvalue names itself. Those of its places come from declarations. */
function typesIn(value: Rvalue): readonly TyId[] {
  switch (value.kind) {
    case "cast":
      return [value.to];
    case "aggregate":
      return [value.ty];
    case "array":
      return [value.elem];
    case "rt":
      return [...value.tyArgs, value.ty];
    case "use":
    case "unary":
    case "binary":
    case "call":
    case "await":
    case "ref":
    case "take":
    case "replace":
    case "clone":
      return [];
    default:
      return unreachable(value, "rvalue");
  }
}
