// `pocket dev`: compile the application of a pocket.host.config.ts for one of
// its hosts, run the bundle in the browser engine at that host's viewport,
// and compile and restart it when one of its inputs changes.
//
//   pocket dev [--config FILE] [--target ID] [--port N] [--open]
//
// The page (programs/web/preview/) boots each build in a new same-origin
// iframe Realm through programs/web/app-instance.js, so a restart leaves no
// globals, timers or workers of the previous build behind. Builds reach it as
// server-sent events at /__pocket/events; a failed compile keeps the last
// build running under an error panel. The compile is `pocket compile`'s
// (tools/compile-app.ts), type check included; the watch set is the list of
// files that compile read (tools/dev/watch.ts). /devtools serves the DevTools
// panel (programs/web/dev/devtools.html), which reaches the page over a
// BroadcastChannel: the server carries none of its lines.

import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { connect } from "node:net";
import { basename, dirname, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { CompileError, compileApplication } from "../compile-app.ts";
import { loadHostConfig, selectConfigHost } from "../profile-resolver.ts";
import { webProgram } from "../build/programs/web.ts";
import { ensureHostWasm, HOST_WASM, missingHostWasm } from "../wasm.ts";
import { changedInputs, INPUT_FILE, inputDirectories, projectDirectories, stamp, stamps, watchDirectories, type Stamps } from "./watch.ts";

const frameworkRoot = resolve(fileURLToPath(new URL("../..", import.meta.url)));
const TEXT_WASM = resolve(frameworkRoot, "platforms/web/pocket_text.wasm");
const PAGE = resolve(frameworkRoot, "programs/web/preview/index.html");
/** The DevTools panel; under `?page` it reaches a preview page over a BroadcastChannel. */
const DEVTOOLS_PAGE = resolve(frameworkRoot, "programs/web/dev/devtools.html");
/** Framework directories the page and app-instance.js load modules, workers and wasm from. */
const STATIC_ROOTS = ["platforms/web/", "programs/web/", "engine/guest-web/src/"];
export const DEFAULT_PORT = 8130;
const PORT_ATTEMPTS = 10;
/** Builds kept addressable: a page that read an event fetches that build's files. */
const KEPT_BUILDS = 3;

const MIME: Record<string, string> = {
  html: "text/html; charset=utf-8",
  js: "text/javascript; charset=utf-8",
  json: "application/json",
  wasm: "application/wasm",
  css: "text/css; charset=utf-8",
  png: "image/png",
  svg: "image/svg+xml",
};

export interface PreviewOptions {
  readonly configPath: string;
  /** A host id or pocket.host.json the config lists, kept for the session;
   *  absent, the config's one host, read again at each compile. */
  readonly target?: string;
  /** The port to bind. Absent: 8130, or the next free port up to 8139. */
  readonly port?: number;
  /** Open the page in the system browser. */
  readonly open?: boolean;
  /** Terminal lines. Default: console.log. */
  readonly print?: (line: string) => void;
  /** Skip building the checkout's browser engine (tests that only read builds). */
  readonly skipEngineBuild?: boolean;
  /** Debounce of file events in milliseconds. Default: 60. */
  readonly debounceMs?: number;
}

export type PreviewProgram = ReturnType<typeof webProgram> & {
  readonly tickHz: number;
  /** Draw codepoints the baked atlases lack with the browser's fonts
   *  (programs/web/app-instance.js). Off, they draw as the device draws them. */
  readonly runtimeGlyphs: boolean;
  /** The host contract provides input.buttons: the page maps keys to buttons. */
  readonly buttons: boolean;
};

interface Build {
  readonly id: string;
  readonly program: PreviewProgram;
  readonly js: Uint8Array<ArrayBuffer>;
  readonly pak?: Uint8Array<ArrayBuffer>;
  readonly milliseconds: number;
  readonly at: string;
}

/** What /__pocket/events sends and /__pocket/state answers. `build` is the
 *  build the page should run: the last one that compiled. */
export interface PreviewState {
  readonly phase: "building" | "ready" | "failed";
  readonly build?: { readonly id: string; readonly program: PreviewProgram; readonly milliseconds: number; readonly at: string };
  readonly error?: string;
  /** The inputs that started this build, relative to the project. */
  readonly changed?: readonly string[];
}

export interface Preview {
  readonly url: string;
  readonly port: number;
  readonly state: () => PreviewState;
  /** Resolves when no build is running or queued. */
  idle(): Promise<void>;
  stop(): void;
}

const dim = (text: string) => process.stdout.isTTY ? `\x1b[2m${text}\x1b[0m` : text;
const indent = (text: string) => text.split("\n").map(line => `  ${line}`).join("\n");

/** The wasm identity accepts a host name shorter than 32 bytes
 *  (programs/web/wasm web_set_identity); the name is provenance there. */
function hostLabel(id: string): string {
  return new TextEncoder().encode(id).length < 32 ? id : id.slice(0, 31);
}

/** One spelling per file (macOS /tmp is /private/tmp): the compiler reports
 *  some inputs through symlinks and some resolved. */
function canonical(path: string): string {
  try { return realpathSync(path); } catch { /* absent: resolve its directory */ }
  try { return resolve(realpathSync(dirname(path)), basename(path)); } catch { return path; }
}

function inside(path: string, directory: string): boolean {
  return path === directory || path.startsWith(directory + sep);
}

/** A baseline stamp no file has: the input counts as changed. */
const WRITTEN_DURING_COMPILE = "written during the compile";

/** A file modified at or after `since` (epoch milliseconds). Directories use
 *  their entry stamps: a compile creates entries in the directories it reads. */
function writtenSince(path: string, since: number): boolean {
  try {
    const info = statSync(path);
    return info.isFile() && info.mtimeMs >= since;
  } catch {
    return false;
  }
}

/** C0 and C1 control characters other than newline and tab: a report prints
 *  as text, not as terminal commands. */
function printable(text: string, limit: number): string {
  return text.slice(0, limit).replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, "");
}

