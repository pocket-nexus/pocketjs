//! Places the profile `pocket build` exported for this program in OUT_DIR,
//! and links SDL2 and GLESv2 (pocket-gles declares the gl* entry points
//! without a library). POCKETJS_TRIMUI_BRICK_LIBS names a directory holding
//! the Brick's own copies for a cross build.
fn main() {
    pocket_profile_build::emit(pocket_profile_build::Export::Required);
    println!("cargo:rerun-if-env-changed=POCKETJS_TRIMUI_BRICK_LIBS");
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("linux") {
        if let Ok(libs) = std::env::var("POCKETJS_TRIMUI_BRICK_LIBS") {
            println!("cargo:rustc-link-search=native={libs}");
        }
        println!("cargo:rustc-link-lib=dylib=SDL2");
        println!("cargo:rustc-link-lib=dylib=GLESv2");
    }
}
