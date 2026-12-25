import { describe, expect, test } from "bun:test";
if (Bun.resolveSync("solid-js", import.meta.dir).endsWith("server.js")) {
  throw new Error("solid-js resolved to its SSR build — run: bun test --conditions=browser");
}
import { createEffect, createRoot, createSignal } from "solid-js";
import { createComponent, memo } from "../framework/src/renderer-solid.ts";
import { transformFile } from "../framework/compiler/jsx-plugin.ts";

describe("Solid pure-literal conditional memo elision", () => {
  test("elides memo wrappers on verified host primitive and intrinsic literal ternaries", async () => {
    const componentSource = `
      import { Text, View, Image } from "@pocketjs/framework/components";
      export function Card(props: { compact: boolean; large: boolean; mode: () => number; diag: () => boolean }) {
        return (
          <View class={props.compact ? "p-2" : props.large ? "p-6" : "p-4"}>
            <Image class={props.compact ? "w-4" : props.large ? "w-8" : "w-6"} src="icon.png" />
            <Text>{props.diag() ? "Diag" : props.mode() === 0 ? "Music" : "Reader"}</Text>
          </View>
        );
      }
    `;
    const compiledComponent = await transformFile("/virtual/nested-literal-component.tsx", componentSource, "solid");
    expect(compiledComponent.code).not.toMatch(/\b_?\$?memo\s*\(/);
    expect(compiledComponent.code).not.toContain("memo as");

    const aliasedSource = `
      import { Text as HostText } from "@pocketjs/framework/solid/components";
      export function Aliased(a: () => boolean, b: () => boolean, c: () => boolean) {
        return <HostText>{a() ? "one" : b() ? "two" : c() ? "three" : "four"}</HostText>;
      }
    `;
    const compiledAliased = await transformFile("/virtual/aliased-host-text.tsx", aliasedSource, "solid");
    expect(compiledAliased.code).not.toMatch(/\b_?\$?memo\s*\(/);
    expect(compiledAliased.code).not.toContain("memo as");

    const intrinsicSource = `
      export function Intrinsic(a: () => boolean, b: () => boolean, c: () => boolean) {
        return <text>{a() ? "one" : b() ? "two" : c() ? "three" : "four"}</text>;
      }
    `;
    const compiledIntrinsic = await transformFile("/virtual/nested-literal-intrinsic.tsx", intrinsicSource, "solid");
    expect(compiledIntrinsic.code).not.toMatch(/\b_?\$?memo\s*\(/);
    expect(compiledIntrinsic.code).not.toContain("memo as");
    expect(compiledIntrinsic.code).toContain('() => a() ? "one" : b() ? "two" : c() ? "three" : "four"');
  });

  test("preserves memo gating on custom components, shadowed primitives, and sibling dynamic style props", async () => {
    const customPanel = `
      function MyPanel(props: { children?: unknown; label?: string }) { return props.children; }
      export function Panel(scrollY: () => number, count: () => number, b: () => boolean) {
        return (
          <MyPanel label={count() ? "Yes" : b() ? "Maybe" : "No"}>
            {scrollY() > 100 ? "Scrolled" : b() ? "Mid" : "Top"}
          </MyPanel>
        );
      }
    `;
    const compiledCustom = await transformFile("/virtual/custom-panel.tsx", customPanel, "solid");
    expect(compiledCustom.code).toMatch(/\b_?\$?memo\s*\(/);

    // Verify at runtime that Solid's boolean equality gate stays intact on custom components:
    // stepping scrollY 101 -> 102 -> 103 or count 1 -> 2 -> 3 must not re-run the effect.
    const runs: Array<{ child: unknown; label: unknown }> = [];
    const customBody = compiledCustom.code
      .replace(/^import .*$/gm, "")
      .replace("export function Panel", "function Panel") + "\nreturn Panel;";
    const makePanel = new Function(
      "_$createComponent",
      "_$memo",
      "MyPanelCapture",
      customBody.replace("function MyPanel(props) {\n  return props.children;\n}", "const MyPanel = MyPanelCapture;"),
    );
    let setScrollY!: (v: number) => void;
    let setCount!: (v: number) => void;
    let dispose!: () => void;
    createRoot(d => {
      dispose = d;
      const [scrollY, _setScrollY] = createSignal(101);
      const [count, _setCount] = createSignal(1);
      const [b] = createSignal(false);
      setScrollY = _setScrollY;
      setCount = _setCount;
      const Panel = makePanel(createComponent, memo, (props: { children?: unknown; label?: string }) => {
        createEffect(() => {
          runs.push({ child: props.children, label: props.label });
        });
        return null;
      });
      Panel(scrollY, count, b);
    });
    expect(runs).toEqual([{ child: "Scrolled", label: "Yes" }]);
    setScrollY(102);
    setScrollY(103);
    setCount(2);
    setCount(3);
    expect(runs.length).toBe(1);
    setScrollY(50);
    expect(runs).toEqual([
      { child: "Scrolled", label: "Yes" },
      { child: "Top", label: "Yes" },
    ]);
    setCount(0);
    expect(runs.length).toBe(3);
    expect(runs[2]).toEqual({ child: "Top", label: "No" });
    dispose();

    const shadowedPrimitive = `
      function Text(props: { children?: unknown }) { return props.children; }
      export function Shadowed(a: () => boolean, b: () => boolean) {
        return <Text>{a() ? "one" : b() ? "two" : "three"}</Text>;
      }
    `;
    const compiledShadowed = await transformFile("/virtual/shadowed-text.tsx", shadowedPrimitive, "solid");
    expect(compiledShadowed.code).toMatch(/\b_?\$?memo\s*\(/);

    const siblingStyle = `
      import { View } from "@pocketjs/framework/components";
      export function Animated(scrollY: () => number, b: () => boolean, x: () => number) {
        return <View class={scrollY() > 100 ? "p-2" : b() ? "p-4" : "p-6"} style={{ translateX: x() }} />;
      }
    `;
    const compiledSibling = await transformFile("/virtual/sibling-style.tsx", siblingStyle, "solid");
    expect(compiledSibling.code).toMatch(/\b_?\$?memo\s*\(/);
  });

  test("preserves memo gating on expensive outer or nested condition tests", async () => {
    const expensiveOuter = `
      import { Text } from "@pocketjs/framework/components";
      export function Outer(heavy: (xs: number[]) => number[], items: () => number[], b: () => boolean) {
        return <Text>{heavy(items()).length > 0 ? "some" : b() ? "mid" : "none"}</Text>;
      }
    `;
    const compiledOuter = await transformFile("/virtual/expensive-outer.tsx", expensiveOuter, "solid");
    expect(compiledOuter.code).toMatch(/\b_?\$?memo\s*\(/);

    const expensiveInner = `
      import { Text } from "@pocketjs/framework/components";
      export function Inner(a: () => boolean, heavy: (xs: number[]) => number[], items: () => number[]) {
        return <Text>{a() ? "a" : heavy(items()).length > 0 ? "some" : "none"}</Text>;
      }
    `;
    const compiledInner = await transformFile("/virtual/expensive-inner.tsx", expensiveInner, "solid");
    expect(compiledInner.code).toMatch(/\b_?\$?memo\s*\(/);
  });

  test("preserves @once static markers, Text resource form, and memo gating on dynamic branches", async () => {
    const onceSource = `
      import { Text } from "@pocketjs/framework/components";
      export function Static(a: () => boolean, b: () => boolean) {
        return <Text>{/* @once */ a() ? "x" : b() ? "y" : "z"}</Text>;
      }
    `;
    const compiledOnce = await transformFile("/virtual/once-literal.tsx", onceSource, "solid");
    expect(compiledOnce.code).not.toContain("get children()");
    expect(compiledOnce.code).not.toMatch(/\b_?\$?memo\s*\(/);

    const resourceText = `
      import { Text } from "@pocketjs/framework/components";
      export function Resource(res: any, a: () => boolean, b: () => boolean) {
        return <Text resource={res} class={a() ? "p-2" : b() ? "p-4" : "p-6"} />;
      }
    `;
    const compiledResource = await transformFile("/virtual/resource-text.tsx", resourceText, "solid");
    expect(compiledResource.code).toMatch(/\b_?\$?memo\s*\(/);

    const dynamicBranch = `
      import { Text } from "@pocketjs/framework/components";
      export function List(scrollY: () => number, items: () => number[], format: (xs: number[]) => string) {
        return <Text>{scrollY() > 0 ? \`\${format(items())}\` : "Top"}</Text>;
      }
    `;
    const compiledDynamic = await transformFile("/virtual/dynamic-branch.tsx", dynamicBranch, "solid");
    expect(compiledDynamic.code).toMatch(/\b_?\$?memo\s*\(/);

    const jsxBranch = `
      import { Text, View } from "@pocketjs/framework/components";
      function Child() { return <Text>child</Text>; }
      export function Toggle(show: () => boolean) {
        return <View>{show() ? <Child /> : <Text>off</Text>}</View>;
      }
    `;
    const compiledJsx = await transformFile("/virtual/jsx-branch.tsx", jsxBranch, "solid");
    expect(compiledJsx.code).toMatch(/\b_?\$?memo\s*\(/);
  });
});
