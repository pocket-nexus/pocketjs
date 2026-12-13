use std::{env, fs, path::PathBuf};

// Match programs/psp/build.rs. Allegrex executes single-precision COP1 only.
// Clang's -msingle-float changes the ELF FP attribute. Compile to assembly,
// then assemble with the O32 FP32 attribute of the pinned QuickJS archive.
fn compiler() -> cc::Build {
    let mut build = cc::Build::new();
    build
        .compiler(env::var("POCKET_PSP_CC").unwrap())
        .archiver(env::var("POCKET_PSP_AR").unwrap())
        .no_default_flags(true)
        .flag("--no-default-config")
        .flag("--target=mipsel-sony-psp")
        .flag("-march=mips2")
        .flag("-mabi=o32")
        .flag("-mhard-float")
        .flag("-mfp32")
        .flag("-mno-abicalls")
        .flag("-fno-pic")
        .flag("-Wno-unused-command-line-argument")
        .flag("-G0");
    build
}

fn main() {
    for key in ["POCKET_PSP_CC", "POCKET_PSP_AR", "PSP_SDK"] {
        println!("cargo:rerun-if-env-changed={key}");
    }
    let sdk = PathBuf::from(env::var_os("PSP_SDK").unwrap()).join("psp");
    let out = PathBuf::from(env::var_os("OUT_DIR").unwrap());
    let mut objects = compiler();
    objects.include("target/generated").file("src/data.S");
    let shared = "../hpm/shenzhen/src";
    for path in ["src", "target/generated", shared] {
        println!("cargo:rerun-if-changed={path}");
    }
    let mut c = compiler();
    if env::var_os("CARGO_FEATURE_VERIFY").is_some() {
        c.define("CRUISE_VERIFY", None);
    }
    let compiler = c
        .flag(format!("--sysroot={}", sdk.display()))
        .include(sdk.join("include"))
        .include(shared)
        .include("target/generated")
        .define("CRUISE_CITY_IN_RAM", None)
        .define("__PSP__", None)
        .flag("-std=gnu11")
        .flag("-O3")
        .flag("-fno-math-errno")
        .flag("-mno-check-zero-division")
        .flag("-Wall")
        .flag("-Wextra")
        .flag("-ffunction-sections")
        .flag("-fdata-sections")
        .get_compiler();
    for (folder, file) in [
        (shared, "drive"),
        (shared, "paint"),
        (shared, "road"),
        ("src", "trip"),
        ("src", "map"),
        ("src", "scene"),
    ] {
        let assembly = out.join(format!("{file}.s"));
        let status = compiler
            .to_command()
            .args(["-msingle-float", "-S", &format!("{folder}/{file}.c"), "-o"])
            .arg(&assembly)
            .status()
            .unwrap();
        assert!(status.success(), "Allegrex compile failed for {file}");
        for line in fs::read_to_string(&assembly).unwrap().lines() {
            let op = line.split_whitespace().next().unwrap_or("");
            assert!(
                !matches!(op, "ldc1" | "sdc1" | "teq" | "tne")
                    && !op.split('.').skip(1).any(|s| s == "d"),
                "unsupported Allegrex instruction {line}"
            );
        }
        objects.file(assembly);
    }
    objects.compile("shenzhen");
}