/** Something accepts connections on `port` at `host`. Binding 127.0.0.1
 *  succeeds on macOS while another process listens on the wildcard address,
 *  and takes its IPv4 loopback traffic; a connect finds that listener. */
function answers(host: string, port: number): Promise<boolean> {
  return new Promise(resolveAnswer => {
    const socket = connect({ host, port });
    const done = (value: boolean) => { socket.destroy(); resolveAnswer(value); };
    socket.setTimeout(250, () => done(false));
    socket.once("connect", () => done(true));
    socket.once("error", () => done(false));
  });
}

async function portInUse(port: number): Promise<boolean> {
  const [ipv4, ipv6] = await Promise.all([answers("127.0.0.1", port), answers("::1", port)]);
  return ipv4 || ipv6;
}

/** In a checkout, build the browser engine and the text engine with cargo;
 *  an installed package ships both. */
async function prepareEngine(print: (line: string) => void): Promise<void> {
  const checkout = existsSync(resolve(frameworkRoot, "programs/web/wasm/Cargo.toml"));
  if (!checkout) {
    if (!existsSync(HOST_WASM)) throw new Error(missingHostWasm("the browser engine"));
    if (!existsSync(TEXT_WASM)) print(`! ${TEXT_WASM} is missing: the preview runs without the text offload worker`);
    return;
  }
  try {
    await ensureHostWasm();
  } catch (error) {
    if (!existsSync(HOST_WASM)) throw error;
    print(`! cargo could not rebuild ${relative(process.cwd(), HOST_WASM)}; the preview uses the existing file`);
  }
  // After the engine: two cargo processes wait on each other's package cache lock.
  const text = existsSync(resolve(frameworkRoot, "engine/text/Cargo.toml"))
    ? Bun.spawn([process.execPath, resolve(frameworkRoot, "tools/text-wasm.ts")], { cwd: frameworkRoot, stdout: "inherit", stderr: "inherit" })
    : undefined;
  if (text && (await text.exited) !== 0) {
    print(existsSync(TEXT_WASM)
      ? `! cargo could not rebuild ${relative(process.cwd(), TEXT_WASM)}; the preview uses the existing file`
      : `! ${relative(process.cwd(), TEXT_WASM)} could not be built: the preview runs without the text offload worker`);
  }
}

