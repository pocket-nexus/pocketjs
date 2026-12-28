//! Compile Pocket3D rigid assets to immutable, aligned GE streams. No
//! allocator, material traversal or format conversion on the handheld.
#[path = "../cruise/models/vehicles.rs"]
mod vehicles;

use pocket3d_mesh::colored::MeshAsset;
use std::{env, fs, path::PathBuf};

fn main() {
    println!("cargo:rustc-check-cfg=cfg(cruise_assets)");
    if std::path::Path::new("target/generated/assets.rs").is_file() {
        println!("cargo:rustc-cfg=cruise_assets");
    }
    println!("cargo:rerun-if-changed=../cruise/models/vehicles.rs");
    println!("cargo:rerun-if-changed=target/generated/assets.rs");
    let out = PathBuf::from(env::var_os("OUT_DIR").unwrap());
    let mut index = String::new();
    let mut buffer = vec![];
    let mut add = |name: &str, asset: MeshAsset, lit: bool| {
        let mesh = asset.rigid_mesh().expect("invalid vehicle mesh");
        assert!(mesh.joints == 1 && mesh.indices.len() < 65536);
        let n = mesh.vertices.len();
        let start = buffer.len();
        for night in [false, true] {
            for v in &mesh.vertices {
                let [x, y, z] = v.position;
                let [r, g, b] = v.color;
                let gain = if night && lit {
                    [0.64, 0.73, 0.85]
                } else {
                    [1.; 3]
                };
                let byte = |a: f32| (a.clamp(0., 1.) * 255. + 0.5) as u8;
                buffer.extend([byte(r * gain[0]), byte(g * gain[1]), byte(b * gain[2]), 255]);
                for coord in [x, y, z] {
                    assert!(coord.is_finite());
                    buffer.extend(coord.to_le_bytes());
                }
            }
        }
        for i in &mesh.indices {
            buffer.extend(i.to_le_bytes());
        }
        buffer.resize(buffer.len().next_multiple_of(16), 0);
        index.push_str(&format!(
            "const {name}: Mesh=Mesh{{ offset:{start}, vertices:{n}, indices:{} }};\n",
            mesh.indices.len()
        ));
    };
    add("FASTBACK", vehicles::fastback(), true);
    add("WHEEL", vehicles::wheel(), true);
    add("CROSSOVER", vehicles::traffic(false), true);
    add("VAN", vehicles::traffic(true), true);
    add("TAIL", vehicles::lights(false), false);
    add("BRAKE", vehicles::lights(true), false);
    fs::write(out.join("vehicles.rs"), index).unwrap();
    fs::write(out.join("vehicles.bin"), buffer).unwrap();
}
