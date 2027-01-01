import { expect, test } from "bun:test";
import type { HirExpr } from "../../../microts/compiler/hir/nodes.ts";
import { type HirPrintOptions, printDef, printExpr, printModule, printProgram, printStmt } from "../../../microts/compiler/hir/print.ts";
import { type DefId, idOf, type LocalId, type ModuleId } from "../../../microts/compiler/support/ids.ts";
import { field } from "../types/helpers.ts";
import { Kit, type Sample, SPAN } from "./kit.ts";
import { allSamples, asyncTasks, coreForms, counter, solidForms, solidList, vueCounter, vueForms } from "./samples.ts";

function defNamed({ program, types }: Sample, name: string, options?: HirPrintOptions): string {
  const def = [...program.defs].find((d) => d.name === name);
  if (def === undefined) throw new Error(`no definition ${name}`);
  return printDef(program, types, def.id, options);
}

/** The lines between the backticks without the indentation of the test. */
function text(strings: TemplateStringsArray): string {
  return strings.join("").split("\n").slice(1, -1).map((line) => line.slice(4)).join("\n");
}

test("a counter module with signals, a memo and an effect", () => {
  const { program, types } = counter();
  expect(printProgram(program, types).trimEnd()).toBe(text`
    solid program, headless "counter"

    source module "counter" {
      export count = count@1
      export increment = increment@4
      init init@0
      module-init init@0(): void {
        const pair#1: [() => i32, Setter<i32>] = solid.createSignal(0)
        init count@1 = pair#1.0
        init setCount@2 = pair#1.1
        init doubled@3 = solid.createMemo(lambda(compute@6))
        solid.createEffect<effect>(lambda(report@7))
      }
      export const count@1: () => i32
      const setCount@2: Setter<i32>
      const doubled@3: () => i32
      export function increment@4(): void {
        solid.setSignal(setCount@2, lambda(next@5), { updater: true })
      }
      lambda next@5(c#0: i32): i32 in increment@4 {
        return c#0 + 1
      }
      lambda compute@6(): i32 in init@0 {
        return count@1() * 2
      }
      lambda report@7(): void in init@0 {
        host.log(\`doubled \${doubled@3()}\`)
      }
    }
  `);
});

test("a component with elements, Show, For and a child component", () => {
  const { program, types } = solidList();
  expect(printProgram(program, types).trimEnd()).toBe(text`
    solid program, app App@2 in "app"

    source module "app" {
      export App = App@2
      init init@0
      module-init init@0(): void {}
      function Row@1(props#0: RowProps): JSX.Element {
        return solid.element<Text>() [
          solid.insert(props#0.label)
        ]
      }
      export function App@2(): JSX.Element {
        const pair#1: [() => Item[], Setter<Item[]>] = solid.createSignal([Item { id: 1, label: "one" }])
        const items#2: () => Item[] = pair#1.0
        const setItems#3: Setter<Item[]> = pair#1.1
        return solid.element<View>({ class: view.classLit("flex-col p-2"), style: { opacity: 1.0 }, focusable: true, @press: lambda(clear@3) }) [
          solid.show(arr.length(items#2()) > 0) {
            children: solid.for<keyed>(items#2(), { by: lambda(by@4) }) {
              children: lambda(children@5)
            }
            fallback: solid.element<Text>() [
              solid.text("Empty")
            ]
          }
        ]
      }
      lambda clear@3(): void in App@2 {
        solid.setSignal(setItems#3, [])
      }
      lambda by@4(item#4: Item): i32 in App@2 {
        return item#4.id
      }
      lambda children@5(item#5: () => Item, index#6: () => i32): JSX.Element in App@2 {
        return solid.component(Row@1, { get label: item#5().label })
      }
    }
  `);
});

