// The modules whose exports have a meaning to the compiler, as data. An export is looked
// up by its name in the module that exports it; user code is matched by symbol only.
//
// The numeric types, library functions and host elements are those of
// contracts/spec/microts.ts; tests/microts/syntax/wellknown-modules.test.ts compares them.

import type { FrameworkId } from "../driver/app-config.ts";
import { unreachable } from "../support/assert.ts";

/** The owner of an API. "core" APIs are available to both frameworks. */
export type Dialect = "core" | FrameworkId;

const NUMERIC_TYPES = ["i8", "i16", "i32", "i64", "u8", "u16", "u32", "u64", "usize", "f32", "f64"] as const;
export type NumericTypeName = (typeof NUMERIC_TYPES)[number];

const STD_FUNCTIONS = [
  // Lengths, rounding and arithmetic
  ...(["len", "trunc", "floor", "ceil", "round", "idiv", "imod", "min", "max", "abs", "clamp", "fixed"] as const),
  ...(["sqrt", "sin", "cos", "tan", "asin", "acos", "atan", "exp", "log", "atan2", "pow", "hypot"] as const),
  // Arrays: in-place operations, then functions that return a new value
  ...(["push", "pop", "insert", "removeAt", "clear", "truncate"] as const),
  ...(["fillRange", "copyRange", "fillRect", "copyRect"] as const),
  ...(["fill", "map", "filter", "find", "some"] as const),
  // Values, text and embedded data
  ...(["copy", "equals", "codePoints", "fromCodePoint", "embedBytes"] as const),
] as const;
export type StdFunction = (typeof STD_FUNCTIONS)[number];

const TASK_APIS = ["frames", "after", "until", "join", "all", "any", "cancel"] as const;
export type TaskApi = (typeof TASK_APIS)[number];

const INPUT_TABLES = [
  "BTN",
  "RelativeAxis",
  "RelativeAxisUnits",
  "MotionLevel",
  "MotionQuality",
  "MotionReferenceFrame",
] as const;
export type InputTable = (typeof INPUT_TABLES)[number];

const ANIMATION_APIS = ["animate", "jump", "createNodeRef"] as const;
export type AnimationApi = (typeof ANIMATION_APIS)[number];

const HOST_ELEMENT_NAMES = ["View", "Text", "Image", "ActionHandler", "AxisHandler", "MotionHandler"] as const;
export type HostElementName = (typeof HOST_ELEMENT_NAMES)[number];

const SOLID_APIS = [
  ...(["createSignal", "createMemo", "createEffect", "createRenderEffect", "createComputed"] as const),
  ...(["on", "batch", "untrack", "createContext", "useContext", "children", "mergeProps", "splitProps"] as const),
  ...(["Show", "Switch", "Match", "For", "Index"] as const),
] as const;
/** "KeyedFor" is the framework's For: rows are keyed by `by`, and the child receives accessors. */
export type SolidApi = (typeof SOLID_APIS)[number] | "KeyedFor";

const VUE_MACROS = [
  "defineProps",
  "withDefaults",
  "defineEmits",
  "defineModel",
  "defineSlots",
  "defineExpose",
] as const;
const VUE_APIS = [
  ...(["ref", "shallowRef", "computed", "watch", "watchEffect", "provide", "inject", "nextTick"] as const),
  ...(["toRef", "toRefs", "unref"] as const),
  ...VUE_MACROS,
] as const;
export type VueApi = (typeof VUE_APIS)[number];

const SOLID_HOOKS = ["onMount", "onCleanup"] as const;
const VUE_HOOKS = ["onMounted", "onUnmounted", "onBeforeUnmount"] as const;
export type LifecycleApi = (typeof SOLID_HOOKS)[number] | (typeof VUE_HOOKS)[number];

const SOLID_TYPES = ["Accessor", "Setter", "Signal", "Context", "JSX.Element"] as const;
const VUE_TYPES = [
  ...(["Ref", "ShallowRef", "ComputedRef", "WritableComputedRef", "ModelRef"] as const),
  ...(["InjectionKey", "MaybeRef", "MaybeRefOrGetter"] as const),
] as const;
export type WellKnownTypeName =
  | "Cap"
  | "StyleClass"
  | "NodeRef"
  | (typeof SOLID_TYPES)[number]
  | (typeof VUE_TYPES)[number];

/** What an export means, without its owner. */
export type WellKnownApi =
  /** As a type, the number type. As a callee, the conversion to it: both share one symbol. */
  | { readonly kind: "numeric"; readonly ty: NumericTypeName }
  | { readonly kind: "unit"; readonly unit: "px" | "deg" | "ms" | "color" }
  | { readonly kind: "type"; readonly name: WellKnownTypeName }
  | { readonly kind: "std"; readonly fn: StdFunction }
  | { readonly kind: "solid"; readonly api: SolidApi }
  | { readonly kind: "vue"; readonly api: VueApi }
  | { readonly kind: "component"; readonly element: HostElementName }
  | { readonly kind: "task"; readonly api: TaskApi }
  /** A table of integer constants. */
  | { readonly kind: "input"; readonly name: InputTable }
  | { readonly kind: "animation"; readonly api: AnimationApi }
  | { readonly kind: "lifecycle"; readonly api: LifecycleApi };

