import { expect, test } from "bun:test";
import { printModule, printProgram } from "../../../microts/compiler/hir/print.ts";
import { idOf, type ModuleId } from "../../../microts/compiler/support/ids.ts";
import { defNamed, text } from "./golden.ts";
import { allSamples, asyncTasks, coreForms, counter, solidList, vueCounter } from "./samples.ts";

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
      lambda compute@6(previous#2: i32 | undefined): i32 in init@0 {
        return count@1() * 2
      }
      lambda report@7(previous#3: undefined): void in init@0 {
        host.log(\`doubled \${doubled@3()}\`)
      }
    }
  `);
});

test("a component with elements, Show, For and a child component", () => {
  const { program, types } = solidList();
  expect(printProgram(program, types).trimEnd()).toBe(text`
    solid program, app App@3 in "app"

    source module "app" {
      export App = App@3
      init init@0
      module-init init@0(): void {}
      function Row@1(props#0: RowProps): JSX.Element {
        return solid.element<Text>() [
          solid.insert<bound>(lambda(insert@2))
        ]
      }
      thunk insert@2(): JSX.Element in Row@1 {
        return coerce<to-view>(props#0.label)
      }
      export function App@3(): JSX.Element {
        const pair#1: [() => Item[], Setter<Item[]>] = solid.createSignal([Item { id: 1, label: "one" }])
        const items#2: () => Item[] = pair#1.0
        const setItems#3: Setter<Item[]> = pair#1.1
        return solid.element<View>({ class: view.classLit("flex-col p-2"), style: { opacity: 1.0 }, focusable: true, @press: lambda(clear@4) }) [
          solid.show(lambda(when@5)) {
            children: lambda(children@6)
            fallback: lambda(fallback@11)
          }
        ]
      }
      lambda clear@4(): void in App@3 {
        solid.setSignal(setItems#3, [])
      }
      thunk when@5(): boolean in App@3 {
        return arr.length(items#2()) > 0
      }
      thunk children@6(): JSX.Element in App@3 {
        return solid.for<keyed>(lambda(each@7), { by: lambda(by@8) }) {
          children: lambda(row@9)
        }
      }
      thunk each@7(): Item[] in children@6 {
        return items#2()
      }
      lambda by@8(item#4: Item): i32 in children@6 {
        return item#4.id
      }
      lambda row@9(item#5: () => Item, index#6: () => i32): JSX.Element in children@6 {
        return solid.component(Row@1, { get label: lambda(label@10) })
      }
      thunk label@10(): string in row@9 {
        return item#5().label
      }
      thunk fallback@11(): JSX.Element in App@3 {
        return solid.element<Text>() [
          solid.text("Empty")
        ]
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
        prop start?: i32 absent default = lambda(start@2)
        prop items: Item[]
        emits change(i32)
        const count#1: Ref<i32> = vue.ref(props#0.start)
        const doubled#2: ComputedRef<i32> = vue.computed(lambda(get@3))
        return vue.element<View>({ class: view.classLit("p-2"), @press: lambda(press@4) }) [
          vue.element<Text>() [
            vue.text(\`\${lambda(text@13)}: \${lambda(text@14)}\`)
          ]
          vue.if {
            branch(lambda(cond@5)): lambda(body@6)
            else: lambda(body@12)
          }
        ]
      }
      thunk start@2(): i32 in Counter@1 {
        return 0
      }
      lambda get@3(): i32 in Counter@1 {
        return vue.refValue(count#1) * 2
      }
      lambda press@4(): void in Counter@1 {
        vue.refValue(count#1) += 1
        vue.emit<"change">(vue.refValue(count#1))
      }
      thunk cond@5(): boolean in Counter@1 {
        return vue.refValue(count#1) > 0
      }
      thunk body@6(): JSX.Element in Counter@1 {
        return vue.for<array>(lambda(source@11), lambda(row@7), { key: lambda(key@10) })
      }
      lambda row@7(item#3: Item, index#4: i32): JSX.Element in body@6 {
        return vue.element<Text>() [
          vue.text(\`\${lambda(text@8)}. \${lambda(text@9)}\`)
        ]
      }
      thunk text@8(): i32 in row@7 {
        return index#4
      }
      thunk text@9(): string in row@7 {
        return item#3.label
      }
      lambda key@10(item#5: Item, index#6: i32): i32 in body@6 {
        return item#5.id
      }
      thunk source@11(): Item[] in body@6 {
        return props#0.items
      }
      thunk body@12(): JSX.Element in Counter@1 {
        return vue.element<Text>() [
          vue.text(\`Nothing yet\`)
        ]
      }
      thunk text@13(): string in Counter@1 {
        return props#0.title
      }
      thunk text@14(): i32 in Counter@1 {
        return vue.refValue(doubled#2)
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
      return narrow<some,assert>(items#0[arr.length(items#0) - 1])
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
      return \`r=\\\`\${narrow<variant,assert>(figure#4).radius}\\\`\`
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
