#!/usr/bin/env bun
// Closed-loop PS3 hot-reload and live inspection CLI.
// Talks to platforms/ps3/devshell.c (TCP :8623) directly or through an SSH jump host,
// with webMAN MOD HTTP/FTP fallback for EBOOT.BIN deployment and process recovery.

import { existsSync, mkdirSync, readFileSync, statSync, watch, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { deflateSync } from "node:zlib";

const REPO = resolve(import.meta.dir, "..");
const DEFAULT_IP = process.env.POCKET_PS3_IP ?? "192.168.1.156";
const DEFAULT_SSH = process.env.POCKET_PS3_SSH ?? "x1nano-omarchy";
const DEFAULT_PORT = Number(process.env.POCKET_PS3_PORT ?? "8623");
const DEFAULT_APPID = process.env.POCKET_PS3_APPID ?? "POCKETJS1";

const BUTTON_BITS: Record<string, number> = {
  select: 0x0001,
  start: 0x0008,
  up: 0x0010,
  right: 0x0020,
  down: 0x0040,
  left: 0x0080,
  l1: 0x0100,
  ltrigger: 0x0100,
  r1: 0x0200,
  rtrigger: 0x0200,
  l2: 0x0400,
  zl: 0x0400,
  r2: 0x0800,
  zr: 0x0800,
  triangle: 0x1000,
  circle: 0x2000,
  cross: 0x4000,
  square: 0x8000,
};

interface Options {
  ip: string;
  ssh: string;
  port: number;
  appid: string;
  ram: boolean;
  frames: number;
  lx: number;
  ly: number;
  rx: number;
  ry: number;
  positional: string[];
}

function parseArgs(argv: string[]): Options {
  const opts: Options = {
    ip: DEFAULT_IP,
    ssh: DEFAULT_SSH,
    port: DEFAULT_PORT,
    appid: DEFAULT_APPID,
    ram: false,
    frames: 4,
    lx: 128,
    ly: 128,
    rx: 128,
    ry: 128,
    positional: [],
  };
  for (const arg of argv) {
    if (arg.startsWith("--ip=")) opts.ip = arg.slice(5);
    else if (arg.startsWith("--ssh=")) opts.ssh = arg.slice(6);
    else if (arg === "--direct") opts.ssh = "";
    else if (arg.startsWith("--port=")) opts.port = Number(arg.slice(7));
    else if (arg.startsWith("--appid=")) opts.appid = arg.slice(8);
    else if (arg === "--ram") opts.ram = true;
    else if (arg.startsWith("--frames=")) opts.frames = Number(arg.slice(9));
    else if (arg.startsWith("--lx=")) opts.lx = Number(arg.slice(5));
    else if (arg.startsWith("--ly=")) opts.ly = Number(arg.slice(5));
    else if (arg.startsWith("--rx=")) opts.rx = Number(arg.slice(5));
    else if (arg.startsWith("--ry=")) opts.ry = Number(arg.slice(5));
    else opts.positional.push(arg);
  }
  return opts;
}

const PY_TCP_CLIENT = `
import socket, sys
ip, port = sys.argv[1], int(sys.argv[2])
payload = sys.stdin.buffer.read()
s = socket.create_connection((ip, port), timeout=3)
s.settimeout(30)
s.sendall(payload)
chunks = []
while True:
    data = s.recv(65536)
    if not data:
        break
    chunks.append(data)
s.close()
sys.stdout.buffer.write(b"".join(chunks))
`;

async function tcpExchange(opts: Options, payload: Uint8Array): Promise<Uint8Array> {
  const encoded = Buffer.from(PY_TCP_CLIENT, "utf8").toString("base64");
  const pyCmd = `python3 -c "import base64; exec(base64.b64decode('${encoded}').decode())" ${opts.ip} ${opts.port}`;
  const cmd = opts.ssh ? ["ssh", opts.ssh, pyCmd] : ["sh", "-c", pyCmd];
  const proc = Bun.spawn(cmd, { stdin: "pipe", stdout: "pipe", stderr: "pipe" });
  proc.stdin.write(payload);
  proc.stdin.end();
  const [exitCode, stdout, stderr] = await Promise.all([
    proc.exited,
    new Response(proc.stdout).arrayBuffer(),
    new Response(proc.stderr).text(),
  ]);
  if (exitCode !== 0) {
    throw new Error(`PS3 DevShell (${opts.ip}:${opts.port}) unreachable: ${stderr.trim()}`);
  }
  return new Uint8Array(stdout);
}

const PY_WEBMAN_HELPER = `
import ftplib, re, sys, time, urllib.request

_opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
def http_get(url, timeout=6):
    return _opener.open(url, timeout=timeout).read()

cmd, ip, appid = sys.argv[1], sys.argv[2], sys.argv[3]
arg4 = sys.argv[4] if len(sys.argv) > 4 else ""

def get_proc():
    try:
        h = http_get(f"http://{ip}/home.ps3mapi", timeout=6).decode("utf-8", "replace")
        m = re.search(r"Process:\\s*(\\S+)", re.sub(r"<[^>]+>", " ", h))
        return m.group(1) if m else ""
    except Exception:
        return ""

def ensure_xmb():
    p = get_proc()
    if p and "main_vsh" not in p:
        print(f"Exiting {p} back to XMB...", flush=True)
        try:
            http_get(f"http://{ip}/xmb.ps3$exit", timeout=6)
        except Exception:
            pass
        for _ in range(20):
            time.sleep(1)
            if "main_vsh" in get_proc():
                time.sleep(4)
                return

if cmd == "status":
    h = http_get(f"http://{ip}/cpursx.ps3", timeout=6).decode("utf-8", "replace")
    h = re.sub(r"<(script|style).*?</\\1>", " ", h, flags=re.S | re.I)
    t = re.sub(r"\\s+", " ", re.sub(r"<[^>]+>", " ", h))
    m = re.search(r"CPU:.*?Firmware:\\s*[^P]+", t)
    print(m.group(0).strip() if m else t[:200])
    print("Process:", get_proc())
elif cmd == "log":
    data = http_get(f"http://{ip}/dev_hdd0/tmp/pocketjs.log", timeout=6).decode("utf-8", "replace")
    print(data, end="")
elif cmd == "exit":
    ensure_xmb()
    print("Process:", get_proc())
elif cmd == "upload-file":
    remote = arg4
    if not remote.startswith("/"):
        remote = f"/dev_hdd0/game/{appid}/USRDIR/{remote}"
    ftp = ftplib.FTP(ip, timeout=60)
    ftp.login("anonymous", "")
    # Ensure parent directories exist
    parts = remote.strip("/").split("/")[:-1]
    cur = ""
    for p in parts:
        cur += "/" + p
        try:
            ftp.mkd(cur)
        except Exception:
            pass
    ftp.storbinary(f"STOR {remote}", sys.stdin.buffer, 65536)
    size = ftp.size(remote)
    ftp.quit()
    print(f"Uploaded {remote} ({size} bytes)", flush=True)
elif cmd == "deploy-eboot":
    ensure_xmb()
    remote = f"/dev_hdd0/game/{appid}/USRDIR/EBOOT.BIN"
    ftp = ftplib.FTP(ip, timeout=20)
    ftp.login("anonymous", "")
    ftp.storbinary(f"STOR {remote}", sys.stdin.buffer, 65536)
    size = ftp.size(remote)
    ftp.quit()
    print(f"Uploaded {remote} ({size} bytes)", flush=True)
    time.sleep(2)
    http_get(f"http://{ip}/play.ps3?{appid}", timeout=10)
    for _ in range(10):
        time.sleep(1.5)
        p = get_proc()
        if p and "main_vsh" not in p:
            print(f"Running process: {p}")
            sys.exit(0)
    print("Launch requested; current process:", get_proc() or "transitioning")
`;

async function runWebman(opts: Options, cmdName: string, arg = "", stdinFile = ""): Promise<string> {
  const encoded = Buffer.from(PY_WEBMAN_HELPER, "utf8").toString("base64");
  const pyCmd = `python3 -c "import base64; exec(base64.b64decode('${encoded}').decode())" ${cmdName} ${opts.ip} ${opts.appid} '${arg}'`;
  const cmd = opts.ssh ? ["ssh", opts.ssh, pyCmd] : ["sh", "-c", pyCmd];
  const proc = Bun.spawn(cmd, {
    stdin: stdinFile ? Bun.file(stdinFile) : "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
  const [exitCode, stdout, stderr] = await Promise.all([
    proc.exited,
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
  ]);
  if (exitCode !== 0) throw new Error(stderr.trim() || `webMAN command ${cmdName} failed`);
  return stdout;
}

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    c ^= bytes[i]!;
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, data.length, false);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  dv.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)), false);
  return out;
}

