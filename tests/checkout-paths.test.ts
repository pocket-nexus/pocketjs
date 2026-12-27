// A checkout may lie in a folder whose name has a space ("Application Support"
// on macOS) or a character outside ASCII. A URL's pathname holds those percent-
// encoded, so it is not a file path; `fileURLToPath` gives the path.
import { expect, test } from "bun:test";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));

test("the compiler and the tools take no file path from a URL's pathname", async () => {
  const found: string[] = [];
  for (const folder of ["tools", "framework", "contracts"]) {
    for await (const file of new Bun.Glob("**/*.{ts,tsx,mjs,js}").scan({ cwd: join(root, folder) })) {
      if (file.includes("node_modules/")) continue;
      const lines = (await Bun.file(join(root, folder, file)).text()).split("\n");
      lines.forEach((line, index) => {
        if (/import\.meta\.url\s*\)\s*\.pathname/.test(line)) found.push(`${folder}/${file}:${index + 1}`);
      });
    }
  }
  expect(found).toEqual([]);
});