test("a single-file component with a ref, a computed, v-if and v-for", () => {
  const { program, types } = vueCounter();
  expect(printProgram(program, types).trimEnd()).toBe(text`
    vue program, app Counter@1 in "Counter"

    source module "Counter" {
      export Counter = Counter@1
      init init@0
      module-init init@0(): void {}
      export sfc-setup Counter@1(props#0: CounterProps): JSX.Element {
        prop title: string
        prop start?: i32 = 0
        prop items: Item[]
        emits change(i32)
        const count#1: Ref<i32> = vue.ref(narrow<some,flow>(props#0.start))
        const doubled#2: ComputedRef<i32> = vue.computed(lambda(get@2))
        return vue.element<View>({ class: view.classLit("p-2"), @press: lambda(press@3) }) [
          vue.element<Text>() [
            vue.text(\`\${props#0.title}: \${vue.refValue(doubled#2)}\`)
          ]
          vue.if {
            branch(vue.refValue(count#1) > 0) [
              vue.for<array>(props#0.items, { value: item#3: Item, index: index#4: i32, key: item#3.id }) [
                vue.element<Text>() [
                  vue.text(\`\${index#4}. \${item#3.label}\`)
                ]
              ]
            ]
            else [
              vue.element<Text>() [
                vue.text(\`Nothing yet\`)
              ]
            ]
          }
        ]
      }
      lambda get@2(): i32 in Counter@1 {
        return vue.refValue(count#1) * 2
      }
      lambda press@3(): void in Counter@1 {
        vue.refValue(count#1) += 1
        vue.emit<"change">(vue.refValue(count#1))
      }
    }
  `);
});

test("async functions with awaits in a loop and every task operation", () => {
  const { program, types } = asyncTasks();
  expect(printProgram(program, types).trimEnd()).toBe(text`
    solid program, headless "tasks"

    extern module "host/pages" {
      export fetchPage = fetchPage@0
      extern async function fetchPage@0(page: i32): i32
    }

    source module "tasks" {
      import "host/pages"
      export load = load@2
      export sequence = sequence@3
      init init@1
      module-init init@1(): void {}
      export async function load@2(pages#0: i32): i32 {
        let total#1: i32 = 0
        for (let page#2: i32 = 0; page#2 < pages#0; page#2 += 1) {
          await task.frames(1)
          total#1 += (await fetchPage@0(page#2))
        }
        return total#1
      }
      export async function sequence@3(): void {
        const node#3: NodeRef = view.createNodeRef()
        await task.after(16)
        await task.until(lambda(ready@4))
        const outcome#4: { kind: "done"; value: i32 } | { kind: "cancelled" } = await task.join(load@2(1))
        const both#5: [i32, i32] = await task.all(load@2(1), load@2(2))
        const first#6: i32 = await task.any(load@2(3), load@2(4))
        const fade#7: "ended" | "replaced" | "dropped" = await task.animate<opacity>(node#3, 0.5, { duration: 200, easing: enum("out"), delay: 50 })
        task.jump<opacity>(node#3, 1.0)
        task.cancel(load@2)
      }
      lambda ready@4(): boolean in sequence@3 {
        return true
      }
    }
  `);
});

test("core expressions and statements", () => {
  expect(defNamed(coreForms(), "last")).toBe(text`
    function last@4<T@5>(items#0: T@5[]): T@5 {
      return items#0[arr.length(items#0) - 1]
    }
  `);
  expect(defNamed(coreForms(), "expressions")).toBe(text`
    export function expressions@8(flag#3: boolean, figure#4: { kind: "circle"; radius: i32 } | { kind: "square"; side: i32 }, names#5: string[]): string {
      let p#6: Point = Point@6(3)
      p#6.y += norm@7(p#6)
      const moved#7: Point = Point { ...p#6, x: -1 }
      const fixed#8: [i32, i32] = [1, 2]
      const pair#9: [i32, string] = tuple(7, "seven")
      const seven#10: string = pair#9.1
      const longest#11: string = last@4<string>([...names#5, "z"])
      const phase#12: "idle" | "busy" = flag#3 ? enum("idle") : enum("busy")
      const both#13: boolean = (!flag#3) && true
      const wide#14: f64 = coerce<int-to-float>(-(1))
      const found#15: i32 | undefined = read@0("level")
      const level#16: i32 = found#15 ?? volume@1
      const sure#17: i32 = narrow<some,assert>(found#15)
      const doubled#19: i32 | undefined = optChain(found#15, value#18: i32 => value#18 * 2)
      const before#21: i32 = seq {
        const old#20: i32 = total@3
        total@3 += 1
        => old#20
      }
      const absent#22: i32 | undefined = none
      const ratio#23: f64 = 1.0 / 0.5
      undefined
      return \`r=\\\`\${narrow<variant,flow>(figure#4).radius}\\\`\`
    }
  `);
  expect(defNamed(coreForms(), "statements")).toBe(text`
    export function statements@9(limit#24: i32): i32 {
      let n#25: i32 = 0
      if (limit#24 < 0) {
        return 0
      } else {
        n#25 += 1
      }
      while (n#25 < 10) {
        n#25 += 2
      }
      do {
        n#25 += 3
      } while (n#25 < 20)
      outer: for (let i#26: i32 = 0; i#26 < limit#24; i#26 += 1) {
        if (i#26 === 1) {
          continue outer
        }
        break
      }
      for (each#27: i32 of [1, 2]) {
        n#25 += each#27
      }
      switch (n#25) {
        case 1: case 2: {
          n#25 += 4
        } fallthrough
        default: {
          break
        }
      }
      {
        const inner#28: i32 = 5
      }
      return n#25
    }
  `);
});