function encodePixelsToPng(
  width: number,
  height: number,
  stride: number,
  pixels: Uint8Array,
  argb: boolean,
): Uint8Array {
  const raw = new Uint8Array(height * (1 + width * 3));
  for (let y = 0; y < height; y++) {
    const rowOut = y * (1 + width * 3);
    raw[rowOut] = 0;
    const rowIn = y * stride;
    if (argb) {
      for (let x = 0; x < width; x++) {
        const s = rowIn + x * 4;
        const d = rowOut + 1 + x * 3;
        raw[d] = pixels[s + 1]!;
        raw[d + 1] = pixels[s + 2]!;
        raw[d + 2] = pixels[s + 3]!;
      }
    } else {
      for (let x = 0; x < width; x++) {
        const s = rowIn + x * 4;
        const d = rowOut + 1 + x * 3;
        raw[d] = pixels[s + 2]!;
        raw[d + 1] = pixels[s + 1]!;
        raw[d + 2] = pixels[s]!;
      }
    }
  }
  const ihdr = new Uint8Array(13);
  const dv = new DataView(ihdr.buffer);
  dv.setUint32(0, width, false);
  dv.setUint32(4, height, false);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB
  const idat = new Uint8Array(deflateSync(raw));
  const sig = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
  const chunks = [sig, pngChunk("IHDR", ihdr), pngChunk("IDAT", idat), pngChunk("IEND", new Uint8Array(0))];
  const total = chunks.reduce((n, c) => n + c.length, 0);
  const png = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    png.set(c, offset);
    offset += c.length;
  }
  return png;
}

