//! Places the profile `pocket build` exported for this program in OUT_DIR,
//! and links SDL2 and GLESv2 (pocket-gles declares the gl* entry points
//! without a library). POCKETJS_TRIMUI_BRICK_LIBS names a directory holding
//! the Brick's own copies for a cross build; that build also searches
//! /usr/trimui/lib at run time. With `--features aot`, TRIMUI_BRICK_AOT_GENERATED
//! names the MicroTS output the program links.
fn main() {
    pocket_profile_build::emit(pocket_profile_build::Export::Required);
    println!("cargo:rerun-if-env-changed=POCKETJS_TRIMUI_BRICK_LIBS");
    println!("cargo:rerun-if-env-changed=TRIMUI_BRICK_AOT_GENERATED");
    if std::env::var_os("CARGO_FEATURE_AOT").is_some() {
        let generated = std::env::var("TRIMUI_BRICK_AOT_GENERATED").expect(
            "--features aot needs TRIMUI_BRICK_AOT_GENERATED (pocket compile --aot --out DIR)",
        );
        println!("cargo:rerun-if-changed={generated}");
        println!("cargo:rustc-env=TRIMUI_BRICK_AOT_GENERATED={generated}");
    }
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("linux") {
        if let Ok(libs) = std::env::var("POCKETJS_TRIMUI_BRICK_LIBS") {
            println!("cargo:rustc-link-search=native={libs}");
            // The Brick keeps libSDL2 in /usr/trimui/lib, off the loader's default path.
            println!("cargo:rustc-link-arg=-Wl,-rpath,/usr/trimui/lib");
        }
        println!("cargo:rustc-link-lib=dylib=SDL2");
        println!("cargo:rustc-link-lib=dylib=GLESv2");
    }
}