test("the other Solid operations", () => {
  expect(defNamed(solidForms(), "Panel")).toBe(text`
    function Panel@2(props#0: PanelProps): JSX.Element {
      const merged#1: PanelProps = solid.mergeProps({ size: coerce<some>(4) }, props#0)
      const split#2: [{ size?: i32 }, { title: string; children?: JSX.Element }] = solid.splitProps(merged#1, { groups: [["size"]] })
      const rest#3: { title: string; children?: JSX.Element } = split#2.1
      const content#4: () => JSX.Element = solid.children(lambda(resolve@3))
      const color#5: string = solid.useContext(theme@1)
      return solid.fragment [
        solid.element<Text>() [
          solid.insert(rest#3.title)
          solid.insert(color#5)
        ]
        solid.insert(content#4())
      ]
    }
  `);
  expect(defNamed(solidForms(), "App")).toBe(text`
    export function App@4(): JSX.Element {
      const pair#6: [() => i32, Setter<i32>] = solid.createSignal(0)
      const page#7: () => i32 = pair#6.0
      const setPage#8: Setter<i32> = pair#6.1
      const loose#11: [() => i32 | undefined, Setter<i32 | undefined>] = solid.createSignal({ equals: never })
      const exact#12: [() => i32, Setter<i32>] = solid.createSignal(0, { equals: lambda(equals@5) })
      const selected#13: (a: i32) => boolean = solid.createSelector(page#7)
      solid.createEffect<render>(solid.on(page#7, lambda(changed@6), { defer: true }))
      const go#15: () => void = lambda(go@7)
      solid.onMount(lambda(mounted@8))
      solid.onCleanup(lambda(cleanup@9))
      const node#16: NodeRef = view.createNodeRef()
      return solid.provider(theme@1, "dark") {
        children: solid.component(Panel@2, { title: "Pages", get children: solid.switch {
          match(selected#13(0)) {
            children: solid.element<Image>({ ref: node#16, src: view.imageLit("./logo.png") })
          }
          match(selected#13(1)) {
            children: solid.element<Image>({ ref: node#16, src: view.imageLit("./logo.png") })
          }
          fallback: solid.text("none")
        } })
      }
    }
  `);
});

test("the other Vue operations", () => {
  expect(defNamed(vueForms(), "Field")).toBe(text`
    export sfc-setup Field@1(props#0: FieldProps): JSX.Element {
      prop label?: string
      emits submit()
      model modelValue: i32
      slot default(SlotProps)
      slot footer()
      expose version = 2
      const model#1: WritableComputedRef<i32> = vue.model("modelValue")
      const theme#2: string = vue.inject<"theme">("light")
      return vue.fragment [
        vue.slotOutlet("default", { size: vue.refValue(model#1) }) [
          vue.element<Text>() [
            vue.text(\`\${theme#2}\`)
          ]
        ]
        vue.slotOutlet("footer")
      ]
    }
  `);
  expect(defNamed(vueForms(), "App")).toBe(text`
    export sfc-setup App@3(props#3: {}): JSX.Element {
      const size#4: Ref<i32> = vue.ref(1)
      const draft#5: ShallowRef<string | undefined> = vue.ref<shallow>()
      const state#6: State = vue.reactive(State { open: true })
      const open#7: Ref<boolean> = vue.toRef(state#6, { key: "open" })
      const now#8: i32 = vue.unref(size#4, { callGetters: true })
      const clamped#10: WritableComputedRef<i32> = vue.computed(lambda(get@5), { set: lambda(set@4) })
      const stop#13: () => void = vue.watch<pre>(size#4, lambda(changed@6), { immediate: true })
      vue.watch<post>(lambda(either@7), { sources: [size#4, open#7], once: true })
      vue.watchEffect<pre>(lambda(track@8))
      vue.provide<"theme">("dark")
      vue.lifecycle<mounted>(lambda(mounted@9))
      return vue.element<View>({ v-show: vue.refValue(open#7) }) [
        vue.component(Field@1, { label: coerce<some>("Size"), v-model:modelValue: vue.refValue(size#4), @submit: lambda(submit@11), #default: lambda(content@12) })
        vue.for<range>(vue.refValue(size#4)) [
          vue.element<Text>() [
            vue.text(\`.\`)
          ]
        ]
      ]
    }
  `);
});

