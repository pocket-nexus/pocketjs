// The text of every construct beyond the programs of print.test.ts.

import { expect, test } from "bun:test";
import { defNamed, text } from "./golden.ts";
import { languageForms, solidForms, solidRegions, vueForms, vueTasks } from "./samples.ts";

test("unreachable code, aliases and nested functions", () => {
  expect(defNamed(languageForms(), "tally")).toBe(text`
    export function tally@6(phase#2: Phase): i32 {
      totals@5.[phase#2] += 1
      return totals@5.[phase#2]
    }
  `);
  expect(defNamed(languageForms(), "glyph")).toBe(text`
    export function glyph@7(phase#3: Phase): string {
      switch<exhaustive> (phase#3) {
        case enum("idle"): {
          return "-"
        }
        case enum("busy"): case enum("done"): {
          return "+"
        }
      }
    }
  `);
  expect(defNamed(languageForms(), "area")).toBe(text`
    function area@9(figure#5: Figure): i32 {
      switch<exhaustive> (figure#5.kind) {
        case enum("circle"): {
          return narrow<variant,flow>(figure#5).radius
        }
        case enum("square"): {
          return narrow<variant,flow>(figure#5).side
        }
        default: {
          return coerce<from-never>(unexpected@8(narrow<never,flow>(figure#5)))
        }
      }
    }
  `);
  expect(defNamed(languageForms(), "aliases")).toBe(text`
    export function aliases@11(points#6: Position[]): i32 {
      const cursor#7: Position = Position { x: 0, y: 0 }
      cursor#7.x = 2
      points#6[1] = Position { x: cursor#7.x, y: 1 }
      const first#8: Position | undefined = points#6[0]
      if (isSome first#8) {
        narrow<some,flow>(first#8).x = 9
      }
      for (each#9: Position of points#6) {
        each#9.y += 1
      }
      const pair#10: [i32, i32] = [4, 5]
      return (optChain(points#6[0], value#11: Position => value#11.x) ?? 0) + pair#10[1]
    }
  `);
  expect(defNamed(languageForms(), "nestedFunctions")).toBe(text`
    export function nestedFunctions@12(scores#12: i32[], labels#13: string[]): string {
      let text#17: string = ""
      lambda(count@15)(3)
      lambda(count@15)(lambda(nth@13<i32>)(scores#12, 4, 0))
      return \`\${text#17} \${lambda(nth@13<string>)(labels#13, 2, "none")}\`
    }
  `);
  expect(defNamed(languageForms(), "nth")).toBe(text`
    lambda nth@13<T@14>(items#14: T@14[], at#15: i32, fallback#16: T@14): T@14 in nestedFunctions@12 {
      return (at#15 < 0) ? fallback#16 : (items#14[at#15] ?? lambda(nth@13<T@14>)(items#14, at#15 - 1, fallback#16))
    }
  `);
  expect(defNamed(languageForms(), "narrowings")).toBe(text`
    export function narrowings@16(text#19: string, step#20: i32, names#21: (string | undefined)[]): string {
      const named#22: Phase = narrow<str-to-enum,assert>(text#19)
      const quarter#23: 0 | 1 | 2 = narrow<int-to-enum,assert>(num.imod(step#20, 3))
      const known#25: string[] = narrow<map-array,flow>(arr.filter<string | undefined>(names#21, lambda(isKnown@17)))
      return \`\${named#22}\${quarter#23}\${arr.length(known#25)}\`
    }
  `);
  expect(defNamed(languageForms(), "notify")).toBe(text`
    function notify@18(listener#26: Listener, total#27: i32): void {
      optChain(listener#26.done, done#28: (a: i32) => void => done#28(total#27))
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
          solid.insert<bound>(lambda(insert@4))
          solid.insert(coerce<to-view>(color#5))
        ]
        solid.insert<bound>(lambda(insert@5))
      ]
    }
  `);
  expect(defNamed(solidForms(), "App")).toBe(text`
    export function App@6(): JSX.Element {
      const pair#6: [() => i32, Setter<i32>] = solid.createSignal(0)
      const page#7: () => i32 = pair#6.0
      const setPage#8: Setter<i32> = pair#6.1
      const loose#11: [() => i32 | undefined, Setter<i32 | undefined>] = solid.createSignal({ equals: never })
      const exact#12: [() => i32, Setter<i32>] = solid.createSignal(0, { equals: lambda(equals@7) })
      const selected#13: (a: i32) => boolean = solid.createSelector(page#7)
      solid.createEffect<render>(solid.on(page#7, lambda(changed@8), { defer: true }))
      solid.createEffect<computed>(lambda(sum@9), { init: 0 })
      solid.onMount(lambda(mounted@11))
      solid.onCleanup(lambda(cleanup@12))
      const node#18: NodeRef = view.createNodeRef()
      return solid.provider(theme@1, "dark") {
        children: lambda(children@13)
      }
    }
  `);
  expect(defNamed(solidRegions(), "Card")).toBe(text`
    function Card@1(props#0: CardProps): JSX.Element {
      let box#1: NodeRef | undefined
      solid.onMount(lambda(mounted@2))
      return solid.element<View>({ ref: box#1, style: { bind ...lambda(style@6), zIndex: 1 }, bind @press: lambda(press@7) }) [
        solid.element<Text>() [
          solid.insert<bound>(lambda(insert@8))
        ]
        solid.cond(lambda(test@3)) {
          then: lambda(then@4)
        }
        solid.insert<bound>(lambda(insert@9))
      ]
    }
  `);
  expect(defNamed(solidRegions(), "App")).toBe(text`
    export function App@10(): JSX.Element {
      const pair#2: [() => Item[] | undefined, Setter<Item[] | undefined>] = solid.createSignal()
      const list#3: () => Item[] | undefined = pair#2.0
      const setList#4: Setter<Item[] | undefined> = pair#2.1
      const pair#5: [() => Item | undefined, Setter<Item | undefined>] = solid.createSignal()
      const current#6: () => Item | undefined = pair#5.0
      const setCurrent#7: Setter<Item | undefined> = pair#5.1
      const pair#8: [() => boolean, Setter<boolean>] = solid.createSignal(false)
      const on#9: () => boolean = pair#8.0
      const setOn#10: Setter<boolean> = pair#8.1
      const heading#11: string = "Cards"
      const base#12: Look = Look { gap: coerce<some>(4.0) }
      const extra#13: { note: string } = { note: "new" }
      return solid.element<View>({ bind class: lambda(class@35), style: { ...base#12, bind opacity: lambda(opacity@36) }, debugName: heading#11, @press: lambda(toggle@11) }) [
        solid.element<Text>() [
          solid.insert(coerce<to-view>(heading#11))
        ]
        solid.element<ActionHandler>({ button: 8192, bind active: lambda(active@34), @press: lambda(pressed@33) })
        solid.for<for>(lambda(each@15)) {
          children: lambda(row@12)
          fallback: lambda(fallback@16)
        }
        solid.for<index>(lambda(each@19)) {
          children: lambda(row@17)
        }
        solid.show<keyed>(lambda(when@22)) {
          children: lambda(children@20)
        }
        solid.switch {
          match(lambda(when@25)) {
            children: lambda(children@23)
          }
        }
        solid.cond(lambda(test@26)) {
          then: lambda(then@27)
          else: lambda(else@28)
        }
        solid.component(Card@1, { get title: lambda(title@29), look: base#12, onSelect: coerce<some>(lambda(toggle@11)), ...extra#13, get children: lambda(children@30) })
      ]
    }
  `);
  expect(defNamed(solidRegions(), "class")).toBe(text`
    thunk class@35(): StyleClass in App@10 {
      return view.classList(view.classLit("p-2"), view.classLit("bg-active") when on#9())
    }
  `);
});