async function resolveBundle(targetPath: string): Promise<{ bundlePath: string; watchDir?: string }> {
  const full = resolve(process.cwd(), targetPath);
  if (!existsSync(full)) throw new Error(`Target not found: ${full}`);
  if (statSync(full).isFile() && full.endsWith(".pkb")) {
    return { bundlePath: full };
  }
  const configPath = statSync(full).isDirectory() ? join(full, "pocket.host.config.ts") : full;
  if (!existsSync(configPath)) throw new Error(`No pocket.host.config.ts found at ${configPath}`);
  const outPkb = resolve(REPO, ".pocket-build/native/ps3/hot-reload.pkb");
  mkdirSync(dirname(outPkb), { recursive: true });
  const t0 = performance.now();
  const proc = Bun.spawn(
    ["bun", join(REPO, "tools/pocket.ts"), "compile", "--config", configPath, "--target", "ps3-runtime", "--output", outPkb],
    { cwd: REPO, stdout: "inherit", stderr: "inherit" },
  );
  if ((await proc.exited) !== 0) throw new Error(`pocket compile failed for ${configPath}`);
  console.log(`[ps3-dev] compiled ${configPath} in ${Math.round(performance.now() - t0)} ms`);
  return { bundlePath: outPkb, watchDir: dirname(configPath) };
}

async function pushBundle(opts: Options, bundlePath: string): Promise<void> {
  const bytes = readFileSync(bundlePath);
  const mode = opts.ram ? "ram" : "save";
  const header = Buffer.from(`RELOAD ${bytes.length} ${mode}\n`, "utf8");
  const payload = new Uint8Array(header.length + bytes.length);
  payload.set(header, 0);
  payload.set(bytes, header.length);
  const t0 = performance.now();
  const resp = new TextDecoder().decode(await tcpExchange(opts, payload)).trim();
  const elapsed = Math.round(performance.now() - t0);
  console.log(`[ps3-dev] hot-reload (${elapsed} ms): ${resp}`);
  const parsed = JSON.parse(resp) as { ok?: boolean; error?: string };
  if (!parsed.ok) throw new Error(parsed.error ?? "PS3 reload failed");
}

function parseButtons(spec: string): number {
  if (/^0x[0-9a-f]+$/i.test(spec)) return parseInt(spec, 16);
  let mask = 0;
  for (const part of spec.split(/[,+|]/).map((s) => s.trim().toLowerCase()).filter(Boolean)) {
    if (part === "none" || part === "0") continue;
    if (!(part in BUTTON_BITS)) {
      throw new Error(`Unknown button "${part}". Valid: ${Object.keys(BUTTON_BITS).join(", ")}`);
    }
    mask |= BUTTON_BITS[part]!;
  }
  return mask;
}

