// Native build and packaging tool for ipad2-ios9 (UIKit/GLES 1.1 + Rust core + QuickJS).
//
//   bun --no-env-file tools/ipad2-ios9.ts plan  [options]   any OS: admits the .pkb bundle and writes the command plan.
//   bun --no-env-file tools/ipad2-ios9.ts build [options]   macOS only: compiles, links, verifies Mach-O, ad-hoc signs, packs .ipa.
//
// Options:
//   --upstream <dir>     pocketjs checkout (defaults to repo root)
//   --sdk <dir>          path to iPhoneOS9.3.sdk (required for build)
//   --quickjs <dir>      pocket-nexus/quickjs-rs checkout at ba5bdd0d (required for build)
//   --cargo-home <dir>   CARGO_HOME with pre-fetched crates (defaults to $OUT/cargo-home)
//   --offline            pass --offline to cargo
//   --bundle <file>      compiled .pkb bundle (pocket compile --config apps/ipad2-ios9-hello/pocket.host.config.ts --target ipad2-ios9-dev);
//                        defaults to apps/ipad2-ios9-hello/dist/ipad2-ios9-hello-main.pkb
//   --out <dir>          defaults to dist/ipad2-ios9
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync, readdirSync, cpSync, rmSync, realpathSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { parseTbd, resolveSymbols, missingReexports, type TbdDocument } from "./ipad2-ios9/tbd.ts";
import { checkExecutable, checkOtoolL, checkCodesignDv, compareBeforeAndAfterSigning } from "./ipad2-ios9/macho.ts";
import { prepareApp, readApp, checkSignedApp, packIpa, expectations, type LinkDecisions, type PackagedIpa } from "./ipad2-ios9/package.ts";
import { checkCodesignDvBundle } from "./ipad2-ios9/codesign.ts";
import { validateSdkManifest, REQUIRED_SYSROOT, HOST_SYMBOLS } from "../hosts/ipad2-ios9-dev/manifest.ts";
import { PROFILE_ID, appBundlePath } from "../hosts/ipad2-ios9-dev/contract.ts";

export const ROOT = resolve(import.meta.dir, "..");
export const IDENTITY = {
  id: "dev.local.ipad2-hello",
  title: "iPad 2 Hello",
  version: "0.1.0",
  executable: "PocketJSHello",
};
export const TOOLCHAIN = resolve(ROOT, "hosts/ipad2-ios9-dev/toolchain.json");
export const PROFILE = resolve(ROOT, "hosts/ipad2-ios9-dev/pocket.host.json");
export const HOST_DIR = resolve(ROOT, "programs/ipad2-ios9");

export interface Options {
  upstream: string;
  sdk: string;
  quickjs: string;
  cargoHome: string;
  offline: boolean;
  bundle: string;
  out: string;
}

export function parseOptions(argv: readonly string[]): Options {
  const val = (flag: string) => {
    const i = argv.indexOf(flag);
    if (i < 0) return undefined;
    const v = argv[i + 1];
    if (!v || v.startsWith("--")) throw new Error(`${flag} requires a value`);
    return v;
  };
  if (argv.some((a) => a === "--pocket" || a.startsWith("--pocket="))) {
    throw new Error("--pocket was removed; pass the compiled application with --bundle FILE (pocket compile writes a .pkb bundle)");
  }
  const out = resolve(val("--out") ?? join(ROOT, "dist/ipad2-ios9"));
  return {
    upstream: resolve(val("--upstream") ?? ROOT),
    sdk: val("--sdk") ? resolve(val("--sdk")!) : "",
    quickjs: val("--quickjs") ? resolve(val("--quickjs")!) : "",
    cargoHome: resolve(val("--cargo-home") ?? join(out, "cargo-home")),
    offline: argv.includes("--offline"),
    bundle: resolve(val("--bundle") ?? join(ROOT, "apps/ipad2-ios9-hello/dist/ipad2-ios9-hello-main.pkb")),
    out,
  };
}

const sha256 = (b: Uint8Array | string) => createHash("sha256").update(b).digest("hex");

export function linkDecisions(toolchain: any): LinkDecisions {
  const c = toolchain.compiler;
  return {
    pie: c.pie,
    entry: c.entry,
    versionMin: c.minimumVersion,
    sdk: c.sdkVersion,
    libgccS: c.libgccS.link,
  };
}

