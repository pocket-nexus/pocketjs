// `pocket dev` (tools/dev/preview.ts, tools/dev/watch.ts): the watch set,
// the build events a page receives, and the files the server answers.
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { connect, createServer } from "node:net";
import { join } from "node:path";
import { create } from "../tools/cli/create.mjs";
import { startPreview, type Preview, type PreviewState } from "../tools/dev/preview.ts";
import { changedInputs, ignoredName, inputDirectories, projectDirectories, stamps } from "../tools/dev/watch.ts";

const root = new URL("..", import.meta.url).pathname;
const temporary: string[] = [];
const previews: Preview[] = [];

afterEach(() => {
  for (const preview of previews.splice(0)) preview.stop();
  for (const path of temporary.splice(0)) rmSync(path, { recursive: true, force: true });
});

function scratch(): string {
  const path = `/tmp/pocketjs-dev-${process.pid}-${Math.random().toString(16).slice(2)}`;
  mkdirSync(path, { recursive: true });
  temporary.push(path);
  return path;
}

describe("watch set", () => {
  test("editor scratch and dotfiles are not inputs", () => {
    for (const name of [".app.tsx.swp", "#app.tsx#", "app.tsx~", "app.tsx___jb_tmp___", ".pocketjs-app-check-1"]) expect(ignoredName(name), name).toBe(true);
    for (const name of ["app.tsx", "fonts.json", "4913"]) expect(ignoredName(name), name).toBe(false);
  });

  test("stamps change with a file's content and a directory's entries", () => {
    const directory = scratch();
    const file = join(directory, "app.tsx");
    writeFileSync(file, "a");
    const baseline = stamps([file, directory]);
    expect(changedInputs([file, directory], baseline)).toEqual([]);
    writeFileSync(join(directory, ".app.tsx.swp"), "");
    // Entries no compile reads: notes, logs, build output.
    writeFileSync(join(directory, "notes.md"), "");
    writeFileSync(join(directory, "server.log"), "");
    mkdirSync(join(directory, "dist"));
    expect(changedInputs([file, directory], baseline)).toEqual([]);
    writeFileSync(file, "ab");
    expect(changedInputs([file, directory], baseline)).toEqual([file]);
    writeFileSync(join(directory, "fonts.json"), "{}");
    expect(changedInputs([directory], baseline)).toEqual([directory]);
    expect(changedInputs([join(directory, "absent.ts")], baseline)).toEqual([join(directory, "absent.ts")]);
  });

  test("a file's directory and a listed directory are watched; a project walk skips output", () => {
    const project = scratch();
    for (const directory of ["src/ui", "node_modules/pkg", ".git", "dist", ".pocket-build/dev"]) mkdirSync(join(project, directory), { recursive: true });
    writeFileSync(join(project, "src/ui/button.tsx"), "");
    expect(inputDirectories([join(project, "src/ui/button.tsx"), join(project, "src")])).toEqual([join(project, "src"), join(project, "src/ui")]);
    expect(projectDirectories(project, [join(project, "src/ui")])).toEqual([project, join(project, "src")]);
  });
});

