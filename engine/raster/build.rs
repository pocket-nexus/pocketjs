//! Cargo can unify a backend feature across dependents. Require the target
//! to support its instructions before selecting any accelerated operations.
//! Read the target configuration from Cargo, since this script runs on the host.

use std::env;

fn main() {
    println!("cargo:rerun-if-changed=build.rs");
    println!("cargo:rustc-check-cfg=cfg(pocket_simd_backend, values(\"armv7a_neon\"))");
    println!("cargo:rustc-check-cfg=cfg(pocket_simd_fill)");
    println!("cargo:rustc-check-cfg=cfg(pocket_simd_blend)");
    println!("cargo:rustc-check-cfg=cfg(pocket_simd_modulate)");
    println!("cargo:rustc-check-cfg=cfg(pocket_simd_linear)");

    // Each backend opts in to the operations it implements in src/span/.
    if cfg!(feature = "armv7a-neon") && armv7a_neon_available() {
        println!("cargo:rustc-cfg=pocket_simd_backend=\"armv7a_neon\"");
        println!("cargo:rustc-cfg=pocket_simd_fill");
        println!("cargo:rustc-cfg=pocket_simd_blend");
        println!("cargo:rustc-cfg=pocket_simd_modulate");
        println!("cargo:rustc-cfg=pocket_simd_linear");
    }
}

fn armv7a_neon_available() -> bool {
    if env::var("CARGO_CFG_TARGET_ARCH").as_deref() != Ok("arm")
        || env::var("CARGO_CFG_TARGET_ENDIAN").as_deref() != Ok("little")
    {
        return false;
    }

    let target = env::var("TARGET").unwrap();
    let arch = target.split('-').next().unwrap();
    if !matches!(
        arch,
        "armv7" | "armv7a" | "armv7s" | "thumbv7a" | "thumbv7neon"
    ) {
        return false;
    }

    target_feature("neon", arch == "thumbv7neon")
}

// rustc can omit a feature (e.g. ARM32 NEON) from --print cfg. Respect
// explicit -C target-feature overrides in order, including a final disable.
fn target_feature(name: &str, implied: bool) -> bool {
    let features = env::var("CARGO_CFG_TARGET_FEATURE").unwrap_or_default();
    let mut enabled = implied || features.split(',').any(|f| f == name);
    let flags = env::var("CARGO_ENCODED_RUSTFLAGS").unwrap_or_default();
    let mut args = flags.split('\x1f');
    while let Some(arg) = args.next() {
        let option = match arg {
            "-C" | "--codegen" => args.next(),
            _ => arg
                .strip_prefix("-C")
                .or_else(|| arg.strip_prefix("--codegen=")),
        };
        if let Some(list) = option.and_then(|s| s.strip_prefix("target-feature=")) {
            for feature in list.split(',') {
                if feature.strip_prefix('+') == Some(name) {
                    enabled = true;
                } else if feature.strip_prefix('-') == Some(name) {
                    enabled = false;
                }
            }
        }
    }
    enabled
}
