// Contract for the ipad2-ios9-dev host profile: iPad 2 (iPad2,1-2,4), iOS 9.3.5, 1024x768 @1 landscape.
// Specifies plan admission, display geometry, Info.plist generation, and IPA bundle layout.

export const PROFILE_ID = "ipad2-ios9-dev";

/** iPad 2 physical panel is portrait 768x1024 @1; apps run in landscape 1024x768. */
export const DISPLAY = {
  logical: [1024, 768] as const,
  density: 1,
  panel: [768, 1024] as const,
  landscapeStrategy: "portrait-controller-rotated-view" as const,
};

export const DEVICES = ["iPad2,1", "iPad2,2", "iPad2,3", "iPad2,4"] as const;
export const TARGET_IOS = "9.3.5";

export interface MinimalPlan {
  target?: { id?: unknown };
  viewport?: { logical?: unknown; physical?: unknown; rasterDensity?: unknown; presentation?: unknown };
  companions?: unknown;
}

export type AdmissionResult = { ok: true } | { ok: false; reason: string };

/** Admission rules enforced by the native host against the embedded .pkb bundle plan. */
export function admitPlan(plan: MinimalPlan): AdmissionResult {
  if (plan.target?.id !== PROFILE_ID) {
    return { ok: false, reason: `plan targets ${String(plan.target?.id)}, not ${PROFILE_ID}` };
  }
  const v = plan.viewport ?? {};
  const l = Array.isArray(v.logical) ? v.logical : [];
  if (l[0] !== DISPLAY.logical[0] || l[1] !== DISPLAY.logical[1] || v.rasterDensity !== DISPLAY.density) {
    return { ok: false, reason: `plan requests ${l.join("x")} @${String(v.rasterDensity)}; panel requires 1024x768 @1` };
  }
  if (v.presentation !== "native") {
    return { ok: false, reason: "presentation must be native" };
  }
  if (Array.isArray(plan.companions) && plan.companions.length > 0) {
    return { ok: false, reason: "plan requires companion services not provided by this runtime" };
  }
  return { ok: true };
}

export function expectedDrawable(): { width: number; height: number } {
  return { width: DISPLAY.logical[0] * DISPLAY.density, height: DISPLAY.logical[1] * DISPLAY.density };
}

export function viewTransform(): {
  window: [number, number];
  view: [number, number];
  affine: [number, number, number, number, number, number];
} {
  return { window: [768, 1024], view: [1024, 768], affine: [0, 1, -1, 0, 0, 0] };
}

const xml = (t: string) =>
  t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

export interface AppIdentity {
  readonly id: string;
  readonly title: string;
  readonly version: string;
  readonly executable: string;
}

/** Non-Retina iPad icons for iOS 7+ (76 px) and legacy SpringBoard (72 px). */
export const ICONS = [
  { file: "Icon-76.png", px: 76 },
  { file: "Icon-72.png", px: 72 },
] as const;

export const LAUNCH_IMAGE = { file: "Default-Portrait~ipad.png", width: 768, height: 1024 } as const;