async function main() {
  const opts = parseArgs(Bun.argv.slice(2));
  const [command, ...rest] = opts.positional;
  if (!command || command === "help" || command === "--help") {
    console.log(`usage: bun tools/ps3-dev.ts <command> [args] [--ip=192.168.1.156] [--ssh=x1nano-omarchy | --direct]
commands:
  status                         Query live DevShell JSON status (or webMAN fallback)
  push <app-dir|config|.pkb>     Compile (if needed) and hot-reload in-place over TCP :8623 [--ram]
  watch <app-dir>                Watch source files and hot-reload live on every save
  shot [out.png]                 Capture live framebuffer from PS3 into a PNG
  input <buttons> [--frames=4]   Inject DualShock 3 buttons/sticks (e.g. down, circle, l1+r1)
  log                            Print /dev_hdd0/tmp/pocketjs.log
  deploy-eboot [EBOOT.BIN]       Exit app, FTP-upload new EBOOT.BIN, and relaunch POCKETJS1
  exit                           Cleanly exit PocketJS back to XMB`);
    return;
  }

  if (command === "status") {
    try {
      const resp = new TextDecoder().decode(await tcpExchange(opts, Buffer.from("STATUS\n")));
      console.log(resp.trim());
    } catch {
      console.log((await runWebman(opts, "status")).trim());
    }
    return;
  }

  if (command === "push") {
    const target = rest[0] ?? "apps/pocketui";
    const { bundlePath } = await resolveBundle(target);
    await pushBundle(opts, bundlePath);
    return;
  }

  if (command === "watch") {
    const target = rest[0] ?? "apps/pocketui";
    const { bundlePath, watchDir } = await resolveBundle(target);
    await pushBundle(opts, bundlePath);
    if (!watchDir) throw new Error("watch requires an app directory or pocket.host.config.ts");
    console.log(`[ps3-dev] watching ${watchDir} (Ctrl+C to stop)...`);
    let timer: ReturnType<typeof setTimeout> | undefined;
    let busy = false;
    watch(watchDir, { recursive: true }, (_event, filename) => {
      if (!filename || filename.startsWith("dist/") || filename.includes(".pocket-build")) return;
      if (!/\.(tsx?|json|svg|png)$/i.test(filename)) return;
      if (timer) clearTimeout(timer);
      timer = setTimeout(async () => {
        if (busy) return;
        busy = true;
        try {
          console.log(`[ps3-dev] changed: ${filename}`);
          const rebuilt = await resolveBundle(target);
          await pushBundle(opts, rebuilt.bundlePath);
        } catch (err) {
          console.error(`[ps3-dev] reload error:`, err instanceof Error ? err.message : String(err));
        } finally {
          busy = false;
        }
      }, 250);
    });
    await new Promise(() => {});
  }

  if (command === "shot") {
    const outPath = resolve(process.cwd(), rest[0] ?? join(REPO, ".pocket-build/validation/ps3/shot.png"));
    mkdirSync(dirname(outPath), { recursive: true });
    const raw = await tcpExchange(opts, Buffer.from("SHOT\n"));
    const magic = raw.length >= 20 ? new TextDecoder().decode(raw.subarray(0, 4)) : "";
    if (magic !== "PJSB" && magic !== "PJSA") {
      throw new Error(`Unexpected SHOT response: ${new TextDecoder().decode(raw.subarray(0, 200))}`);
    }
    const dv = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
    const width = dv.getUint32(4, false);
    const height = dv.getUint32(8, false);
    const stride = dv.getUint32(12, false);
    const byteLen = dv.getUint32(16, false);
    if (raw.length < 20 + byteLen) {
      throw new Error(`Truncated screenshot (${raw.length - 20}/${byteLen} bytes)`);
    }
    const png = encodePixelsToPng(width, height, stride, raw.subarray(20, 20 + byteLen), magic === "PJSA");
    writeFileSync(outPath, png);
    console.log(`[ps3-dev] saved ${width}x${height} screenshot -> ${outPath} (${png.length} bytes)`);
    return;
  }

  if (command === "input") {
    const mask = parseButtons(rest[0] ?? "none");
    const line = `INPUT ${mask.toString(16)} ${opts.lx} ${opts.ly} ${opts.rx} ${opts.ry} ${opts.frames}\n`;
    const resp = new TextDecoder().decode(await tcpExchange(opts, Buffer.from(line)));
    console.log(resp.trim());
    return;
  }

  if (command === "log") {
    try {
      const raw = await tcpExchange(opts, Buffer.from("LOG\n"));
      const nl = raw.indexOf(10);
      if (nl > 0) console.log(new TextDecoder().decode(raw.subarray(nl + 1)).trimEnd());
    } catch {
      console.log((await runWebman(opts, "log")).trimEnd());
    }
    return;
  }

  if (command === "upload") {
    const localPath = resolve(process.cwd(), rest[0] ?? "");
    const remotePath = rest[1] ?? "";
    if (!localPath || !remotePath || !existsSync(localPath)) {
      throw new Error("usage: ps3-dev.ts upload <local-file> <remote-path>");
    }
    console.log((await runWebman(opts, "upload-file", remotePath, localPath)).trim());
    return;
  }

  if (command === "deploy-eboot") {
    const eboot = resolve(
      process.cwd(),
      rest[0] ?? join(REPO, ".pocket-build/ps3-runtime/runtime/EBOOT.BIN"),
    );
    if (!existsSync(eboot)) throw new Error(`EBOOT.BIN not found: ${eboot}`);
    try {
      await tcpExchange(opts, Buffer.from("EXIT\n"));
    } catch {
      // Fall through to webMAN ensure_xmb
    }
    console.log((await runWebman(opts, "deploy-eboot", "", eboot)).trim());
    return;
  }

  if (command === "exit") {
    try {
      const resp = new TextDecoder().decode(await tcpExchange(opts, Buffer.from("EXIT\n")));
      console.log(resp.trim());
    } catch {
      console.log((await runWebman(opts, "exit")).trim());
    }
    return;
  }

  throw new Error(`Unknown command: ${command}`);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
