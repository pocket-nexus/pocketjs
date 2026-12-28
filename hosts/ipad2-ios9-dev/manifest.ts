// Validator for the iOS 9.3 SDK / iOS 9.3.5 target toolchain manifest and deterministic TAPI stub generator.
// Rejects placeholder hashes, empty-file hashes, and hashes copied from the iOS 6 profile.
import { DEVICES, TARGET_IOS } from "./contract.ts";

export const REQUIRED_SYSROOT = [
  "usr/lib/libSystem.tbd",
  "usr/lib/libobjc.tbd",
  "usr/lib/libgcc_s.1.tbd",
  "System/Library/Frameworks/UIKit.framework/UIKit.tbd",
  "System/Library/Frameworks/Foundation.framework/Foundation.tbd",
  "System/Library/Frameworks/CoreGraphics.framework/CoreGraphics.tbd",
  "System/Library/Frameworks/OpenGLES.framework/OpenGLES.tbd",
] as const;

const EMPTY_SHA256 = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";
const HEX64 = /^[0-9a-f]{64}$/;

export function checkHashFormat(h: unknown): string | null {
  if (typeof h !== "string") return "missing (null or non-string)";
  if (!HEX64.test(h)) return "not a lowercase 64-char hex SHA-256";
  if (/^(.)\1{63}$/.test(h) || /^(0123456789abcdef){4}$/.test(h)) return "trivial placeholder hash";
  if (h === EMPTY_SHA256) return "SHA-256 of an empty file";
  return null;
}

export interface Ios6Manifest {
  compiler: { sysrootFiles: Record<string, string> };
  firmware: { sharedCacheLinkIdentitySha256: string };
}

export interface SdkValidationResult {
  errors: string[];
  pending: string[];
  approved: boolean;
}

const parseVersion = (v: unknown): number[] | null =>
  typeof v === "string" && /^\d+(\.\d+){0,2}$/.test(v) ? v.split(".").map(Number) : null;

const compareVersions = (a: number[], b: number[]) => {
  for (let i = 0; i < 3; i++) {
    const d = (a[i] ?? 0) - (b[i] ?? 0);
    if (d) return d;
  }
  return 0;
};

