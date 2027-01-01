// The entry of an application, which the kit does not cover: it lowers headless modules.
import { expect, test } from "bun:test";
import { Session } from "../../../../microts/compiler/driver/session.ts";
import { memorySourceHost } from "../../../../microts/compiler/driver/source-host.ts";
import { nodeSourceHost } from "../../../../microts/compiler/driver/source-host-node.ts";
import { lowerProgram } from "../../../../microts/compiler/frontend/ts/program.ts";
import { createProgram } from "../../../../microts/compiler/syntax/program.ts";
import { ROOT } from "../../syntax/fixtures.ts";

const ROOT_DIR = `${ROOT}/tests/microts/frontend/lower/virtual`;
const FILE = `${ROOT_DIR}/App.tsx`;

function lowerApp(text: string, component: string) {
  const session = new Session({
    app: { rootDir: ROOT_DIR, entry: FILE, framework: "solid" },
    host: memorySourceHost({ [FILE]: text }, { base: nodeSourceHost() }),
  });
  const program = lowerProgram(session, createProgram(session, [FILE]), { kind: "app", file: FILE, component });
  const entry = program?.entry;
  return {
    component: entry?.kind === "app" ? program?.defs.get(entry.component).name : undefined,
    codes: session.diagnostics.all().map(({ code }) => code),
  };
}

test("the root component is the export with the name", () => {
  const text = `export default function App(): void {} export const Other = (): void => {};`;
  expect(lowerApp(text, "default")).toEqual({ component: "App", codes: [] });
  expect(lowerApp(text, "Other")).toEqual({ component: "Other", codes: [] });
});

test("an entry without the component is MT0002", () => {
  expect(lowerApp(`export function App(): void {}`, "default")).toEqual({ component: undefined, codes: ["MT0002"] });
});