export interface BuildStep {
  id: string;
  note: string;
  cmd: string[];
  cwd?: string;
  env?: Record<string, string>;
  optional?: boolean;
}

export const PLAN_VARS = [
  "$UPSTREAM", "$HOST", "$SDK", "$MACOS_SDK", "$QUICKJS", "$OUT",
  "$CLANG", "$LD", "$CARGO", "$RUSTC", "$CARGO_HOME", "$BUILD_ID",
] as const;

export function buildCommandPlan(
  toolchain: any,
  input: { features: Record<string, boolean>; hostAbi: number; offline: boolean }
): BuildStep[] {
  const c = toolchain.compiler;
  const d = linkDecisions(toolchain);
  const common = [
    "-target", c.target, `-miphoneos-version-min=${c.minimumVersion}`,
    "-march=armv7", "-Os", "-fno-stack-protector", "-fno-builtin", "-fno-common",
    "-fwrapv", "-funsigned-char", "-U_FORTIFY_SOURCE", "-D_FORTIFY_SOURCE=0",
    "-isysroot", "$MACOS_SDK",
  ];
  const warnings = ["-Wall", "-Wextra", "-Werror", "-Wno-incompatible-sysroot"];
  const N = "$OUT/native";
  const cc = (id: string, src: string, out: string, extra: string[], note: string): BuildStep => ({
    id,
    note,
    cmd: ["$CLANG", ...common, ...extra, "-c", src, "-o", out],
  });

  const steps: BuildStep[] = [];
  const qjsC = "$QUICKJS/libquickjs-sys/embed/quickjs";
  const quickjs = ["quickjs", "cutils", "dtoa", "libregexp", "libunicode"];
  for (const q of quickjs) {
    steps.push(cc(`quickjs-${q}`, `${qjsC}/${q}.c`, `${N}/quickjs-${q}.o`, ["-I", qjsC, `-DCONFIG_VERSION="${c.quickJsVersion}"`], "QuickJS embed"));
  }

  const rustSpec = "$UPSTREAM/tools/build/toolchains/ios/armv7-apple-ios.json";
  steps.push({
    id: "rust-core",
    note: "Rust runtime core for armv7-apple-ios with GLES 1.1",
    cwd: "$UPSTREAM/programs/native/runtime",
    env: {
      RUSTC: "$RUSTC",
      CARGO_HOME: "$CARGO_HOME",
      CARGO_TARGET_DIR: "$OUT/rust-target",
      CARGO_PROFILE_RELEASE_LTO: "true",
      CARGO_PROFILE_RELEASE_PANIC: "abort",
      IPHONEOS_DEPLOYMENT_TARGET: c.minimumVersion,
    },
    cmd: [
      "$CARGO", "build", "--release", "--locked", ...(input.offline ? ["--offline"] : []),
      "--manifest-path", "$UPSTREAM/programs/native/runtime/Cargo.toml",
      "--no-default-features", "--features", "gles1,standalone-extension-provider",
      "--target", rustSpec,
      "-Z", "json-target-spec", "-Z", "build-std=core,alloc,compiler_builtins", "-Z", "build-std-features=compiler-builtins-mem",
    ],
  });

  const offload = ["-DPOCKET_OFFLOAD_POSIX", "-I", "$UPSTREAM/platforms/linux/offload", "-I", "$UPSTREAM/engine/modules/offload/include"];
  steps.push(cc("offload", "$UPSTREAM/platforms/linux/offload/offload_posix.c", `${N}/offload_posix.o`, [...warnings, ...offload], "POSIX offload"));
  steps.push(cc("qjs-program", "$UPSTREAM/programs/native/quickjs/pocket_qjs_program.c", `${N}/pocket_qjs_program.o`, [
    ...warnings, "-include", `${N}/pocket_host_profile.h`,
    ...(input.features["ui.physics"] ? ["-DPOCKET_PHYSICS"] : []), ...offload,
    `-DPOCKETJS_TARGET_ID="${PROFILE_ID}"`, `-DPOCKETJS_HOST_ABI=${input.hostAbi}`, "-DPOCKET_RASTER_DENSITY=1",
    "-I", "$UPSTREAM/programs/native/runtime/include", "-I", "$UPSTREAM/engine/guest-quickjs/include",
    "-I", "$UPSTREAM/contracts/generated", "-isystem", qjsC,
  ], "Shared QuickJS host program"));
  steps.push(cc("guest-adapter", "$UPSTREAM/engine/guest-quickjs/src/guest.c", `${N}/pocket_guest_quickjs.o`, [
    ...warnings, "-DPOCKET_QJS_BELLARD", "-I", "$UPSTREAM/engine/guest-quickjs/include",
    "-I", "$UPSTREAM/contracts/generated", "-isystem", qjsC,
  ], "Guest QuickJS adapter"));
  steps.push(cc("libc", "$UPSTREAM/programs/ipodtouch4/libc.c", `${N}/libc.o`, warnings, "clock_gettime polyfill for pre-iOS 10"));
  if (c.crtGlobals.link) steps.push(cc("crt-globals", "$UPSTREAM/programs/ipodtouch4/crt_globals.c", `${N}/crt_globals.o`, warnings, "CRT globals"));

  steps.push(cc("runtime", "$HOST/runtime.c", `${N}/runtime.o`, [
    ...warnings, "-include", `${N}/pocket_host_profile.h`, `-DPOCKETJS_TARGET_ID="${PROFILE_ID}"`, `-DPOCKETJS_HOST_ABI=${input.hostAbi}`,
    '-DPOCKET_BUILD_ID="$BUILD_ID"', "-DPOCKET_KEEP_AWAKE", "-DPOCKET_LOGICAL_WIDTH=1024", "-DPOCKET_LOGICAL_HEIGHT=768", "-DPOCKET_RASTER_DENSITY=1",
    "-I", "$UPSTREAM/programs/ipodtouch4", "-I", "$UPSTREAM/programs/native/quickjs", "-I", "$UPSTREAM/programs/native/runtime/include",
    "-I", "$UPSTREAM/contracts/generated", "-isystem", qjsC, "-Wno-cast-function-type-mismatch",
  ], "iPad 2 iOS 9.3.5 UIKit/GLES1 host"));

  const objects = [
    `${N}/runtime.o`, `${N}/pocket_qjs_program.o`, `${N}/pocket_guest_quickjs.o`, `${N}/offload_posix.o`, `${N}/libc.o`,
    ...(c.crtGlobals.link ? [`${N}/crt_globals.o`] : []),
  ];
  const rustLib = "$OUT/rust-target/armv7-apple-ios/release/libpocket_native_program.a";
  const qobjs = quickjs.map((q) => `${N}/quickjs-${q}.o`);
  const exe = `${N}/sign/${IDENTITY.executable}`;

  steps.push({ id: "nm-undefined", note: "Undefined symbols across objects", cmd: ["xcrun", "nm-classic", "-u", "-j", ...objects, ...qobjs, rustLib] });
  steps.push({ id: "nm-defined", note: "Defined global symbols", cmd: ["xcrun", "nm-classic", "-g", "-U", "-j", ...objects, ...qobjs, rustLib] });
  steps.push({
    id: "link",
    note: "Link with ld-classic against iPhoneOS9.3.sdk only (-Z removes host search paths)",
    cmd: [
      "$LD", "-v", "-t", "-arch", "armv7", "-platform_version", ...c.platformVersion,
      "-Z", "-syslibroot", "$SDK", "-L$SDK/usr/lib", "-F$SDK/System/Library/Frameworks",
      d.pie ? "-pie" : "-no_pie", "-no_function_starts", "-no_data_in_code_info", "-no_source_version",
      "-no_compact_unwind", "-no_adhoc_codesign", "-no_encryption",
      "-map", `${N}/link.map`, "-o", exe, ...objects, "-force_load", rustLib, ...qobjs,
      "-sectcreate", "__DATA", "__pocket_js", `${N}/app.js.bin`,
      "-sectcreate", "__DATA", "__pocket_pak", `${N}/app.pak`,
      "-framework", "UIKit", "-framework", "Foundation", "-framework", "CoreGraphics", "-framework", "OpenGLES",
      "-lobjc", "-lSystem", ...(d.libgccS ? ["-lgcc_s.1"] : []),
    ],
  });
  steps.push({ id: "otool-unsigned", note: "Verify unsigned Mach-O load commands", cmd: ["xcrun", "otool-classic", "-l", exe] });
  steps.push({ id: "sign", note: "Ad-hoc sign standalone executable", cmd: ["codesign", "--force", "--sign", "-", "--timestamp=none", exe] });
  steps.push({ id: "codesign-verify", note: "Verify executable signature", cmd: ["codesign", "--verify", "--strict", "--verbose=2", exe] });
  steps.push({ id: "codesign-display", note: "Inspect executable signature metadata", cmd: ["codesign", "-d", "--verbose=4", exe] });
  steps.push({ id: "otool-signed", note: "Verify signed Mach-O load commands", cmd: ["xcrun", "otool-classic", "-l", exe] });
  steps.push({ id: "boot-check", note: "Verify __DATA,__pocket_js and __pocket_pak via boot_sections.h", cmd: ["$OUT/boot_check", exe, `${N}/app.js.bin`, `${N}/app.pak`] });

  const app = `$OUT/package/${IDENTITY.executable}.app`;
  const extractedApp = `$OUT/ipa-extracted/${appBundlePath(IDENTITY)}`;
  steps.push({ id: "sign-bundle", note: "Ad-hoc sign .app bundle (seals Info.plist and _CodeSignature/CodeResources)", cmd: ["codesign", "--force", "--sign", "-", "--timestamp=none", app] });
  steps.push({ id: "codesign-verify-bundle", note: "Verify .app bundle signature", cmd: ["codesign", "--verify", "--strict", "--verbose=2", app] });
  steps.push({ id: "codesign-display-bundle", note: "Inspect .app bundle signature metadata", cmd: ["codesign", "-d", "--verbose=4", app] });
  steps.push({ id: "ipa-extract", note: "Extract .ipa with ditto to verify archive integrity", cmd: ["ditto", "-x", "-k", `$OUT/package/${IDENTITY.executable}.ipa`, "$OUT/ipa-extracted"] });
  steps.push({ id: "codesign-verify-ipa", note: "Verify extracted .app bundle signature", cmd: ["codesign", "--verify", "--strict", "--verbose=2", extractedApp] });

  const rt = steps.find((s) => s.id === "runtime")!;
  const cIdx = rt.cmd.indexOf("-c");
  steps.unshift(
    { id: "runtime-syntax", note: "Early syntax check for host.c + runtime.c + boot_sections.h", cmd: [...rt.cmd.slice(0, cIdx), "-fsyntax-only", rt.cmd[cIdx + 1]!] },
    { id: "boot-check-compile", note: "Compile host-side Mach-O section checker", cmd: ["xcrun", "clang", "-std=c11", "-Wall", "-Wextra", "-Werror", "-O1", "$HOST/tests/boot_check.c", "-o", "$OUT/boot_check"] }
  );
  return steps;
}