export function validateSdkManifest(m: any, ios6?: Ios6Manifest): SdkValidationResult {
  const errors: string[] = [];
  const pending: string[] = [];
  const ios6Hashes = new Set<string>(
    ios6 ? [...Object.values(ios6.compiler.sysrootFiles), ios6.firmware.sharedCacheLinkIdentitySha256] : []
  );

  const checkHash = (path: string, h: unknown) => {
    const err = checkHashFormat(h);
    if (err) errors.push(`${path}: ${err}`);
    else if (ios6Hashes.has(h as string)) errors.push(`${path}: reuses an iOS 6.1.6 profile hash`);
  };

  if (m?.schemaVersion !== 2) errors.push("schemaVersion must be 2");
  const origin = m?.origin ?? {};
  if (origin.type !== "apple-xcode-sdk") errors.push("origin.type must be apple-xcode-sdk");
  if (origin.xcode !== "7.3.1") errors.push("origin.xcode must be 7.3.1 (provides iPhoneOS9.3.sdk)");
  if (typeof origin.officialDownload !== "string" || !origin.officialDownload.startsWith("https://developer.apple.com/")) {
    errors.push("origin.officialDownload must point to developer.apple.com");
  }
  if (origin.container !== "dmg") errors.push("origin.container must be dmg");
  for (const k of Object.keys(origin)) {
    if (/xip/i.test(k)) errors.push(`origin.${k}: Xcode 7.3.1 ships as DMG, not XIP`);
  }
  if (typeof origin.archive !== "string" || !origin.archive.endsWith(".dmg")) {
    errors.push("origin.archive must name the .dmg file");
  }
  if (!Number.isSafeInteger(origin.archiveBytes) || origin.archiveBytes <= 0) {
    errors.push("origin.archiveBytes must be a positive integer");
  }
  checkHash("origin.archiveSha256", origin.archiveSha256);
  if (origin.redistributed !== false) {
    errors.push("origin.redistributed must be false: Apple SDK files are not redistributed");
  }

  const sdk = m?.sdk ?? {};
  if (sdk.version !== "9.3" || sdk.canonicalName !== "iphoneos9.3") {
    errors.push("sdk must be iphoneos9.3 / 9.3");
  }
  checkHash("sdk.sdkSettingsSha256", sdk.sdkSettingsSha256);

  const target = m?.target ?? {};
  if (target.productVersion !== TARGET_IOS) errors.push(`target.productVersion must be ${TARGET_IOS}`);
  if (sdk.version === target.productVersion) errors.push("sdk.version and target.productVersion must differ");
  if (
    !Array.isArray(target.devices) ||
    target.devices.length === 0 ||
    target.devices.some((d: unknown) => !(DEVICES as readonly unknown[]).includes(d))
  ) {
    errors.push("target.devices must only include iPad2,1-iPad2,4");
  }
  if (m?.firmware !== undefined) errors.push("firmware must not be populated in SDK-only manifest");

  const c = m?.compiler ?? {};
  const min = parseVersion(c.minimumVersion);
  const sdkV = parseVersion(c.sdkVersion);
  const maxD = parseVersion(sdk.maximumDeploymentTarget);
  const tgt = parseVersion(target.productVersion);
  if (!min || !sdkV || !maxD || !tgt) {
    errors.push("compiler.minimumVersion, compiler.sdkVersion, sdk.maximumDeploymentTarget, and target.productVersion must be valid versions");
  } else {
    if (compareVersions(min, sdkV) > 0) errors.push("compiler.minimumVersion cannot exceed sdkVersion");
    if (compareVersions(sdkV, parseVersion(sdk.version) ?? [0]) !== 0) errors.push("compiler.sdkVersion must match sdk.version");
    if (compareVersions(min, maxD) > 0) errors.push("compiler.minimumVersion exceeds MaximumDeploymentTarget");
    if (compareVersions(min, tgt) > 0) errors.push("compiler.minimumVersion exceeds device iOS version (9.3.5)");
  }
  if (c.target !== `armv7-apple-ios${c.minimumVersion}`) errors.push("compiler.target must be armv7-apple-ios<minimumVersion>");
  if (c.linker !== "ld-classic") errors.push("compiler.linker must be ld-classic");
  if (!Array.isArray(c.platformVersion) || c.platformVersion.join(" ") !== `ios ${c.minimumVersion} ${c.sdkVersion}`) {
    errors.push("compiler.platformVersion must be [ios, minimumVersion, sdkVersion]");
  }
  if (typeof c.pie !== "boolean") errors.push("compiler.pie must be boolean");
  if (c.entry !== "LC_MAIN" && c.entry !== "csu-start") errors.push("compiler.entry must be LC_MAIN or csu-start");
  if (typeof c.csu?.required !== "boolean") errors.push("compiler.csu.required must be boolean");
  else if ((c.entry === "LC_MAIN") === c.csu.required) errors.push("compiler.csu.required contradicts compiler.entry");
  if (typeof c.libgccS?.link !== "boolean") errors.push("compiler.libgccS.link must be boolean");
  if (typeof c.crtGlobals?.link !== "boolean") errors.push("compiler.crtGlobals.link must be boolean");
  if (!/^[0-9a-f]{40}$/.test(c.quickJsRevision ?? "")) errors.push("compiler.quickJsRevision must be a 40-char git SHA");

  const sys = c.sysrootFiles ?? {};
  for (const r of REQUIRED_SYSROOT) {
    const f = sys[r];
    if (!f) {
      errors.push(`compiler.sysrootFiles.${r}: missing`);
      continue;
    }
    checkHash(`compiler.sysrootFiles.${r}.sha256`, f.sha256);
    if (!Number.isSafeInteger(f.bytes) || f.bytes <= 0) errors.push(`compiler.sysrootFiles.${r}.bytes: positive integer required`);
    if (!Array.isArray(f.archs) || !f.archs.includes("armv7")) errors.push(`compiler.sysrootFiles.${r}: must declare armv7`);
  }
  for (const r of Object.keys(sys)) {
    if (!(REQUIRED_SYSROOT as readonly string[]).includes(r)) {
      errors.push(`compiler.sysrootFiles: unexpected file ${r}`);
    }
  }
  const allHashes = [origin.archiveSha256, sdk.sdkSettingsSha256, ...REQUIRED_SYSROOT.map((r) => sys[r]?.sha256)];
  if (new Set(allHashes).size !== allHashes.length) errors.push("duplicate hashes across distinct files");

  return { errors, pending, approved: errors.length === 0 && pending.length === 0 };
}