test("the other Vue operations", () => {
  expect(defNamed(vueForms(), "Field")).toBe(text`
    export sfc-setup Field@1(props#0: FieldProps): JSX.Element {
      prop label?: string
      prop disabled?: boolean absent false
      prop size?: i32 absent default = lambda(size@2)
      emits submit()
      model modelValue?: string = lambda(modelValue@3)
      slot default(SlotProps)
      slot footer()
      expose version = 2
      const model#1: WritableComputedRef<string> = vue.model("modelValue")
      const theme#2: string = vue.inject<"theme">("light")
      return vue.fragment [
        vue.slotOutlet("default", { bind size: lambda(size@4), kind: "field" }) {
          fallback: lambda(fallback@5)
        }
        vue.if {
          branch(lambda(cond@10)): lambda(body@8)
        }
      ]
    }
  `);
  expect(defNamed(vueForms(), "App")).toBe(text`
    export sfc-setup App@12(props#3: {}): JSX.Element {
      const size#4: Ref<i32> = vue.ref(1)
      const name#5: Ref<string> = vue.ref("")
      const draft#6: ShallowRef<string | undefined> = vue.ref<shallow>()
      const box#7: Ref<NodeRef | undefined> = vue.ref()
      const control#8: Ref<{ version: i32 } | undefined> = vue.ref()
      const state#9: Reactive<State> = vue.reactive(State { open: true })
      const open#10: Ref<boolean> = vue.toRef(vue.reactiveValue(state#9), { key: "open" })
      const clamped#12: WritableComputedRef<i32> = vue.computed(lambda(get@13), { set: lambda(set@14) })
      const stop#15: () => void = vue.watch<pre>(size#4, lambda(changed@15), { immediate: true })
      vue.watch<post>(lambda(either@16), { sources: [size#4, open#10], once: true })
      vue.watch<pre>(state#9, lambda(stateChanged@17), { deep: true })
      vue.watchEffect<pre>(lambda(track@18))
      vue.provide<"theme">("dark")
      vue.lifecycle<mounted>(lambda(mounted@20))
      const shared#20: { disabled: boolean } = { disabled: true }
      return vue.element<View>({ v-key: lambda(key@35), ref: vue.refValue(box#7), v-show: lambda(show@34) }) [
        vue.component(Field@1, { v-key: lambda(key@28), ...lambda(bind@29), label: coerce<some>("Size"), bind size: lambda(size@30), bind modelValue: lambda(modelValue@31), v-attrs: { class: view.classLit("m-2"), @press: lambda(refresh@23) }, @submit: lambda(submit@22), @"update:modelValue": lambda(update@27), v-ref: vue.refValue(control#8), #default: lambda(default@24), #footer: lambda(footer@26) when lambda(when@32), v-show: lambda(show@33) })
      ]
    }
  `);
  expect(defNamed(vueForms(), "track")).toBe(text`
    lambda track@18(): void in App@12 {
      host.log(\`size \${vue.refValue(size#4)}\`)
      vue.onWatcherCleanup(lambda(cleanup@19))
    }
  `);
  expect(defNamed(vueTasks(), "Tasks")).toBe(text`
    export sfc-setup Tasks@1(props#0: {}): JSX.Element {
      const list#1: Ref<Task[]> = vue.ref([Task { id: 1, text: "one", done: false }])
      const pages#2: Ref<i32> = vue.ref(3)
      const base#3: { gap: f32 } = { gap: 4.0 }
      return vue.element<View>({ style: { bind ...lambda(style@18), bind opacity: lambda(opacity@17) } }) [
        vue.if {
          branch(lambda(cond@2)): lambda(body@3)
          branch(lambda(cond@4)): lambda(body@5)
          else: lambda(body@7)
        }
        vue.for<range>(lambda(source@16), lambda(row@14))
      ]
    }
  `);
  expect(defNamed(vueTasks(), "class")).toBe(text`
    thunk class@10(): StyleClass in row@8 {
      return view.classList(view.classLit("row"), view.classLit("done") when task#4.done)
    }
  `);
});