describe("pocket dev", () => {
  /** A standalone project from `pocket create` against this checkout. */
  function project(target: string): { directory: string; config: string } {
    const cwd = scratch();
    mkdirSync(join(cwd, "node_modules/@pocketjs"), { recursive: true });
    symlinkSync(root, join(cwd, "node_modules/@pocketjs/framework"), "dir");
    symlinkSync(join(root, "node_modules/solid-js"), join(cwd, "node_modules/solid-js"), "dir");
    const created = create(["counter", "--target", target], { checkoutRoot: null, cliVersion: "0.0.0", cwd });
    return { directory: created.directory, config: join(created.directory, created.hostConfigPath) };
  }

  /** The status of a GET with a chosen Host header (fetch sets its own). */
  function statusWithHost(port: number, host: string, path: string): Promise<number> {
    return new Promise((resolveStatus, reject) => {
      const socket = connect({ host: "127.0.0.1", port }, () => socket.write(`GET ${path} HTTP/1.1\r\nHost: ${host}\r\nConnection: close\r\n\r\n`));
      let response = "";
      socket.on("data", chunk => { response += chunk; });
      socket.on("end", () => resolveStatus(Number(/^HTTP\/1\.1 (\d+)/.exec(response)?.[1])));
      socket.on("error", reject);
    });
  }

  /** The states /__pocket/events sends, in order. */
  async function subscribe(url: string) {
    const response = await fetch(`${url}__pocket/events`);
    expect(response.headers.get("content-type")).toBe("text/event-stream");
    const reader = response.body!.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    return {
      async next(accept: (state: PreviewState) => boolean, timeoutMs = 30_000): Promise<PreviewState> {
        const deadline = Date.now() + timeoutMs;
        for (;;) {
          let end: number;
          while ((end = buffer.indexOf("\n\n")) >= 0) {
            const message = buffer.slice(0, end);
            buffer = buffer.slice(end + 2);
            const data = message.split("\n").filter(line => line.startsWith("data: ")).map(line => line.slice(6)).join("\n");
            if (!data) continue;
            const state = JSON.parse(data) as PreviewState;
            if (accept(state)) return state;
          }
          const remaining = deadline - Date.now();
          if (remaining <= 0) throw new Error("no matching build event");
          const chunk = await Promise.race([reader.read(), Bun.sleep(remaining).then(() => null)]);
          if (!chunk || chunk.done) throw new Error("the event stream ended");
          buffer += decoder.decode(chunk.value, { stream: true });
        }
      },
      close: () => reader.cancel(),
    };
  }

  test("compiles, serves the build and rebuilds on an input change only", async () => {
    const { directory, config } = project("psp");
    const lines: string[] = [];
    const preview = await startPreview({ configPath: config, port: 0, print: line => lines.push(line), skipEngineBuild: true, debounceMs: 30 });
    previews.push(preview);
    const first = preview.state();
    expect(first.phase, lines.join("\n")).toBe("ready");
    expect(first.build!.program).toMatchObject({ host: "psp", viewport: [480, 272], simHz: 60, tickHz: 60, packageId: "dev.example.counter" });

    const page = await fetch(preview.url);
    expect(page.status).toBe(200);
    expect(await page.text()).toContain("/programs/web/preview/preview.js");
    expect((await fetch(`${preview.url}programs/web/preview/preview.js`)).status).toBe(200);
    expect((await fetch(`${preview.url}programs/web/app-instance.html`)).status).toBe(200);
    expect((await fetch(`${preview.url}programs/web/..%2f..%2fpackage.json`)).status).toBe(404);
    expect((await fetch(`${preview.url}tools/dev/preview.ts`)).status).toBe(404);
    const devtools = await fetch(`${preview.url}devtools`, { redirect: "manual" });
    expect([devtools.status, devtools.headers.get("location")]).toEqual([302, "/devtools?page="]);
    const panel = await fetch(`${preview.url}devtools?page=`);
    expect(panel.status).toBe(200);
    expect(await panel.text()).toContain("./devtools.js");
    expect((await fetch(`${preview.url}programs/web/dev/devtools.js`)).status).toBe(200);
    const bundle = await fetch(`${preview.url}__pocket/build/${first.build!.id}/app.js`);
    expect(bundle.status).toBe(200);
    expect(await bundle.text()).toContain("Press CROSS to count");

    const events = await subscribe(preview.url);
    try {
      expect((await events.next(() => true)).build?.id).toBe(first.build!.id);

      // A file the compile read: a new build with the new text.
      const app = join(directory, "app.tsx");
      const source = readFileSync(app, "utf8");
      writeFileSync(app, source.replace("Press CROSS to count", "Press CROSS in the preview"));
      const second = await events.next(state => state.phase === "ready" && state.build?.id !== first.build!.id);
      expect(second.changed).toEqual(["app.tsx"]);
      expect(await (await fetch(`${preview.url}__pocket/build/${second.build!.id}/app.js`)).text()).toContain("Press CROSS in the preview");

      // A type error: the build fails and the last build stays the one to run.
      writeFileSync(app, `${source}\nconst broken: number = "text";\n`);
      const failed = await events.next(state => state.phase === "failed");
      expect(failed.error).toContain("TS2322");
      expect(failed.build?.id).toBe(second.build!.id);
      expect(lines.join("\n")).toContain("✗ build failed");

      // While it fails, a log written next to the sources compiles nothing.
      for (let index = 0; index < 4; index++) { writeFileSync(join(directory, "server.log"), `line ${index}\n`, { flag: "a" }); await Bun.sleep(80); }
      await Bun.sleep(300);
      await preview.idle();
      expect(lines.filter(line => line.startsWith("✗ build failed")).length).toBe(1);

      writeFileSync(app, source);
      const third = await events.next(state => state.phase === "ready");
      expect(third.build?.id).not.toBe(second.build!.id);

      // Files the compile did not read, and editor scratch, start no build.
      const built = lines.filter(line => line.startsWith("✓")).length;
      writeFileSync(join(directory, "README.md"), "edited\n");
      writeFileSync(join(directory, ".app.tsx.swp"), "");
      // New entries of the project directory that no compile reads: notes, build output.
      writeFileSync(join(directory, "notes.md"), "todo\n");
      mkdirSync(join(directory, "dist"));
      const now = new Date();
      utimesSync(join(directory, "README.md"), now, now);
      await Bun.sleep(600);
      await preview.idle();
      expect(preview.state().build?.id).toBe(third.build!.id);
      expect(lines.filter(line => line.startsWith("✓")).length).toBe(built);
    } finally {
      await events.close();
    }

    // The page reports guest errors as JSON from its own origin; the terminal
    // gets the text without control characters.
    const report = (headers: Record<string, string>) => fetch(`${preview.url}__pocket/report`, {
      method: "POST", headers, body: JSON.stringify({ build: "x", phase: "boot", message: "Error: probe\u001b[2J\u009b1m" }),
    });
    expect((await report({ "content-type": "application/json", origin: preview.url.slice(0, -1) })).status).toBe(204);
    expect(lines.join("\n")).toContain("✗ runtime error (boot, build x)\n  Error: probe[2J1m");
    expect((await report({ "content-type": "text/plain" })).status).toBe(403);
    expect((await report({ "content-type": "application/json", origin: "https://example.com" })).status).toBe(403);
    expect((await report({ "content-type": "application/json", "sec-fetch-site": "cross-site" })).status).toBe(403);

    // A request that names another host is refused (DNS rebinding).
    // A loopback name with any port or none passes: a port forward changes it.
    expect(await statusWithHost(preview.port, `localhost:${preview.port}`, "/__pocket/state")).toBe(200);
    expect(await statusWithHost(preview.port, "localhost:9000", "/__pocket/state")).toBe(200);
    expect(await statusWithHost(preview.port, "127.0.0.1", "/__pocket/state")).toBe(200);
    expect(await statusWithHost(preview.port, `rebind.example:${preview.port}`, "/__pocket/state")).toBe(403);
  }, 120_000);

  test("an edit during the first compile compiles again; stop() ends a compile's follow-ups", async () => {
    const { directory, config } = project("psp");
    const lines: string[] = [];
    const outdir = join(directory, ".pocket-build/dev/psp");
    const app = join(directory, "app.tsx");
    const source = readFileSync(app, "utf8");
    let settled = false;
    const starting = startPreview({ configPath: config, port: 0, print: line => lines.push(line), skipEngineBuild: true, debounceMs: 30 });
    void starting.then(() => { settled = true; }, () => { settled = true; });
    // The bundle is written near the end of the compile, after its sources were read.
    while (!settled && !(existsSync(outdir) && readdirSync(outdir).some(name => name.endsWith(".js")))) await Bun.sleep(5);
    writeFileSync(app, source.replace("Press CROSS to count", "Press CROSS while compiling"));
    const preview = await starting;
    previews.push(preview);
    await preview.idle();
    expect(preview.state().phase, lines.join("\n")).toBe("ready");
    const built = preview.state().build!;
    expect(await (await fetch(`${preview.url}__pocket/build/${built.id}/app.js`)).text()).toContain("Press CROSS while compiling");

    writeFileSync(app, source);
    while (preview.state().phase !== "building") await Bun.sleep(5);
    preview.stop();
    const printed = lines.length;
    await preview.idle();
    await Bun.sleep(1500);
    // The compile that was running publishes nothing and starts no other.
    expect(preview.state().phase).toBe("building");
    expect(lines.slice(printed)).toEqual([]);
  }, 120_000);

  test("a failed version check compiles again when the package is installed", async () => {
    const { directory, config } = project("psp");
    const modules = join(directory, "../node_modules");
    rmSync(join(modules, "solid-js"));
    mkdirSync(join(modules, "solid-js"));
    writeFileSync(join(modules, "solid-js/package.json"), JSON.stringify({ name: "solid-js", version: "0.0.1" }));
    const lines: string[] = [];
    const preview = await startPreview({ configPath: config, port: 0, print: line => lines.push(line), skipEngineBuild: true, debounceMs: 30 });
    previews.push(preview);
    expect(preview.state().phase).toBe("failed");
    expect(preview.state().error).toContain("the application resolves solid-js 0.0.1");
    // A package manager replaces the directory under node_modules.
    rmSync(join(modules, "solid-js"), { recursive: true });
    symlinkSync(join(root, "node_modules/solid-js"), join(modules, "solid-js"), "dir");
    const deadline = Date.now() + 60_000;
    while (preview.state().phase !== "ready" && Date.now() < deadline) await Bun.sleep(50);
    expect(preview.state().phase, lines.join("\n")).toBe("ready");
  }, 120_000);

  test("a port another process listens on is in use", async () => {
    const { config } = project("psp");
    const other = createServer();
    await new Promise<void>(resolveListen => other.listen({ port: 0, host: "::" }, resolveListen));
    try {
      const port = (other.address() as { port: number }).port;
      await expect(startPreview({ configPath: config, port, print: () => {}, skipEngineBuild: true })).rejects.toThrow(`port ${port} is in use`);
    } finally {
      other.close();
    }
  }, 60_000);

  test("a config with several hosts needs one selected before the server starts", async () => {
    const { config } = project("psp");
    writeFileSync(config, readFileSync(config, "utf8").replace('host: "psp"', 'hosts: ["psp", "vita"]'));
    await expect(startPreview({ configPath: config, port: 0, print: () => {}, skipEngineBuild: true })).rejects.toThrow("lists several hosts; select one with --target: psp, vita");
    const preview = await startPreview({ configPath: config, target: "vita", port: 0, print: () => {}, skipEngineBuild: true });
    previews.push(preview);
    expect(preview.state().build?.program).toMatchObject({ host: "vita", rasterDensity: 2 });
  }, 60_000);

  test("without --target each compile reads the config's host; a selected host stays", async () => {
    const following = project("psp");
    const lines: string[] = [];
    const preview = await startPreview({ configPath: following.config, port: 0, print: line => lines.push(line), skipEngineBuild: true, debounceMs: 30 });
    previews.push(preview);
    expect(preview.state().build?.program).toMatchObject({ host: "psp", buttons: true });
    const events = await subscribe(preview.url);
    try {
      writeFileSync(following.config, readFileSync(following.config, "utf8").replace('host: "psp"', 'host: "ios-dev"'));
      const moved = await events.next(state => state.phase === "ready" && state.build?.program.host === "ios-dev");
      expect(moved.build!.program).toMatchObject({ buttons: false, viewport: [480, 272] });
      expect(lines.some(line => /^✓ rebuilt in \d+ ms · for ios-dev · 480×272 at 60 Hz/.test(line)), lines.join("\n")).toBe(true);
    } finally {
      await events.close();
    }

    const selected = project("psp");
    const fixed = await startPreview({ configPath: selected.config, target: "psp", port: 0, print: () => {}, skipEngineBuild: true, debounceMs: 30 });
    previews.push(fixed);
    const fixedEvents = await subscribe(fixed.url);
    try {
      writeFileSync(selected.config, readFileSync(selected.config, "utf8").replace('host: "psp"', 'host: "ios-dev"'));
      const failed = await fixedEvents.next(state => state.phase === "failed");
      expect(failed.error).toContain("does not list host psp; choose ios-dev");
    } finally {
      await fixedEvents.close();
    }
  }, 90_000);
});