/** Whether the export is a type. A numeric type is also a value, the conversion to it. */
export function describesType(api: WellKnownApi): boolean {
  switch (api.kind) {
    case "numeric":
    case "unit":
    case "type":
      return true;
    case "std":
    case "solid":
    case "vue":
    case "component":
    case "task":
    case "input":
    case "animation":
    case "lifecycle":
      return false;
    default:
      return unreachable(api);
  }
}

export interface WellKnownModule {
  readonly specifier: string;
  readonly dialect: Dialect;
  /** Export name → meaning. "A.B" is the export B of the namespace A. */
  readonly exports: Readonly<Record<string, WellKnownApi>>;
  /** Exports the package also declares as global variables. */
  readonly globals?: readonly string[];
  /** The framework whose programs contain this module without an import of it. */
  readonly prelude?: FrameworkId;
}

type Exports = Readonly<Record<string, WellKnownApi>>;

/** One entry per name, from a name to its descriptor. */
function entries<N extends string>(names: readonly N[], describe: (name: N) => WellKnownApi): Exports {
  return Object.fromEntries(names.map((name) => [name, describe(name)]));
}

const STD: Exports = {
  ...entries(NUMERIC_TYPES, (ty) => ({ kind: "numeric", ty })),
  Px: { kind: "unit", unit: "px" },
  Deg: { kind: "unit", unit: "deg" },
  Ms: { kind: "unit", unit: "ms" },
  Color: { kind: "unit", unit: "color" },
  ...entries(["Cap", "StyleClass"], (name) => ({ kind: "type", name })),
  ...entries(STD_FUNCTIONS, (fn) => ({ kind: "std", fn })),
  ...entries(TASK_APIS, (api) => ({ kind: "task", api })),
};
const INPUT = entries(INPUT_TABLES, (name) => ({ kind: "input", name }));
const ANIMATION: Exports = {
  ...entries(ANIMATION_APIS, (api) => ({ kind: "animation", api })),
  NodeSlot: { kind: "type", name: "NodeRef" },
};
const HOST_ELEMENTS = entries(HOST_ELEMENT_NAMES, (element) => ({ kind: "component", element }));

const SOLID_COMPONENTS: Exports = { ...HOST_ELEMENTS, For: { kind: "solid", api: "KeyedFor" } };
const SOLID_LIFECYCLE = entries(SOLID_HOOKS, (api) => ({ kind: "lifecycle", api }));
const SOLID: Exports = {
  ...entries(SOLID_APIS, (api) => ({ kind: "solid", api })),
  ...SOLID_LIFECYCLE,
  ...entries(SOLID_TYPES, (name) => ({ kind: "type", name })),
  JSXElement: { kind: "type", name: "JSX.Element" },
};

const VUE: Exports = {
  ...entries(VUE_APIS, (api) => ({ kind: "vue", api })),
  ...entries(VUE_HOOKS, (api) => ({ kind: "lifecycle", api })),
  ...entries(VUE_TYPES, (name) => ({ kind: "type", name })),
};

export const WELL_KNOWN_MODULES: readonly WellKnownModule[] = [
  { specifier: "@pocketjs/framework/solid/std", dialect: "core", exports: STD, prelude: "solid" },
  { specifier: "@pocketjs/framework/vue-vapor/std", dialect: "core", exports: STD, prelude: "vue" },
  { specifier: "@pocketjs/framework/input", dialect: "core", exports: INPUT },
  { specifier: "@pocketjs/framework/vue-vapor/input", dialect: "core", exports: INPUT },
  { specifier: "@pocketjs/framework/animation", dialect: "core", exports: ANIMATION },
  { specifier: "@pocketjs/framework/vue-vapor/animation", dialect: "core", exports: ANIMATION },

  { specifier: "solid-js", dialect: "solid", exports: SOLID },
  {
    specifier: "@pocketjs/framework/solid/reactive",
    dialect: "solid",
    exports: entries(["createSignal", "createMemo", "createEffect", "on"], (api) => ({ kind: "solid", api })),
  },
  { specifier: "@pocketjs/framework/solid/components", dialect: "solid", exports: SOLID_COMPONENTS },
  { specifier: "@pocketjs/framework/components", dialect: "solid", exports: SOLID_COMPONENTS },
  { specifier: "@pocketjs/framework/solid/lifecycle", dialect: "solid", exports: SOLID_LIFECYCLE },
  { specifier: "@pocketjs/framework/lifecycle", dialect: "solid", exports: SOLID_LIFECYCLE },

  { specifier: "vue", dialect: "vue", exports: VUE, globals: [...VUE_MACROS, "defineOptions"] },
  {
    specifier: "@pocketjs/framework/vue-vapor/reactive",
    dialect: "vue",
    exports: entries(["watch", "watchEffect"], (api) => ({ kind: "vue", api })),
  },
  { specifier: "@pocketjs/framework/vue-vapor/components", dialect: "vue", exports: HOST_ELEMENTS },
  {
    specifier: "@pocketjs/framework/vue-vapor/lifecycle",
    dialect: "vue",
    exports: entries(["onMounted", "onUnmounted"], (api) => ({ kind: "lifecycle", api })),
  },
];
