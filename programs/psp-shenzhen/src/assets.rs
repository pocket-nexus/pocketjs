//! GE texture bases and CLUTs must stay aligned even for include_bytes!.
use pocket_cruise::City;

#[repr(align(64))]
pub struct Aligned<const N: usize>(pub [u8; N]);

#[cfg(cruise_assets)]
macro_rules! asset {
    ($file:literal) => {{
        static DATA: Aligned<
            {
                include_bytes!(concat!(
                    env!("CARGO_MANIFEST_DIR"),
                    "/target/generated/",
                    $file
                ))
                .len()
            },
        > = Aligned(*include_bytes!(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/target/generated/",
            $file
        )));
        &DATA.0
    }};
}
pub struct Pack {
    pub title: &'static str,
    pub language: &'static str,
    city: &'static [u8],
    english: &'static [u8],
    pub palettes: &'static [u8],
    pub glyphs: &'static [u8],
    pub runs: &'static [u8],
    pub overview: &'static [u8],
    pub atlas: [f32; 3],
}
impl Pack {
    pub fn open(&self) -> City<'static> {
        City::open(self.title, self.language, self.city, self.english).expect("invalid city pack")
    }
}
#[cfg(cruise_assets)]
include!("../target/generated/assets.rs");
#[cfg(all(not(cruise_assets), target_os = "psp"))]
compile_error!("Run make assets to select city packs before building the PSP program");
#[cfg(not(cruise_assets))]
static PACKS: &[Pack] = &[];

pub fn packs() -> &'static [Pack] {
    PACKS
}
