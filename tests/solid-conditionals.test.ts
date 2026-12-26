import { describe, expect, test } from "bun:test";
import { transformFile } from "../framework/compiler/jsx-plugin.ts";

describe("Solid pure-literal conditional memo elision", () => {
  test("elides memo wrappers on nested literal class and text ternaries", async () => {
    const componentSource = `
      import { Text, View } from "@pocketjs/framework/components";
      export function Card(props: { compact: boolean; large: boolean; mode: () => number; diag: () => boolean }) {
        return (
          <View class={props.compact ? "p-2" : props.large ? "p-6" : "p-4"}>
            <Text>{props.diag() ? "Diag" : props.mode() === 0 ? "Music" : "Reader"}</Text>
          </View>
        );
      }
    `;
    const compiledComponent = await transformFile("/virtual/nested-literal-component.tsx", componentSource, "solid");
    expect(compiledComponent.code).not.toMatch(/\b_?\$?memo\s*\(/);
    expect(compiledComponent.code).not.toContain("memo as");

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

  test("preserves @once static markers and memo gating on dynamic branches", async () => {
    const onceSource = `
      import { Text } from "@pocketjs/framework/components";
      export function Static(a: () => boolean, b: () => boolean) {
        return <Text>{/* @once */ a() ? "x" : b() ? "y" : "z"}</Text>;
      }
    `;
    const compiledOnce = await transformFile("/virtual/once-literal.tsx", onceSource, "solid");
    expect(compiledOnce.code).not.toContain("get children()");
    expect(compiledOnce.code).not.toMatch(/\b_?\$?memo\s*\(/);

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