test("the type of every expression on request", () => {
  expect(defNamed(counter(), "next", { types: "all" })).toBe(text`
    lambda next@5(c#0: i32): i32 in increment@4 {
      return ((c#0 : i32) + (1 : i32) : i32)
    }
  `);
});

test("an extern module", () => {
  const { program, types } = coreForms();
  expect(printModule(program, types, idOf<ModuleId>(0))).toBe(text`
    extern module "host/store" {
      export read = read@0
      export volume = volume@1
      extern function read@0(key: string): i32 | undefined
      extern let volume@1: i32
    }
  `);
});

test("every sample prints the same text again", () => {
  for (const options of [{}, { types: "all" }] as const) {
    const print = () => allSamples().map(({ program, types }) => printProgram(program, types, options));
    expect(print()).toEqual(print());
  }
});

test("operators are parenthesised where their order would be lost", () => {
  const k = new Kit("solid");
  const { t, b } = k;
  const m = k.module("m");
  const g = m.global("g", t.i32, { mutable: true });
  const weird = t.internShape([field("a-b", t.i32)]);
  const x = () => k.global(g);
  const sum = () => k.bin("add", x(), k.i32(1));
  const shape = b.expr("object", { shape: weird, parts: [{ kind: "field", name: "a-b", value: x(), span: SPAN }] }, t.object(weird), SPAN);
  const cases: [HirExpr, string][] = [
    [k.bin("mul", sum(), x()), "(g@1 + 1) * g@1"],
    [k.bin("ushr", x(), k.i32(3)), "g@1 >>> 3"],
    [b.unary("neg", k.i32(5), SPAN), "-(5)"],
    [k.i32(-5), "-5"],
    [b.unary("neg", b.unary("neg", x(), SPAN), SPAN), "-(-g@1)"],
    [b.unary("bitNot", sum(), SPAN), "~(g@1 + 1)"],
    [b.assign(x(), "coalesce", x(), SPAN), "g@1 ??= g@1"],
    [b.expr("field", { object: shape, name: "a-b" }, t.i32, SPAN), '{ "a-b": g@1 }["a-b"]'],
    [k.f32(2), "2.0"],
    [k.f32(-0), "-0.0"],
    [k.f32(1e30), "1e+30"],
    [k.str('a"\n'), '"a\\"\\n"'],
    [k.text("`", x(), "${\n"), "`\\`${g@1}\\${\\n`"],
    [b.expr("array", { parts: [] }, t.array(t.i32), SPAN), "[]"],
  ];
  const init = b.globalInit(g, k.i32(0), SPAN);
  m.finish();
  const program = b.finish({ kind: "headless", module: m.id });
  for (const [expr, text] of cases) expect(printExpr(program, t, expr)).toBe(text);
  expect(printStmt(program, t, init)).toBe("init g@1 = 0");
});

test("an id outside its table is printed, not thrown on", () => {
  const { program, types } = counter();
  const base = { id: idOf<HirExpr["id"]>(0), ty: types.i32, span: SPAN };
  expect(printExpr(program, types, { ...base, kind: "local", local: idOf<LocalId>(99) })).toBe("?#99");
  expect(printExpr(program, types, { ...base, kind: "global", def: idOf<DefId>(99) })).toBe("?@99");
});