export async function startPreview(options: PreviewOptions): Promise<Preview> {
  const print = options.print ?? console.log;
  const configPath = resolve(options.configPath);
  // A selection error ends the session here. Without --target each compile
  // selects the config's one host again, so an edit of `host` reaches the next one.
  const config = await loadHostConfig(configPath);
  if (!config.value.app) throw new Error(`${configPath} has no app section; an application config names its entry, framework and viewport under app`);
  const host = selectConfigHost(config, options.target);
  const projectRoot = canonical(dirname(configPath));
  /** Intermediates, one directory per host: .pocket-build/dev/<host>. */
  const devRoot = resolve(projectRoot, ".pocket-build/dev");
  const outdirFor = (id: string) => resolve(devRoot, id.replace(/[^a-zA-Z0-9_.-]/g, "_"));
  /** The host of the last successful compile. */
  let builtFor = host.profile.id;
  if (!options.skipEngineBuild) await prepareEngine(print);

  const session = Math.random().toString(36).slice(2, 8);
  let sequence = 0;
  const builds = new Map<string, Build>();
  let current: Build | undefined;
  let state: PreviewState = { phase: "building" };

  // ---- events ------------------------------------------------------------
  const encoder = new TextEncoder();
  const clients = new Set<ReadableStreamDefaultController<Uint8Array>>();
  const send = (controller: ReadableStreamDefaultController<Uint8Array>, chunk: string) => {
    try { controller.enqueue(encoder.encode(chunk)); } catch { clients.delete(controller); }
  };
  const publicBuild = (build: Build | undefined) => build && { id: build.id, program: build.program, milliseconds: build.milliseconds, at: build.at };
  const setState = (next: PreviewState) => {
    state = next;
    const chunk = `data: ${JSON.stringify(state)}\n\n`;
    for (const controller of clients) send(controller, chunk);
  };
  const heartbeat = setInterval(() => { for (const controller of clients) send(controller, ": ping\n\n"); }, 15_000);

  // ---- builds --------------------------------------------------------------
  /** The files the last successful compile read. */
  let inputs: string[] = [];
  /** The files the last failed compile read, watched until a compile succeeds. */
  let failedInputs: string[] = [];
  let failure = "";
  let baseline: Stamps = new Map();
  let lastBuildOk = false;
  let building = false;
  let stopped = false;
  let queued: string[] | null = null;
  const idleWaiters: (() => void)[] = [];
  const settle = () => { for (const resolveIdle of idleWaiters.splice(0)) resolveIdle(); };
  const bun = canonical(process.execPath);
  const bunDirectory = dirname(bun);
  const relevant = (path: string) => !inside(path, devRoot) && path !== bun;
  const unique = (paths: readonly string[]) => [...new Set(paths.map(canonical))].filter(relevant).sort();
  const framework = canonical(frameworkRoot);
  /** Relative to the project up to two levels above it; then a framework
   *  file by its package path, and any other file by its absolute path. */
  const named = (path: string) => {
    const name = relative(projectRoot, path);
    if (!name) return basename(path);
    if (!name.startsWith(`..${sep}..${sep}..${sep}`)) return name;
    return inside(path, framework) ? `@pocketjs/framework/${relative(framework, path)}` : path;
  };
  const shown = (paths: readonly string[]) => paths.map(path => stamp(path).startsWith("dir:") ? `${named(path)}/` : named(path));

  const watchSet = () => [...new Set([
    ...inputDirectories(inputs),
    ...inputDirectories(failedInputs),
    ...projectDirectories(projectRoot, [devRoot]),
  ])].filter(directory => relevant(directory) && directory !== bunDirectory);

  /** After a failed compile the inputs are incomplete. An event compiles again
   *  when it names a file a compile read, a directory, a file with an input
   *  extension (watch.ts INPUT_FILE), or a file the error names; a log written
   *  next to the sources does not. */
  const mayFix = (path: string) => {
    if (inputs.includes(path) || failedInputs.includes(path) || INPUT_FILE.test(path)) return true;
    if (failure.includes(basename(path))) return true;
    try { return statSync(path).isDirectory(); } catch { return false; }
  };

  /** The modules of the compile that run in this process (plan resolution,
   *  type check, host config loading, the built-in host contracts), which it
   *  imported once: the static import graph of compile-app.ts and web.ts. */
  const compilerModules = await Bun.build({
    entrypoints: [resolve(frameworkRoot, "tools/compile-app.ts"), resolve(frameworkRoot, "tools/build/programs/web.ts")],
    root: frameworkRoot, target: "bun", packages: "external", metafile: true,
  }).then(result => new Set(Object.keys(result.metafile?.inputs ?? {}).map(path => canonical(resolve(frameworkRoot, path)))), () => new Set<string>());
  const inProcessModules = () => new Set(Object.keys(require.cache).map(canonical).filter(path => compilerModules.has(path)));

  async function build(changed: string[]): Promise<void> {
    building = true;
    // Stamps before the compiler reads its inputs: an edit made while it runs
    // differs from them afterwards and compiles again. The watch set is
    // refreshed first, so a directory created since the last compile reports
    // events during this one.
    const before = stamps(inputs);
    const watched = watchSet();
    watcher.set(watched);
    const directoriesBefore = stamps(watched);
    const startedWall = Date.now();
    /** An input this compile read for the first time and that changed while it
     *  ran: a file written since it started, or a watched directory whose
     *  input entries differ from their stamp at its start. */
    const changedDuring = (path: string) => directoriesBefore.has(path)
      ? directoriesBefore.get(path) !== stamp(path)
      : writtenSince(path, startedWall);
    setState({ phase: "building", build: publicBuild(current), changed: shown(changed) });
    const started = performance.now();
    try {
      const selected = options.target === undefined ? selectConfigHost(await loadHostConfig(configPath)).profile.id : undefined;
      const outdir = outdirFor(selected ?? host.profile.id);
      const result = await compileApplication({
        configPath, target: selected ?? options.target, outdir, planRoot: resolve(outdir, "plans"),
        collectDependencies: true, captureOutput: true, log: () => {},
      });
      if (stopped) return finish();
      const output = result.plan.app.output;
      const pakPath = resolve(outdir, `${output}.pak`);
      const milliseconds = Math.round(performance.now() - started);
      const program: PreviewProgram = {
        ...webProgram(result.plan, result.profile, output), host: hostLabel(result.profile.id), tickHz: result.plan.profile.tickHz,
        // A host that draws runtime glyphs, or streams glyphs from its font
        // archive, which the browser's fonts stand in for.
        runtimeGlyphs: result.profile.capabilities.includes("text.glyphs.runtime") || result.plan.features?.["text.glyphs.streamed"] === true,
        buttons: result.plan.modality.buttons,
      };
      const next: Build = {
        id: `${session}-${++sequence}`, program, milliseconds, at: new Date().toISOString(),
        js: new Uint8Array(readFileSync(resolve(outdir, `${output}.js`))),
        ...(existsSync(pakPath) ? { pak: new Uint8Array(readFileSync(pakPath)) } : {}),
      };
      inputs = unique(result.dependencies ?? []);
      // An input this compile read for the first time has no stamp from before
      // it. One changed while the compile ran counts as changed, since the
      // compiler may have read the earlier content.
      baseline = new Map(inputs.map(path => [path, before.get(path) ?? (changedDuring(path) ? WRITTEN_DURING_COMPILE : stamp(path))]));
      failedInputs = [];
      failure = "";
      lastBuildOk = true;
      builds.set(next.id, next);
      for (const id of [...builds.keys()].slice(0, -KEPT_BUILDS)) builds.delete(id);
      current = next;
      setState({ phase: "ready", build: publicBuild(next), changed: shown(changed) });
      const pages = sequence === 1 ? 0 : clients.size;
      const moved = result.profile.id !== builtFor;
      builtFor = result.profile.id;
      const facts = sequence === 1 || moved
        ? ` · ${moved ? `for ${builtFor} · ` : ""}${program.viewport.join("×")}${program.dynamic ? " (dynamic)" : ""} at ${program.simHz} Hz`
        : "";
      print(`✓ ${sequence === 1 ? "built" : "rebuilt"} in ${milliseconds} ms${facts}${pages ? ` · ${pages === 1 ? "1 page" : `${pages} pages`} restarting` : ""}`);
      const warnings = result.compilerOutput?.stderr.trim();
      if (warnings) print(dim(indent(warnings)));
    } catch (error) {
      if (stopped) return finish();
      lastBuildOk = false;
      failure = error instanceof Error ? error.message : String(error);
      failedInputs = error instanceof CompileError ? unique(error.dependencies) : [];
      setState({ phase: "failed", build: publicBuild(current), error: failure, changed: shown(changed) });
      print(`✗ build failed\n${indent(failure)}`);
      // A file the failed compile read in a directory nobody watched during it:
      // an edit made while it ran reported no event.
      const late = failedInputs.filter(path => !before.has(path) && changedDuring(path));
      if (late.length) queued = [...(queued ?? []), ...late];
    }
    watcher.set(watchSet());
    const next = queued;
    queued = null;
    building = false;
    // Events that arrived during the compile; after a success, also the inputs
    // written while it ran, which no event may report (a directory the first
    // compile listed was not watched yet).
    if (next || lastBuildOk) return onEvents(next ?? []);
    settle();
  }

  function finish(): void {
    building = false;
    queued = null;
    settle();
  }

  async function onEvents(paths: string[]): Promise<void> {
    if (stopped) return;
    const events = paths.filter(relevant);
    if (building) {
      if (events.length) queued = [...(queued ?? []), ...events];
      return;
    }
    const changed = lastBuildOk ? changedInputs(inputs, baseline) : [...new Set(events)].filter(mayFix);
    if (!changed.length) { settle(); return; }
    print(dim(`↻ ${shown(changed).join(", ")}`));
    const loaded = inProcessModules();
    for (const name of shown(changed.filter(path => loaded.has(path)))) {
      print(`! ${name} is a module pocket dev loaded at startup; this compile uses the loaded copy. Restart pocket dev to compile with the change.`);
    }
    return build(changed);
  }

  const watcher = watchDirectories(paths => { void onEvents(paths); }, options.debounceMs ?? 60);

  // ---- server --------------------------------------------------------------
  const fetch = async (request: Request, server: Bun.Server<undefined>): Promise<Response> => {
    // A page on another site whose name its DNS points at 127.0.0.1 makes
    // same-origin requests with its own name as Host.
    // Any port: a forwarded port or a default port leaves out or changes it.
    const authority = request.headers.get("host")?.toLowerCase();
    if (!authority || !/^(?:127\.0\.0\.1|localhost|\[::1\])(?::\d{1,5})?$/.test(authority)) {
      return new Response("forbidden host", { status: 403 });
    }
    const url = new URL(request.url);
    const path = url.pathname;
    if (path === "/" || path === "/index.html") return file(PAGE);
    // An empty `page` follows the first preview page that answers.
    if (path === "/devtools" || path === "/devtools/") {
      return url.searchParams.has("page") ? file(DEVTOOLS_PAGE) : new Response(null, { status: 302, headers: { location: "/devtools?page=" } });
    }
    if (path === "/__pocket/events") {
      server.timeout(request, 0);
      let self: ReadableStreamDefaultController<Uint8Array> | undefined;
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          self = controller;
          clients.add(controller);
          send(controller, `retry: 1000\ndata: ${JSON.stringify(state)}\n\n`);
        },
        cancel() { if (self) clients.delete(self); },
      });
      return new Response(stream, { headers: { "content-type": "text/event-stream", "cache-control": "no-store", connection: "keep-alive" } });
    }
    if (path === "/__pocket/state") return Response.json(state, { headers: { "cache-control": "no-store" } });
    const built = /^\/__pocket\/build\/([a-z0-9-]+)\/app\.(js|pak)$/.exec(path);
    if (built) {
      const entry = builds.get(built[1]!);
      const bytes = built[2] === "js" ? entry?.js : entry?.pak;
      if (!bytes) return new Response("not found", { status: 404 });
      return new Response(bytes, { headers: { "content-type": built[2] === "js" ? MIME.js! : "application/octet-stream", "cache-control": "no-store" } });
    }
    if (path === "/__pocket/report" && request.method === "POST") {
      // The page posts JSON from its own origin. A JSON content type makes a
      // cross-origin fetch send a preflight, which this server does not answer.
      const origin = request.headers.get("origin");
      const site = request.headers.get("sec-fetch-site");
      if (!request.headers.get("content-type")?.startsWith("application/json")
        || (origin !== null && origin !== `http://${authority}`)
        || (site !== null && site !== "same-origin")) {
        return new Response("forbidden", { status: 403 });
      }
      const report = await request.json().catch(() => null) as { build?: unknown; phase?: unknown; message?: unknown } | null;
      if (report?.message) {
        const phase = printable(String(report.phase ?? "frame"), 32);
        const build = report.build ? `, build ${printable(String(report.build), 64)}` : "";
        print(`✗ runtime error (${phase}${build})\n${indent(printable(String(report.message), 4000))}`);
      }
      return new Response(null, { status: 204 });
    }
    let relativePath: string;
    try { relativePath = decodeURIComponent(path.slice(1)); } catch { return new Response("bad request", { status: 400 }); }
    const root = STATIC_ROOTS.find(prefix => relativePath.startsWith(prefix));
    if (root) {
      const target = resolve(frameworkRoot, relativePath);
      if (inside(target, resolve(frameworkRoot, root))) return file(target);
    }
    return new Response("not found", { status: 404 });
  };

  let server: Bun.Server<undefined> | undefined;
  const ports = options.port !== undefined ? [options.port] : Array.from({ length: PORT_ATTEMPTS }, (_, index) => DEFAULT_PORT + index);
  let bindError = "";
  for (const port of ports) {
    if (port !== 0 && await portInUse(port)) { bindError = `port ${port} is in use`; continue; }
    try {
      server = Bun.serve({ hostname: "127.0.0.1", port, fetch, maxRequestBodySize: 64 * 1024 });
      break;
    } catch (error) {
      bindError = error instanceof Error ? error.message : String(error);
    }
  }
  if (!server) {
    clearInterval(heartbeat);
    watcher.close();
    throw new Error(`cannot listen on 127.0.0.1:${ports.length === 1 ? ports[0] : `${ports[0]}-${ports.at(-1)}`}: ${bindError}`);
  }
  const url = `http://127.0.0.1:${server.port}/`;
  print(`pocket dev · ${config.value.app.title ?? config.value.app.id} for ${host.profile.id}`);
  print(`  ${url}`);
  if (options.open) openBrowser(url);

  // Watch the project during the first compile: an edit then compiles again.
  watcher.set(watchSet());
  await build([]);
  print(dim(`watching ${watcher.set(watchSet())} directories · Ctrl-C stops`));

  return {
    url,
    port: server.port!,
    state: () => state,
    idle: () => building || queued ? new Promise<void>(resolveIdle => { idleWaiters.push(resolveIdle); }) : Promise.resolve(),
    stop() {
      stopped = true;
      queued = null;
      clearInterval(heartbeat);
      watcher.close();
      for (const controller of clients) { try { controller.close(); } catch { /* closed */ } }
      clients.clear();
      server!.stop(true);
      settle();
    },
  };
}

function file(path: string): Response {
  if (!existsSync(path) || !statSync(path).isFile()) return new Response("not found", { status: 404 });
  const extension = path.slice(path.lastIndexOf(".") + 1);
  return new Response(Bun.file(path), { headers: { "content-type": MIME[extension] ?? "application/octet-stream", "cache-control": "no-cache" } });
}

function openBrowser(url: string): void {
  const command = process.platform === "darwin" ? ["open", url] : process.platform === "win32" ? ["cmd", "/c", "start", "", url] : ["xdg-open", url];
  try { Bun.spawn(command, { stdout: "ignore", stderr: "ignore" }); } catch { /* no system browser */ }
}