export function substituteVars(text: string, vars: Record<string, string>): string {
  return text.replace(/\$[A-Z_]+/g, (v) => (v in vars ? vars[v]! : v));
}

export function planAsShellText(steps: BuildStep[]): string {
  const q = (a: string) => (/^[A-Za-z0-9_./=:,+@%-]+$/.test(a) ? a : `'${a.replace(/'/g, "'\\''")}'`);
  return steps
    .map((p) => {
      const env = Object.entries(p.env ?? {})
        .map(([k, v]) => `${k}=${q(v)}`)
        .join(" ");
      return `# ${p.id}: ${p.note}\n${p.cwd ? `(cd ${q(p.cwd)} && ` : ""}${env ? env + " " : ""}${p.cmd.map(q).join(" ")}${p.cwd ? ")" : ""}\n`;
    })
    .join("\n");
}

export async function prepareInputs(o: Options) {
  const { readPocketProfile, hashPocketProfile } = await import(join(o.upstream, "framework/src/profile.ts"));
  const { prepareCompiledApplication, applicationBundle } = await import(join(o.upstream, "tools/build/programs/application.ts"));
  const { extractHostBuildInputs } = await import(join(o.upstream, "framework/compiler/host-build-inputs.ts"));
  const { planProfileDocument } = await import(join(o.upstream, "framework/compiler/plan.ts"));
  const { writeHostProfileHeader } = await import(join(o.upstream, "tools/host-profile.ts"));
  const { POCKET_BINDING_GENERATION } = await import(join(o.upstream, "contracts/spec/binding-generation.ts"));

  const profile = readPocketProfile(PROFILE);
  const profileHash = hashPocketProfile(profile);
  // The admitted .pkb bundle: its plan, guest JavaScript and asset pack.
  const app = prepareCompiledApplication(profile, ["--bundle", o.bundle], o.out);
  applicationBundle(app, PROFILE_ID);
  const inputs = extractHostBuildInputs(app.plan, { expectedTarget: PROFILE_ID, expectedProfileHash: profileHash });
  const v = inputs.viewport;
  if (v.logical[0] !== 1024 || v.logical[1] !== 768 || v.rasterDensity !== 1) {
    throw new Error(`plan viewport ${v.logical.join("x")} @${v.rasterDensity}; expected 1024x768 @1`);
  }
  const native = join(o.out, "native");
  mkdirSync(native, { recursive: true });
  const header = writeHostProfileHeader(native, planProfileDocument(inputs.profile));
  const js = readFileSync(app.jsPath);
  writeFileSync(join(native, "app.js.bin"), Buffer.concat([js, Buffer.from([0])]));
  cpSync(app.pakPath, join(native, "app.pak"));
  return { app, inputs, header, hostAbi: POCKET_BINDING_GENERATION as number, features: app.plan.features as Record<string, boolean>, profileHash };
}

const INSTALL_NAMES: Record<string, string> = {
  "usr/lib/libSystem.tbd": "/usr/lib/libSystem.B.dylib",
  "usr/lib/libobjc.tbd": "/usr/lib/libobjc.A.dylib",
  "usr/lib/libgcc_s.1.tbd": "/usr/lib/libgcc_s.1.dylib",
  "System/Library/Frameworks/UIKit.framework/UIKit.tbd": "/System/Library/Frameworks/UIKit.framework/UIKit",
  "System/Library/Frameworks/Foundation.framework/Foundation.tbd": "/System/Library/Frameworks/Foundation.framework/Foundation",
  "System/Library/Frameworks/CoreGraphics.framework/CoreGraphics.tbd": "/System/Library/Frameworks/CoreGraphics.framework/CoreGraphics",
  "System/Library/Frameworks/OpenGLES.framework/OpenGLES.tbd": "/System/Library/Frameworks/OpenGLES.framework/OpenGLES",
};

function sdkDocuments(sdk: string): TbdDocument[] {
  const docs: TbdDocument[] = [];
  for (const r of REQUIRED_SYSROOT) docs.push(...parseTbd(readFileSync(join(sdk, r), "utf8")));
  const sysDir = join(sdk, "usr/lib/system");
  if (existsSync(sysDir)) {
    for (const n of readdirSync(sysDir).filter((x) => x.endsWith(".tbd")).sort()) {
      docs.push(...parseTbd(readFileSync(join(sysDir, n), "utf8")));
    }
  }
  return docs;
}

function runCmd(cmd: string[], opts: { cwd?: string; env?: Record<string, string> } = {}): { stdout: string; stderr: string } {
  const r = Bun.spawnSync(cmd, { cwd: opts.cwd, env: { ...process.env, ...opts.env }, stdout: "pipe", stderr: "pipe" });
  const stderr = r.stderr.toString();
  if (stderr.trim()) console.error(stderr.trimEnd());
  if (!r.success) throw new Error(`command failed (${r.exitCode}): ${cmd.join(" ")}`);
  return { stdout: r.stdout.toString(), stderr };
}

async function runPlan(o: Options) {
  const tc = JSON.parse(readFileSync(TOOLCHAIN, "utf8"));
  const v = validateSdkManifest(tc);
  if (v.errors.length) throw new Error(`invalid toolchain.json:\n- ${v.errors.join("\n- ")}`);
  const e = await prepareInputs(o);
  const steps = buildCommandPlan(tc, { features: e.features, hostAbi: e.hostAbi, offline: o.offline });
  writeFileSync(join(o.out, "plan-commands.sh"), `# ipad2-ios9 build plan\n# Variables: ${PLAN_VARS.join(" ")}\n\n${planAsShellText(steps)}`);
  const summary = {
    bundleSha256: sha256(readFileSync(o.bundle)),
    planSha256: sha256(readFileSync(e.app.planPath)),
    jsBinSha256: sha256(readFileSync(join(o.out, "native/app.js.bin"))),
    pakSha256: sha256(readFileSync(join(o.out, "native/app.pak"))),
    profileHeaderSha256: sha256(readFileSync(e.header)),
    profileHash: e.profileHash,
    hostAbi: e.hostAbi,
    features: e.features,
  };
  writeFileSync(join(o.out, "inputs.json"), JSON.stringify(summary, null, 2) + "\n");
  console.log(JSON.stringify(summary, null, 2));
}

async function runBuild(o: Options) {
  if (process.platform !== "darwin") throw new Error("build requires macOS (xcrun, ld-classic, codesign)");
  if (!o.sdk || !o.quickjs) throw new Error("build requires --sdk and --quickjs");
  const tc = JSON.parse(readFileSync(TOOLCHAIN, "utf8"));
  const v = validateSdkManifest(tc);
  if (v.errors.length) throw new Error(`invalid toolchain.json:\n- ${v.errors.join("\n- ")}`);

  const sdkSettings = readFileSync(join(o.sdk, "SDKSettings.plist"));
  if (sha256(sdkSettings) !== tc.sdk.sdkSettingsSha256) throw new Error("SDKSettings.plist SHA-256 mismatch");
  for (const r of REQUIRED_SYSROOT) {
    if (sha256(readFileSync(join(o.sdk, r))) !== tc.compiler.sysrootFiles[r].sha256) throw new Error(`${r} SHA-256 mismatch`);
  }
  const qjsRev = runCmd(["git", "-C", o.quickjs, "rev-parse", "HEAD"]).stdout.trim();
  if (qjsRev !== tc.compiler.quickJsRevision) throw new Error(`quickjs-rs at ${qjsRev}; expected ${tc.compiler.quickJsRevision}`);

  const docs = sdkDocuments(o.sdk);
  const linkedLibs = Object.values(INSTALL_NAMES).filter((n) => tc.compiler.libgccS.link || !n.includes("libgcc"));
  rmSync(join(o.out, "native"), { recursive: true, force: true });
  const e = await prepareInputs(o);
  mkdirSync(join(o.out, "native/sign"), { recursive: true });

  const idInputs = [
    TOOLCHAIN, join(HOST_DIR, "host.c"), join(HOST_DIR, "runtime.c"), join(HOST_DIR, "boot_sections.h"),
    import.meta.path, e.app.planPath, join(o.out, "native/app.js.bin"), join(o.out, "native/app.pak"), e.header,
  ];
  const h = createHash("sha256");
  for (const p of idInputs) {
    const b = readFileSync(p);
    h.update(`${relative(ROOT, p).replace(/\\/g, "/")}:${b.length}:`);
    h.update(b);
  }
  const buildId = h.digest("hex").slice(0, 32);

  const rustup = Bun.which("rustup");
  if (!rustup) throw new Error("rustup not found");
  const vars: Record<string, string> = {
    $UPSTREAM: o.upstream,
    $HOST: HOST_DIR,
    $SDK: o.sdk,
    $QUICKJS: o.quickjs,
    $OUT: o.out,
    $CARGO_HOME: o.cargoHome,
    $BUILD_ID: buildId,
    $MACOS_SDK: runCmd(["xcrun", "--sdk", "macosx", "--show-sdk-path"]).stdout.trim(),
    $CLANG: runCmd(["xcrun", "--find", "clang"]).stdout.trim(),
    $LD: runCmd(["xcrun", "--find", "ld-classic"]).stdout.trim(),
    $CARGO: runCmd([rustup, "which", "--toolchain", tc.compiler.rustToolchain, "cargo"]).stdout.trim(),
    $RUSTC: runCmd([rustup, "which", "--toolchain", tc.compiler.rustToolchain, "rustc"]).stdout.trim(),
  };

  const steps = buildCommandPlan(tc, { features: e.features, hostAbi: e.hostAbi, offline: o.offline });
  const dec = linkDecisions(tc);
  const exe = join(o.out, "native/sign", IDENTITY.executable);
  const dirPackage = join(o.out, "package");
  const app = join(dirPackage, `${IDENTITY.executable}.app`);
  const extracted = join(o.out, "ipa-extracted");
  let unsignedBytes: Uint8Array | null = null;
  let packaged: PackagedIpa | null = null;
  const outputs: Record<string, string> = {};
  const stderrs: Record<string, string> = {};
  const fail = (title: string, errs: string[]) => {
    if (errs.length) throw new Error(`${title}:\n- ${errs.join("\n- ")}`);
  };

  for (const p of steps) {
    console.log(`== ${p.id}`);
    if (p.id === "sign-bundle") {
      rmSync(dirPackage, { recursive: true, force: true });
      prepareApp({ executable: exe, bundle: o.bundle, output: dirPackage, identity: IDENTITY, decisions: dec, buildId, hostAbi: e.hostAbi });
    }
    if (p.id === "ipa-extract") rmSync(extracted, { recursive: true, force: true });
    if (p.id === "link") {
      const def = new Set(outputs["nm-defined"]!.split(/\r?\n/).map((l) => l.trim()).filter(Boolean));
      const undef = outputs["nm-undefined"]!.split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.endsWith(":") && !def.has(l));
      const resolved = resolveSymbols(undef, linkedLibs, docs);
      const unresolved = [...resolved.entries()].filter(([, lib]) => !lib).map(([s]) => s);
      const hostMissing = Object.values(HOST_SYMBOLS.link).flat().filter((s) => !undef.includes(s) && !def.has(s));
      const reexports = missingReexports(linkedLibs, docs);
      writeFileSync(join(o.out, "symbol-report.json"), JSON.stringify({ external: undef.length, unresolved, hostMissing, reexports }, null, 2) + "\n");
    }

    const cmd = p.cmd.map((a) => substituteVars(a, vars));
    const env = p.env && Object.fromEntries(Object.entries(p.env).map(([k, x]) => [k, substituteVars(x, vars)]));
    const res = runCmd(cmd, { cwd: p.cwd && substituteVars(p.cwd, vars), env });
    outputs[p.id] = res.stdout;
    stderrs[p.id] = res.stderr;

    if (p.id === "otool-unsigned") {
      unsignedBytes = new Uint8Array(readFileSync(exe));
      fail("unsigned executable out of contract", [
        ...checkExecutable(unsignedBytes, expectations(dec, false)),
        ...checkOtoolL(outputs[p.id]!, { versionMin: dec.versionMin, sdk: dec.sdk, entry: dec.entry, signed: false }),
      ]);
    }
    if (p.id === "codesign-display") {
      fail("codesign -d mismatch", checkCodesignDv(stderrs[p.id]! + "\n" + outputs[p.id]!, { versionMin: dec.versionMin, sdk: dec.sdk }));
    }
    if (p.id === "otool-signed") {
      const signedBytes = new Uint8Array(readFileSync(exe));
      fail("signed executable out of contract", [
        ...checkExecutable(signedBytes, expectations(dec, true)),
        ...checkOtoolL(outputs[p.id]!, { versionMin: dec.versionMin, sdk: dec.sdk, entry: dec.entry, signed: true }),
        ...compareBeforeAndAfterSigning(unsignedBytes!, signedBytes),
      ]);
    }
    if (p.id === "codesign-display-bundle") {
      const dv = stderrs[p.id]! + "\n" + outputs[p.id]!;
      fail("bundle codesign -d mismatch", checkCodesignDvBundle(dv, { identifier: IDENTITY.id }));
      const files = readApp(app);
      fail("signed .app verification failed", [
        ...checkSignedApp(files, IDENTITY, dec),
        ...compareBeforeAndAfterSigning(unsignedBytes!, files.get(IDENTITY.executable)!),
      ]);
      packaged = packIpa({ app, output: dirPackage, identity: IDENTITY, decisions: dec });
    }
    if (p.id === "ipa-extract") {
      const fromIpa = readApp(join(extracted, appBundlePath(IDENTITY)));
      fail("extracted .ipa bundle failed verification", checkSignedApp(fromIpa, IDENTITY, dec));
    }
  }

  if (!packaged) throw new Error("build did not produce an .ipa");
  const summary = {
    buildId,
    bundleSha256: sha256(readFileSync(o.bundle)),
    executableSha256: packaged.executableSha256,
    codeResourcesSha256: packaged.codeResourcesSha256,
    ipa: relative(o.out, packaged.ipa),
    ipaSha256: packaged.ipaSha256,
  };
  writeFileSync(join(o.out, "summary.json"), JSON.stringify(summary, null, 2) + "\n");
  console.log(JSON.stringify(summary, null, 2));
}

if (import.meta.main) {
  const [cmd, ...rest] = Bun.argv.slice(2);
  try {
    const opts = parseOptions(rest);
    mkdirSync(opts.out, { recursive: true });
    if (cmd === "plan") await runPlan(opts);
    else if (cmd === "build") await runBuild(opts);
    else throw new Error("usage: tools/ipad2-ios9.ts plan|build [options]");
  } catch (err) {
    console.error((err as Error).message);
    process.exit(1);
  }
}
