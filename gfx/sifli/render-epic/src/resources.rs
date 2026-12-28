//! The frame's resources with the last lookups remembered.
//!
//! The core answers through the C ABI, and neighbouring operations draw the
//! same few textures and fonts.

use core::cell::Cell;

use pocket_drivers::{FontView, RenderResources, TexView};

/// Textures remembered.
const TEXTURES: usize = 4;

/// What the core said about one texture.
#[derive(Clone, Copy)]
struct Texture<'a> {
    handle: i32,
    view: Option<TexView<'a>>,
    revision: Option<u64>,
}

/// What the core said about one font slot.
#[derive(Clone, Copy)]
struct Font<'a> {
    slot: u8,
    view: Option<FontView<'a>>,
    revision: Option<u64>,
}

pub(crate) struct Resources<'a> {
    core: &'a dyn RenderResources,
    textures: [Cell<Option<Texture<'a>>>; TEXTURES],
    /// The entry the next lookup replaces.
    oldest: Cell<usize>,
    font: Cell<Option<Font<'a>>>,
}

impl<'a> Resources<'a> {
    pub fn new(core: &'a dyn RenderResources) -> Self {
        Self {
            core,
            textures: [const { Cell::new(None) }; TEXTURES],
            oldest: Cell::new(0),
            font: Cell::new(None),
        }
    }

    fn lookup(&self, handle: i32) -> Texture<'a> {
        for entry in &self.textures {
            if let Some(texture) = entry.get().filter(|texture| texture.handle == handle) {
                return texture;
            }
        }
        let texture = Texture {
            handle,
            view: self.core.texture(handle),
            revision: self.core.texture_revision(handle),
        };
        let index = self.oldest.get();
        self.textures[index].set(Some(texture));
        self.oldest.set((index + 1) % TEXTURES);
        texture
    }

    fn font(&self, slot: u8) -> Font<'a> {
        if let Some(font) = self.font.get().filter(|font| font.slot == slot) {
            return font;
        }
        let font = Font {
            slot,
            view: self.core.font_atlas(slot),
            revision: self.core.font_revision(slot),
        };
        self.font.set(Some(font));
        font
    }
}

impl RenderResources for Resources<'_> {
    fn viewport(&self) -> (f32, f32) {
        self.core.viewport()
    }
    fn raster_revision(&self) -> u64 {
        self.core.raster_revision()
    }
    fn resource_revision(&self) -> u64 {
        self.core.resource_revision()
    }
    fn texture(&self, handle: i32) -> Option<TexView<'_>> {
        self.lookup(handle).view
    }
    fn font_atlas(&self, slot: u8) -> Option<FontView<'_>> {
        self.font(slot).view
    }
    fn is_glyph_texture(&self, handle: i32) -> bool {
        self.core.is_glyph_texture(handle)
    }
    fn texture_revision(&self, handle: i32) -> Option<u64> {
        self.lookup(handle).revision
    }
    fn font_revision(&self, slot: u8) -> Option<u64> {
        self.font(slot).revision
    }
    fn font_texture_width(&self, slot: u8) -> Option<u32> {
        self.core.font_texture_width(slot)
    }
}
