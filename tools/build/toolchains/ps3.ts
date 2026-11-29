// Native PS3 compiler support shared by PocketJS program builds and dev tools.
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join, resolve as resolvePath } from "node:path";
import { ensureQuickJsCheckout, quickJsCheckout, type QuickJsPin } from "../../native-source.ts";
import { THREE_DS_QUICKJS_PIN, type Mount } from "./3ds.ts";

const repository = fileURLToPath(new URL("../../..", import.meta.url));
export const PS3_CONTAINER_IMAGE = process.env.POCKET_PS3_IMAGE ?? "hldtux/ps3dev:latest";
export const PS3_QUICKJS_PIN: QuickJsPin = THREE_DS_QUICKJS_PIN;

const QUICKJS_SOURCES = ["quickjs.c", "cutils.c", "libregexp.c", "libunicode.c", "dtoa.c"] as const;
const QUICKJS_HEADERS = [
  "cutils.h",
  "dtoa.h",
  "libregexp-opcode.h",
  "libregexp.h",
  "libunicode-table.h",
  "libunicode.h",
  "list.h",
  "quickjs-atom.h",
  "quickjs-opcode.h",
  "quickjs.h",
] as const;

const FENV_STUB = `#pragma once
#define FE_TONEAREST  0
#define FE_DOWNWARD   1
#define FE_UPWARD     2
#define FE_TOWARDZERO 3
static inline int fesetround(int r) { (void)r; return 0; }
static inline int fegetround(void) { return FE_TONEAREST; }
`;

const QUICKJS_COMPILE_FLAGS = [
  "-O2",
  "-mcpu=cell",
  "-mhard-float",
  "-ffunction-sections",
  "-fdata-sections",
  // PS3 newlib lacks POSIX Atomics pthreads and tm_gmtoff, matching quickjs.c's Vita branch.
  "-D__vita__",
  '-DCONFIG_VERSION="pocketps3"',
  "-D_GNU_SOURCE",
  "-include",
  "malloc.h",
  "-fno-strict-aliasing",
  "-funsigned-char",
  "-Wno-incompatible-pointer-types",
  "-Wno-implicit-function-declaration",
  "-I.",
];

export function containerPathFor(hostPath: string, mounts: readonly Mount[]): string {
  const absolute = resolvePath(hostPath);
  const candidates = [...mounts].sort(
    (a, b) => resolvePath(b.hostPath).length - resolvePath(a.hostPath).length,
  );
  for (const mount of candidates) {
    const base = resolvePath(mount.hostPath);
    if (absolute === base) return mount.containerPath;
    if (absolute.startsWith(`${base}/`)) return `${mount.containerPath}${absolute.slice(base.length)}`;
  }
  throw new Error(`PocketJS ps3: ${absolute} is outside every container mount`);
}

export async function runPs3Container(
  script: string,
  mounts: readonly Mount[],
  workingDirectory: string,
  environment: Readonly<Record<string, string>>,
  label: string,
  image = PS3_CONTAINER_IMAGE,
  execute?: (command: readonly string[], options: { cwd: string }) => Promise<void>,
): Promise<void> {
  const command = ["docker", "run", "--rm"];
  for (const mount of mounts) command.push("-v", `${resolvePath(mount.hostPath)}:${mount.containerPath}`);
  command.push("-w", workingDirectory);
  for (const [key, value] of Object.entries(environment)) command.push("-e", `${key}=${value}`);
  command.push(image, "sh", "-c", `set -euo pipefail\n${script}`);
  if (execute) {
    await execute(command, { cwd: repository });
    return;
  }
  const child = Bun.spawn(command, { cwd: repository, stdout: "inherit", stderr: "inherit" });
  const exitCode = await child.exited;
  if (exitCode !== 0 || child.signalCode) {
    throw new Error(`PocketJS ps3: ${label} failed inside ${image} (exit ${exitCode})`);
  }
}

export async function ensurePs3QuickJs(
  outputDirectory: string,
  imageId: string,
  mounts: readonly Mount[],
  execute?: (command: readonly string[], options: { cwd: string }) => Promise<void>,
): Promise<void> {
  const checkoutRoot = join(repository, ".pocket-build/sources/quickjs-rs");
  ensureQuickJsCheckout("PocketJS ps3", checkoutRoot, PS3_QUICKJS_PIN);
  const checkout = quickJsCheckout(checkoutRoot);

  mkdirSync(outputDirectory, { recursive: true });
  writeFileSync(join(outputDirectory, "fenv.h"), FENV_STUB);
  for (const header of QUICKJS_HEADERS) {
    copyFileSync(join(checkout.source, header), join(outputDirectory, header));
  }

  const stamp = createHash("sha256")
    .update(JSON.stringify({ imageId, pin: PS3_QUICKJS_PIN, flags: QUICKJS_COMPILE_FLAGS }))
    .digest("hex");
  const stampFile = join(outputDirectory, ".stamp");
  const archive = join(outputDirectory, "libquickjs.a");
  if (existsSync(archive) && existsSync(stampFile) && readFileSync(stampFile, "utf8").trim() === stamp) {
    return;
  }

  const sourceDir = containerPathFor(checkout.source, mounts);
  const outDir = containerPathFor(outputDirectory, mounts);
  const shellQuote = (value: string) => `'${value.replace(/'/g, "'\\''")}'`;
  const flags = QUICKJS_COMPILE_FLAGS.map(shellQuote).join(" ");
  const script = [
    ...QUICKJS_SOURCES.map(
      (file) => `ppu-gcc ${flags} -c ${shellQuote(`${sourceDir}/${file}`)} -o ${shellQuote(file.replace(/\.c$/, ".o"))}`,
    ),
    `ppu-ar rcs libquickjs.a ${QUICKJS_SOURCES.map((f) => f.replace(/\.c$/, ".o")).join(" ")}`,
  ].join("\n");

  await runPs3Container(script, mounts, outDir, {}, "QuickJS build", PS3_CONTAINER_IMAGE, execute);
  writeFileSync(stampFile, `${stamp}\n`);
}