export function generateTbd(installName: string, symbols: Iterable<string>): string {
  const sorted = [...new Set(symbols)].sort();
  return [
    "--- !tapi-tbd",
    "tbd-version: 4",
    "targets: [ armv7-ios ]",
    `install-name: ${JSON.stringify(installName)}`,
    "exports:",
    "  - targets: [ armv7-ios ]",
    `    symbols: [ ${sorted.map((s) => JSON.stringify(s)).join(", ")} ]`,
    "...",
    "",
  ].join("\n");
}

/** Symbols imported or looked up via dlsym by programs/ipad2-ios9/host.c. */
export const HOST_SYMBOLS = {
  link: {
    "/usr/lib/libobjc.A.dylib": [
      "_objc_allocateClassPair",
      "_objc_getClass",
      "_objc_msgSend",
      "_objc_msgSend_stret",
      "_objc_registerClassPair",
      "_object_getClass",
      "_sel_registerName",
      "_class_addMethod",
    ],
    "/System/Library/Frameworks/UIKit.framework/UIKit": ["_UIApplicationMain"],
    "/System/Library/Frameworks/Foundation.framework/Foundation": ["_NSTemporaryDirectory"],
    "/System/Library/Frameworks/CoreGraphics.framework/CoreGraphics": [
      "_CGContextFillRect",
      "_CGContextSelectFont",
      "_CGContextSetRGBFillColor",
      "_CGContextSetTextDrawingMode",
      "_CGContextSetTextMatrix",
      "_CGContextShowTextAtPoint",
    ],
    "/System/Library/Frameworks/OpenGLES.framework/OpenGLES": ["_glReadPixels", "_glFinish"],
    "/usr/lib/libSystem.B.dylib": ["_dlsym", "_gettimeofday", "_malloc", "_free"],
  },
  dlsym: {
    "/System/Library/Frameworks/UIKit.framework/UIKit": ["UIGraphicsGetCurrentContext"],
    "/System/Library/Frameworks/OpenGLES.framework/OpenGLES": [
      "glGenFramebuffersOES",
      "glBindFramebufferOES",
      "glGenRenderbuffersOES",
      "glBindRenderbufferOES",
      "glFramebufferRenderbufferOES",
      "glGetRenderbufferParameterivOES",
      "glCheckFramebufferStatusOES",
      "glDeleteFramebuffersOES",
      "glDeleteRenderbuffersOES",
      "glRenderbufferStorageOES",
    ],
  },
  objcClasses: [
    "UIWindow",
    "UIView",
    "UIViewController",
    "CAEAGLLayer",
    "CALayer",
    "EAGLContext",
    "CADisplayLink",
    "NSRunLoop",
    "NSObject",
    "NSString",
    "NSAutoreleasePool",
    "NSURLSessionConfiguration",
    "NSURLSession",
    "NSOperationQueue",
    "NSURL",
    "NSMutableURLRequest",
    "UIDevice",
  ],
} as const;
