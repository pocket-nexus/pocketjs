/** Reviewed feature surface; never derive expectations from Cargo metadata. */
export const FEATURE_CONTRACTS: Readonly<Record<string, Readonly<Record<string, readonly string[]>>>> = {
  "pocket-spec": {}, "pocket-drivers": {}, "pocket-package": {},
  "pocket-runtime": {}, "pocket-present": {},
  "pocket-raster": { default: [], fast: [], "armv7a-neon": [] }, "pocket-driver-kit": {},
  "pocket-profile-build": {},
  "pocket-render": {}, "pocket-draw-ops": {}, "pocket-glyph-pages": {}, "pocket-tex-cache": {},
  "pocket-media": {},
  "pocketjs-core": { default: [], counters: [] },
  "pocket-archive": {
    default: ["std"], std: [], "external-runtime": [],
    physics: ["dep:pocket-physics"],
    "software-renderer": ["dep:pocket-raster"],
    "fast-raster": ["software-renderer", "pocket-raster?/fast"],
  },
  "pocket-guest-rquickjs": { default: ["std"], std: ["rquickjs/std"], "rust-alloc": ["rquickjs/rust-alloc"], bindgen: ["rquickjs/bindgen"] }, "pocket-guest-jsc": {}, "pocket-apple": {},
  "pocket-embassy": { default: ["runner"], runner: ["dep:pocket-runtime", "dep:embassy-time"] },
  "pocket-gles": { default: [], "mock-gl": [] }, "pocket-gles1": {}, "pocket-gles2": {},
  "pocket-psp-ge": {}, "pocket-psp-render": {}, "pocket-vita-render": {},
  "pocket-vita-gxm": { default: [], "runtime-compiler": [] },
  "pocket-wgpu-render": {}, "pocket-web-wgpu": {},
  "pocket-render-esp-ppa": { default: [], cabi: [] },
  "pocket-render-sifli-epic": { default: [], cabi: [] },
  "pocket-gba-video": {}, "pocket-posix-svc-wire": {}, "pocket-rockbox-input": {},
  "pocket-psp-alloc": {}, "pocket-psp-quickjs-alloc": {}, "pocket-psp-audio": {},
  "pocket-psp-display": {}, "pocket-psp-system": {}, "pocket-psp-input": {}, "pocket-psp-io": {},
  "pocket-vita-audio": {}, "pocket-vita-input": {}, "pocket-vita-net": {},
  "pocket-vita-system": {}, "pocket-vita-io": {},
  "pocket-linux-alsa": {}, "pocket-linux-drm": {}, "pocket-linux-evdev": {},
  "pocket-linux-fbdev": {}, "pocket-linux-hooks": {},
  microts: {
    default: [], runtime: ["dep:pocket-runtime"], counters: ["pocketjs-core/counters"],
    "model-trace": [], "critical-section": ["portable-atomic/critical-section"],
  },
  "pocket3d-packs": { default: [], std: [], cabi: [] },
  "pocket3d": {}, "pocket3d-anim": {}, "pocket3d-mesh": {},
  "pocket3d-title": {}, "pocket3d-world": {}, "pocket-vrm": {},
  "pocket-ui-surface": {}, "pocket-ui-wgpu": {}, "pocket-widget": {},
  "pocket-mod": {}, "pocket-sim": {}, "pocket-text": {},
};

/** Validate both feature edges and resolved active features from cargo tree. */
export function checkFeatureTree(tree: string): void {
  for (const line of tree.split("\n")) {
    const edge = /^(\S+) feature "([^"]+)"/.exec(line);
    const pkg = /^(\S+) v[^|]+\|([^ ]*)/.exec(line);
    const name = (edge ?? pkg)?.[1];
    if (!name || !(name in FEATURE_CONTRACTS)) continue;
    const allowed = FEATURE_CONTRACTS[name]!;
    const features = edge ? [edge[2]!] : pkg![2]!.split(",").filter(Boolean);
    for (const feature of features) {
      // Cargo emits a default edge even for crates without a [features] table.
      if (feature !== "default" && !(feature in allowed)) {
        throw new Error(`${name}: undocumented public feature ${feature}`);
      }
    }
  }
}