/** Deterministic Info.plist for iOS 9 iPad targets (UIDeviceFamily 2, MinimumOSVersion 9.0). */
export function infoPlist(f: AppIdentity): string {
  if (!/^[A-Za-z0-9.-]+$/.test(f.id)) throw new Error("invalid bundle id");
  if (!/^[A-Za-z0-9_]+$/.test(f.executable)) throw new Error("invalid executable name");
  const s = (k: string, v: string) => `  <key>${k}</key>\n  <string>${xml(v)}</string>\n`;
  const arr = (k: string, vs: readonly string[]) =>
    `  <key>${k}</key>\n  <array>\n${vs.map((v) => `    <string>${xml(v)}</string>\n`).join("")}  </array>\n`;
  const yes = (k: string) => `  <key>${k}</key>\n  <true/>\n`;
  const no = (k: string) => `  <key>${k}</key>\n  <false/>\n`;
  const version = /^\d+(?:\.\d+){0,2}/.exec(f.version.trim())?.[0] ?? "0";
  const portrait = ["UIInterfaceOrientationPortrait"];
  const body =
    s("CFBundleDevelopmentRegion", "en") +
    s("CFBundleDisplayName", f.title) +
    s("CFBundleExecutable", f.executable) +
    s("CFBundleIdentifier", f.id) +
    `  <key>CFBundleIcons~ipad</key>\n  <dict>\n    <key>CFBundlePrimaryIcon</key>\n    <dict>\n      <key>CFBundleIconFiles</key>\n      <array>\n${ICONS.map((i) => `        <string>${i.file}</string>\n`).join("")}      </array>\n      <key>UIPrerenderedIcon</key>\n      <true/>\n    </dict>\n  </dict>\n` +
    s("CFBundleInfoDictionaryVersion", "6.0") +
    s("CFBundleName", f.title) +
    s("CFBundlePackageType", "APPL") +
    s("CFBundleShortVersionString", version) +
    s("CFBundleSignature", "????") +
    arr("CFBundleSupportedPlatforms", ["iPhoneOS"]) +
    s("CFBundleVersion", version) +
    yes("LSRequiresIPhoneOS") +
    s("MinimumOSVersion", "9.0") +
    `  <key>UIDeviceFamily</key>\n  <array>\n    <integer>2</integer>\n  </array>\n` +
    `  <key>UILaunchImages~ipad</key>\n  <array>\n    <dict>\n      <key>UILaunchImageMinimumOSVersion</key>\n      <string>7.0</string>\n      <key>UILaunchImageName</key>\n      <string>Default-Portrait</string>\n      <key>UILaunchImageOrientation</key>\n      <string>Portrait</string>\n      <key>UILaunchImageSize</key>\n      <string>{768, 1024}</string>\n    </dict>\n  </array>\n` +
    yes("UIRequiresFullScreen") +
    yes("UIStatusBarHidden") +
    arr("UISupportedInterfaceOrientations", portrait) +
    arr("UISupportedInterfaceOrientations~ipad", portrait) +
    no("UIViewControllerBasedStatusBarAppearance");
  return (
    '<?xml version="1.0" encoding="UTF-8"?>\n' +
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n' +
    `<plist version="1.0">\n<dict>\n${body}</dict>\n</plist>\n`
  );
}

export function appBundlePath(f: AppIdentity): string {
  return `Payload/${f.executable}.app`;
}

export const CODE_RESOURCES = "_CodeSignature/CodeResources";

export function unsignedAppFiles(f: AppIdentity): string[] {
  const root = appBundlePath(f);
  return [
    f.executable,
    "Info.plist",
    "PkgInfo",
    ...ICONS.map((i) => i.file),
    LAUNCH_IMAGE.file,
    "app.pkb",
    "build-receipt.json",
  ]
    .map((n) => `${root}/${n}`)
    .sort();
}

export function expectedIpaFiles(f: AppIdentity): string[] {
  const root = appBundlePath(f);
  return [...unsignedAppFiles(f), `${root}/${CODE_RESOURCES}`].sort();
}

export function checkIpaLayout(entries: readonly string[], f: AppIdentity): string[] {
  const errors: string[] = [];
  const expected = expectedIpaFiles(f);
  const actual = entries.filter((r) => !r.endsWith("/")).sort();
  for (const e of expected) if (!actual.includes(e)) errors.push(`missing ${e}`);
  for (const r of actual) if (!expected.includes(r)) errors.push(`unexpected ${r}`);
  return errors;
}

export const INSTALL_MODE = {
  method: "ssh-jailbreak",
  note: "Builds an ad-hoc signed .app and .ipa; jailbroken iOS 9.3.5 installs via OpenSSH by copying the .app to /Applications, setting root:wheel ownership, and running uicache as mobile.",
} as const;
