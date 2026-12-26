//! pocketjs-core — the platform-agnostic retained UI core.
//!
//! One `Ui` instance owns the node tree, style table, taffy layout, font
//! atlases, animation tracks, physics worlds and the per-frame `DrawList`. Hosts (PSP QuickJS
//! FFI, wasm extern "C" mirror) call the op surface below; nothing here knows
//! about sceGu, canvas or QuickJS.
//!
//! Invariants upheld (from docs/DESIGN.md, all `[R]`):
//!   - Node ids are generation-tagged: (gen << spec::ID_SLOT_BITS) | slot;
//!     ops on stale ids are silent no-ops.
//!   - `insert_before` has DOM move semantics: an attached child is unlinked
//!     from its old parent first. anchor 0 = append.
//!   - `destroy_node` destroys the subtree, frees its anim tracks, and clears
//!     focus if the focused node is inside.
//!   - `tick()` advances EXACTLY one fixed step per call — spec::FIXED_DT
//!     unless `set_tick_rate` declared another rate before the first tick
//!     (frame content is a pure function of frame index — byte-exact
//!     goldens depend on it).
//!   - `draw()` output is fully CPU-clipped: every coordinate in the DrawList
//!     is inside [0, SCREEN_W] x [0, SCREEN_H] (see spec.ts DRAWLIST comment).
//!
//! Animation value plumbing: a running track writes its per-frame value into
//! the node's `anim_values` (applied last in style resolution). On completion
//! a TRANSITION track just removes its entry (the resolved style now equals
//! the target); an EXPLICIT `animate()` track persists its final value as a
//! dynamic override. `cancel_anim` freezes the current value as a dynamic
//! override.
//!
//! Physics plumbing (ui.physics): the engine is a separate crate
//! (`pocket-physics`) a program installs with `set_physics` before boot; see
//! [`Physics`] for the contract. `tick()` steps it after the animation
//! tracks, against current layout, and each body writes its pose into its
//! views' `physics_values`. `style::resolve` applies that layer after
//! `anim_values`; animation and transition start values read
//! `style::resolve_animated`, which stops before it, so `animate()` and
//! `cancel_anim` never capture a physics pose. Without an installed engine
//! the physics methods create nothing and report no events.

#![cfg_attr(not(test), no_std)]

extern crate alloc;

pub mod assets;
pub mod resources;

use alloc::vec::Vec;

pub mod anim;
#[cfg(feature = "counters")]
pub mod counters;
pub mod draw;
pub mod fmath;
pub mod layout;
mod physics;
pub use physics::Physics;
pub use pocket_spec as spec;
pub mod font_pages;
pub mod font_stream;
pub mod style;
pub mod text;
pub use pocket_package::font_archive;
pub mod touch;
pub mod tree;

pub use pocket_drivers::{DrawList, TexView};

/// CLUT byte size: 256 entries x u32 ABGR (the GE CLUT8 palette).
const TEX_PALETTE_BYTES: usize = 1024;

/// Integer form of `spec::FIXED_DT` — the tick rate a realm runs at unless
/// `set_tick_rate` declares another one before the first `tick()`.
const DEFAULT_TICK_HZ: u32 = 60;

/// Highest declarable tick rate. Above this the `ms * hz` intermediate in
/// `ms_to_frames` would overflow its `as u32` narrowing for ordinary
/// durations, and no display drives faster anyway.
pub const MAX_TICK_HZ: u32 = 240;

/// One uploaded texture. Pixels are copied into 16-byte-aligned storage so
/// the PSP GE can sample them directly (the wasm rasterizer reads them via
/// `Ui::texture`).
pub struct Texture {
    /// 16-byte-aligned backing store (`u128` chunks); empty while a
    /// package texture is released under `Ui::set_texture_budget`.
    data: core::cell::OnceCell<Vec<u128>>,
    /// The pak bytes a released texture is decoded from again.
    source: Option<TextureSource>,
    /// `Ui::frame` of the last draw that recorded this texture (`touch`).
    used: core::cell::Cell<u32>,
    byte_len: usize,
    pub w: u32,
    pub h: u32,
    /// `spec::tex_format::*` pixel format.
    pub format: u32,
    /// CLUT (`INDEXED8` only): exactly TEX_PALETTE_BYTES bytes (256 x RGBA8)
    /// in a 16-byte-aligned backing like `data`, so the PSP GE can point
    /// sceGuClutLoad at it directly. None for BGR565/RGB565/ABGR4444/RGBA8.
    pub(crate) palette: Option<TexturePalette>,
    /// Sample with bilinear filtering (spec::img::FLAG_LINEAR). Pure sampling
    /// hint for backends — the pixel bytes are identical either way.
    pub linear: bool,
    /// Changes only when this live texture's bytes are overwritten in place.
    ///
    /// Generation-tagged handles catch free/reuse, while this revision lets
    /// GPU backends refresh one still-live binding without retransferring
    /// every other texture.
    revision: u64,
}

/// 16-byte-aligned 1024-byte CLUT (256 x RGBA8), either heap-owned or
/// shared in static read-only storage (`WHITE_ALPHA_PALETTE`).
pub(crate) enum TexturePalette {
    Owned(Vec<u128>),
    Static(&'static [u128; TEX_PALETTE_BYTES / 16]),
}

impl TexturePalette {
    #[inline]
    fn as_ptr(&self) -> *const u8 {
        match self {
            Self::Owned(vec) => vec.as_ptr() as *const u8,
            Self::Static(arr) => arr.as_ptr() as *const u8,
        }
    }

    fn as_mut_ptr(&mut self) -> *mut u8 {
        if let Self::Static(arr) = *self {
            *self = Self::Owned(arr.to_vec());
        }
        match self {
            Self::Owned(vec) => vec.as_mut_ptr() as *mut u8,
            Self::Static(_) => unreachable!(),
        }
    }
}

const fn build_white_alpha_palette() -> [u128; TEX_PALETTE_BYTES / 16] {
    let mut chunks = [0u128; TEX_PALETTE_BYTES / 16];
    let mut k = 0;
    while k < chunks.len() {
        let base = (k * 4) as u8;
        chunks[k] = u128::from_ne_bytes([
            255, 255, 255, base,
            255, 255, 255, base + 1,
            255, 255, 255, base + 2,
            255, 255, 255, base + 3,
        ]);
        k += 1;
    }
    chunks
}

/// Shared 16-byte-aligned white-RGB identity-alpha CLUT in static read-only
/// memory, reused by glyph pages, corner discs and border masks without
/// per-texture heap allocations.
pub(crate) static WHITE_ALPHA_PALETTE: [u128; TEX_PALETTE_BYTES / 16] = build_white_alpha_palette();

/// Where a package texture's pixels come from: the pak's storage, which the
/// Ui keeps alive, and the raw pixel stream's position in it.
pub struct TextureSource {
    storage: alloc::rc::Rc<dyn AsRef<[u8]>>,
    stream: core::ops::Range<usize>,
}

impl Texture {
    /// The pixels, or None for a released package texture that cannot be
    /// decoded now (`decode`). A released texture is decoded here when
    /// nothing decoded it first; frames decode the textures they record
    /// (`touch`) on the recording thread, so a renderer on another thread
    /// only reads.
    pub fn pixels(&self) -> Option<&[u8]> {
        if self.data.get().is_none() {
            let _ = self.data.set(self.decode()?);
        }
        let data = self.data.get()?;
        // Safe: the Vec<u128> owns at least byte_len initialized bytes.
        Some(unsafe { core::slice::from_raw_parts(data.as_ptr() as *const u8, self.byte_len) })
    }

    /// The pixels copied from the package. None when the texture has no
    /// source, the storage no longer holds the stream, or the arena has no
    /// room for the copy: the texture draws nothing until a later frame
    /// decodes it (`try_copy_aligned`).
    fn decode(&self) -> Option<Vec<u128>> {
        let source = self.source.as_ref()?;
        let bytes = (*source.storage).as_ref().get(source.stream.clone())?;
        if bytes.len() < self.byte_len {
            return None;
        }
        try_copy_aligned(bytes, self.byte_len)
    }

    /// The backing store, decoded first when released; None when `decode`
    /// cannot provide it.
    fn data_mut(&mut self) -> Option<&mut Vec<u128>> {
        if self.data.get().is_none() {
            let _ = self.data.set(self.decode()?);
        }
        self.data.get_mut()
    }

    /// True while the pixels occupy memory.
    pub fn is_resident(&self) -> bool {
        self.data.get().is_some()
    }

    /// A frame at `frame` draws this texture: decode it now, on the thread
    /// recording the frame, and stamp it as drawn for `Ui::set_texture_budget`.
    /// False when the pixels are unavailable (`decode`); the frame then
    /// records nothing for this texture and the next frame tries again.
    pub(crate) fn touch(&self, frame: u64) -> bool {
        self.used.set(frame as u32);
        self.pixels().is_some()
    }

    /// Drop the pixels of a package texture; the next read decodes them again.
    fn release(&mut self) -> bool {
        if self.source.is_none() || self.data.get().is_none() {
            return false;
        }
        self.data.take();
        true
    }

    /// The 1024-byte CLUT (256 x RGBA8); `Some` only when `format == INDEXED8`.
    pub fn palette(&self) -> Option<&[u8]> {
        // Safe: TexturePalette holds TEX_PALETTE_BYTES/16 16-byte chunks.
        self.palette.as_ref().map(|p| unsafe {
            core::slice::from_raw_parts(p.as_ptr(), TEX_PALETTE_BYTES)
        })
    }

    /// The renderer's view; None while the pixels are unavailable, so such
    /// a texture draws nothing like a freed one.
    fn view(&self) -> Option<TexView<'_>> {
        Some(TexView {
            pixels: self.pixels()?,
            w: self.w,
            h: self.h,
            format: self.format,
            palette: self.palette(),
            linear: self.linear,
        })
    }
}

/// One texture slot. `gen` tags outstanding handles (bumped on free, so a
/// stale handle held by JS or a still-mounted image node resolves to nothing
/// and draws nothing); `tex` is the live texture (None = free slot).
pub struct TexSlot {
    gen: u16,
    tex: Option<Texture>,
    /// Frame of an in-flight zero-copy submission that reads `tex` storage;
    /// zero when none does (`Ui::retain_textures`).
    fence: u64,
    /// Freed or overwritten storage that such a submission may still read,
    /// tagged with its frame. `Ui::release_textures` drops it.
    retained: Vec<(u64, Texture)>,
}

impl TexSlot {
    /// Remove the live texture. Storage read by an in-flight submission moves
    /// to `retained` instead of being dropped.
    pub(crate) fn vacate(&mut self) {
        if let Some(texture) = self.tex.take() {
            if self.fence != 0 {
                self.retained.push((self.fence, texture));
            }
        }
        self.fence = 0;
    }
}

impl Drop for Ui {
    /// A device may still read pinned storage when the Ui is dropped or
    /// replaced before `release_textures`. Leak that storage instead of
    /// freeing memory under a pending submission.
    fn drop(&mut self) {
        if self.texture_fence == 0 {
            return;
        }
        for slot in &mut self.textures {
            for (_, texture) in slot.retained.drain(..) {
                core::mem::forget(texture);
            }
            if slot.fence != 0 {
                if let Some(texture) = slot.tex.take() {
                    core::mem::forget(texture);
                }
            }
        }
    }
}

/// Texture-handle generations live in bits TEX_SLOT_BITS..31 — bit 31 must
/// stay 0 so handles are always non-negative i32s (mirrors tree::GEN_MASK).
/// Generations wrap inside this mask (documented aliasing hazard after 2^11
/// frees of one slot; acceptable for tile-canvas churn).
const TEX_GEN_MASK: u32 = (1u32 << (31 - spec::TEX_SLOT_BITS)) - 1;

/// Build a generation-tagged texture handle from (generation, slot). Unlike
/// node ids, slot 0 is a real texture: slot 0 at gen 0 IS handle 0 (handles
/// are 0-based — existing goldens pin the first upload to 0).
#[inline]
fn make_tex_handle(gen: u16, slot: u32) -> i32 {
    (((gen as u32 & TEX_GEN_MASK) << spec::TEX_SLOT_BITS) | (slot & spec::TEX_SLOT_MASK)) as i32
}

/// `Texture::touch` for the live texture `handle` resolves to. False only
/// when that texture's pixels are unavailable this frame, so the recorder
/// skips its primitives; a stale handle still records them and draws
/// nothing through `Ui::texture`, as always.
pub(crate) fn touch_texture(slots: &[TexSlot], handle: u32, frame: u64) -> bool {
    let Some(slot) = tex_resolve(slots, handle as i32) else {
        return true;
    };
    slots[slot as usize]
        .tex
        .as_ref()
        .is_none_or(|texture| texture.touch(frame))
}

/// Resolve a generation-tagged handle to its slot index; None for negative,
/// stale or freed handles.
pub(crate) fn tex_resolve(slots: &[TexSlot], handle: i32) -> Option<u32> {
    if handle < 0 {
        return None;
    }
    let u = handle as u32;
    let (gen, slot) = (u >> spec::TEX_SLOT_BITS, u & spec::TEX_SLOT_MASK);
    let s = slots.get(slot as usize)?;
    if s.tex.is_some() && (s.gen as u32 & TEX_GEN_MASK) == gen {
        Some(slot)
    } else {
        None
    }
}

/// Store `tex` in a slot (LIFO reuse via `free`, else append) and return its
/// generation-tagged handle, or -1 when the slot space is exhausted.
pub(crate) fn tex_alloc(slots: &mut Vec<TexSlot>, free: &mut Vec<u32>, tex: Texture) -> i32 {
    let slot = match free.pop() {
        Some(s) => s,
        None => {
            if slots.len() as u32 > spec::TEX_SLOT_MASK || slots.try_reserve(1).is_err() {
                return -1;
            }
            slots.push(TexSlot {
                gen: 0,
                tex: None,
                fence: 0,
                retained: Vec::new(),
            });
            (slots.len() - 1) as u32
        }
    };
    let s = &mut slots[slot as usize];
    s.tex = Some(tex);
    make_tex_handle(s.gen, slot)
}

/// A zeroed 16-byte-aligned `u128` backing store, or None when the arena has no room: a game can free
/// other textures and try again next frame, which beats dying over one image.
fn try_zeroed_aligned(byte_len: usize) -> Option<Vec<u128>> {
    let n = byte_len.div_ceil(16);
    let mut chunks = Vec::new();
    chunks.try_reserve_exact(n).ok()?;
    chunks.resize(n, 0u128);
    Some(chunks)
}

fn try_copy_aligned(src: &[u8], byte_len: usize) -> Option<Vec<u128>> {
    let mut chunks = try_zeroed_aligned(byte_len)?;
    unsafe {
        core::ptr::copy_nonoverlapping(src.as_ptr(), chunks.as_mut_ptr() as *mut u8, byte_len);
    }
    Some(chunks)
}

// ---- unaligned LE readers (asset blob parsing; overflow-proof offsets) ------

#[inline]
pub(crate) fn rd_u16(b: &[u8], off: usize) -> Option<u16> {
    let s = b.get(off..off.checked_add(2)?)?;
    Some(u16::from_le_bytes([s[0], s[1]]))
}

#[inline]
pub(crate) fn rd_u32(b: &[u8], off: usize) -> Option<u32> {
    let s = b.get(off..off.checked_add(4)?)?;
    Some(u32::from_le_bytes([s[0], s[1], s[2], s[3]]))
}

/// One playing baked-timeline instance: a node's style carries an animation
/// block, so timeline `anim` (styles.bin ANIM TABLE index) runs on `node`.
/// Instances of one style application are pushed contiguously in CSS
/// comma-list order — later instances override earlier ones while both write
/// a prop (retain() keeps the order stable).
struct TimelineInst {
    alive: bool,
    node: i32,
    /// styles.bin ANIM TABLE index.
    anim: u16,
    /// Frames since the style was applied (the node's animation clock).
    clock: u32,
    /// Whole-choreography loop period (style-level `animate-loop-[..]`);
    /// the clock wraps modulo this. 0 = play once.
    loop_frames: u16,
}

struct AuxiliarySurface {
    root: i32,
    layout: layout::LayoutEngine,
    draw_list: DrawList,
    touch_table: touch::HitTable,
    inspect_drawn: Option<(f32, f32, f32, f32)>,
}

/// The retained UI core. One per AppInstance, with an optional independent
/// auxiliary output root sharing the same resources and frame clock.
/// Which solver projection a change belongs to (`Ui::box_owner`).
#[derive(Clone, Copy, PartialEq, Debug)]
enum Owner {
    Primary,
    Auxiliary,
    /// The region rooted at this node id.
    Region(i32),
    /// Under an externally placed node: nothing to solve.
    Static,
    /// Not attached to any output root.
    Detached,
}

pub struct Ui {
    tree: tree::Tree,
    styles: style::StyleTable,
    fonts: text::Fonts,
    font_revisions: [u64; spec::MAX_FONT_SLOTS],
    anims: anim::Anims,
    timelines: Vec<TimelineInst>,
    /// 2D bodies (ui.physics): stepped after animations, writes view props.
    /// None until a program installs an engine with `set_physics`.
    physics: Option<alloc::boxed::Box<dyn Physics>>,
    layout: layout::LayoutEngine,
    auxiliary: Option<AuxiliarySurface>,
    /// Generation-tagged texture slots (handles per spec.ts TEX_SLOT_BITS).
    textures: Vec<TexSlot>,
    /// LIFO free list of texture slots (freed most recently, reused first).
    tex_free: Vec<u32>,
    /// Latest frame passed to `retain_textures` and not yet released.
    texture_fence: u64,
    /// Decoded bytes of package textures kept past a draw; zero keeps all.
    texture_budget: usize,
    /// `frame` of the previous `draw`: textures it recorded are not released.
    texture_draw_frame: u64,
    /// Core-owned corner masks and scaled-glyph pages (see draw::PaintCache).
    paint_cache: draw::PaintCache,
    /// Raster pixels baked for each logical UI pixel. Layout and DrawList
    /// coordinates always remain logical; only core-owned bitmap resources
    /// (currently rounded-corner masks) use this density.
    raster_density: u32,
    /// See [`Ui::set_stable_motion_paint`].
    stable_motion_paint: bool,
    /// Changes whenever raster-visible resource bytes or tables change.
    raster_revision: u64,
    /// Changes with `raster_revision` except when a live texture's pixels
    /// are overwritten in place (each texture's own revision records those).
    resource_revision: u64,
    focused: i32,
    /// The hovered chain (`set_hover`): the node under the pointer, then its
    /// ancestors, generation-tagged ids.
    hovered: Vec<i32>,
    draw_list: DrawList,
    /// Virtual cursor sprite (spec ops 28/29, input.cursor capability):
    /// texture handle (< 0 = hidden), hotspot offset into the sprite,
    /// logical draw size (0 = the texture's own pixel size), and the
    /// hotspot's screen position. Drawn last by `draw()`; never laid out,
    /// never hit-tested.
    cursor_tex: i32,
    cursor_hot: (f32, f32),
    cursor_size: (f32, f32),
    cursor_pos: (f32, f32),
    /// Per-contact hit-at-down carry (touch hit facts; `touch_hits`).
    touch_table: touch::HitTable,
    /// Frame counter advanced by `tick()` (drives fixed-dt animation).
    frame: u64,
    /// Whether `tick()` has ever run. The `set_tick_rate` gate — `frame`
    /// alone would miss a realm whose every tick was swallowed by
    /// `debug_pause`, leaving the step size mutable mid-run.
    ticked: bool,
    /// Seconds of virtual time one `tick()` advances.
    dt: f32,
    /// The integer rate backing `dt`. Kept alongside it so duration-ms to
    /// frame-count conversions stay exact integer arithmetic (round-tripping
    /// through `1.0 / dt` would perturb byte-exact goldens).
    tick_hz: u32,
    /// DevTools (spec ops 18..22, docs/DEVTOOLS.md). All default-off.
    inspect_id: i32,
    /// World AABB (x, y, w, h) of the inspected node, captured by the last
    /// `draw()` that painted it.
    inspect_rect: Option<(f32, f32, f32, f32)>,
    /// The highlight box as actually drawn last frame — glides toward
    /// `inspect_rect` (draw::build lerps it); purely visual state.
    inspect_drawn: Option<(f32, f32, f32, f32)>,
    paused: bool,
    step_pending: bool,
}

impl Default for Ui {
    fn default() -> Self {
        Self::new()
    }
}

impl Ui {
    /// Create a core with the pre-created root node (`spec::ROOT_ID`,
    /// full-screen flex column) already in the tree.
    pub fn new() -> Self {
        Self::new_with_raster_density(1)
    }

    /// Create a core whose internally baked bitmap resources match the
    /// target's resolved raster density. The value is immutable so one Ui
    /// cannot mix resources produced for different target contracts.
    pub fn new_with_raster_density(raster_density: u32) -> Self {
        assert!(
            (1..=u8::MAX as u32).contains(&raster_density),
            "raster density must be an integer from 1 through 255"
        );
        Ui {
            tree: tree::Tree::new(),
            styles: style::StyleTable::new(),
            fonts: text::Fonts::new(),
            font_revisions: [0; spec::MAX_FONT_SLOTS],
            anims: anim::Anims::new(),
            timelines: Vec::new(),
            physics: None,
            layout: layout::LayoutEngine::new(),
            auxiliary: None,
            textures: Vec::new(),
            tex_free: Vec::new(),
            texture_fence: 0,
            texture_budget: 0,
            texture_draw_frame: 0,
            paint_cache: draw::PaintCache::new(),
            raster_density,
            stable_motion_paint: false,
            raster_revision: 1,
            resource_revision: 1,
            focused: 0,
            hovered: Vec::new(),
            draw_list: DrawList::new(),
            cursor_tex: -1,
            cursor_hot: (0.0, 0.0),
            cursor_size: (0.0, 0.0),
            cursor_pos: (0.0, 0.0),
            touch_table: touch::HitTable::default(),
            frame: 0,
            ticked: false,
            dt: spec::FIXED_DT,
            tick_hz: DEFAULT_TICK_HZ,
            inspect_id: 0,
            inspect_rect: None,
            inspect_drawn: None,
            paused: false,
            step_pending: false,
        }
    }

    /// Raster pixels per logical UI pixel for core-owned bitmap resources.
    pub fn raster_density(&self) -> u32 {
        self.raster_density
    }

    /// Paint that repeats exactly when content moves by whole logical pixels
    /// (see `DrawList::stable_motion_paint`): translations round to whole
    /// pixels for drawing and hit testing, and partially clipped gradients
    /// keep their unclipped geometry inside a SCISSOR. Damage tracking can
    /// then move the pixels of sliding content. Only for backends that clip
    /// in software: coordinates may leave the viewport, which the PSP GE
    /// cannot draw.
    pub fn set_stable_motion_paint(&mut self, enabled: bool) {
        self.stable_motion_paint = enabled;
    }

    /// Declare how many `tick()` calls make one second of virtual time
    /// (spec default 60, at most `MAX_TICK_HZ`). Rejected once the first
    /// `tick()` has run — even a `debug_pause`d one: a realm's frame content
    /// is a pure function of its frame index, so the step size has to be
    /// constant for the whole run. Returns whether the rate was applied.
    pub fn set_tick_rate(&mut self, hz: u32) -> bool {
        if hz == 0 || hz > MAX_TICK_HZ || self.ticked {
            return false;
        }
        self.tick_hz = hz;
        self.dt = 1.0 / hz as f32;
        true
    }

    /// Ticks per second of virtual time (see `set_tick_rate`).
    pub fn tick_rate(&self) -> u32 {
        self.tick_hz
    }

    /// Monotonic token for texture/font/style contents consumed by renderers.
    pub fn raster_revision(&self) -> u64 {
        self.raster_revision
    }

    /// [`raster_revision`](Self::raster_revision) less the in-place pixel
    /// writes of live textures: a damage tracker that compares each sampled
    /// texture's [`texture_revision`](Self::texture_revision) repaints only
    /// the ops drawing an updated one while this stays.
    pub fn resource_revision(&self) -> u64 {
        self.resource_revision
    }

    fn bump_raster_revision(&mut self) {
        self.raster_revision = self.raster_revision.wrapping_add(1);
        self.resource_revision = self.resource_revision.wrapping_add(1);
    }

    /// A live texture's pixels were overwritten in place.
    fn bump_texture_content(&mut self) {
        self.raster_revision = self.raster_revision.wrapping_add(1);
    }

    /// Fonts, text providers or styles changed: every retained text
    /// measurement is stale.
    fn mark_layout_dirty(&mut self) {
        self.layout.invalidate_measurements();
        if let Some(auxiliary) = self.auxiliary.as_mut() {
            auxiliary.layout.invalidate_measurements();
        }
    }

    /// Nodes moved, appeared or disappeared somewhere unknown: reconcile
    /// every retained tree and keep unchanged nodes and measurements.
    fn mark_layout_structure_all(&mut self) {
        self.layout.mark_structure();
        if let Some(auxiliary) = self.auxiliary.as_mut() {
            auxiliary.layout.mark_structure();
        }
    }

    /// The projection that solves a node's box: the nearest region root above
    /// it, else the output root the ancestor chain reaches. `Static` means an
    /// ancestor is externally placed (its whole subtree has no solver nodes).
    fn box_owner(&self, slot: u32) -> Owner {
        let auxiliary = self.auxiliary_surface_root();
        let mut current = self.tree.slots[slot as usize].parent;
        loop {
            if current == spec::ROOT_ID {
                return Owner::Primary;
            }
            if current != 0 && current == auxiliary {
                return Owner::Auxiliary;
            }
            let Some(parent_slot) = self.tree.resolve(current) else {
                return Owner::Detached;
            };
            let node = &self.tree.slots[parent_slot as usize];
            if node.region_root {
                return Owner::Region(current);
            }
            if node.layout_mode != tree::LAYOUT_LIVE {
                return Owner::Static;
            }
            current = node.parent;
        }
    }

    /// The projection that holds `slot`'s children.
    fn children_owner(&self, slot: u32) -> Owner {
        let id = self.tree.slots[slot as usize].id(slot);
        if id == spec::ROOT_ID {
            return Owner::Primary;
        }
        if id == self.auxiliary_surface_root() {
            return Owner::Auxiliary;
        }
        let node = &self.tree.slots[slot as usize];
        if node.region_root {
            return Owner::Region(id);
        }
        if node.layout_mode != tree::LAYOUT_LIVE {
            return Owner::Static;
        }
        self.box_owner(slot)
    }

    /// The engine that registered region `id` (regions inside the auxiliary
    /// surface live in its engine).
    fn region_engine(&mut self, id: i32) -> &mut layout::LayoutEngine {
        if self.layout.is_region(id) {
            return &mut self.layout;
        }
        match self.auxiliary.as_mut() {
            Some(auxiliary) if auxiliary.layout.is_region(id) => &mut auxiliary.layout,
            _ => &mut self.layout,
        }
    }

    fn mark_structure_owner(&mut self, owner: Owner) {
        match owner {
            Owner::Primary => self.layout.mark_structure(),
            Owner::Auxiliary => {
                if let Some(auxiliary) = self.auxiliary.as_mut() {
                    auxiliary.layout.mark_structure();
                }
            }
            Owner::Region(id) => self.region_engine(id).mark_region_structure(id),
            Owner::Static => {}
            Owner::Detached => self.mark_layout_structure_all(),
        }
    }

    /// Structure changed among the children of node `parent`.
    fn mark_layout_structure_under(&mut self, parent: i32) {
        let owner = match self.tree.resolve(parent) {
            Some(slot) => self.children_owner(slot),
            None => Owner::Detached,
        };
        self.mark_structure_owner(owner);
    }

    fn mark_layout_style(&mut self, slot: u32) {
        match self.tree.slots[slot as usize].layout_mode {
            tree::LAYOUT_STATIC => return,
            tree::LAYOUT_FORMULA => {
                self.formula_layout(slot);
                return;
            }
            _ => {}
        }
        match self.box_owner(slot) {
            Owner::Primary => self.layout.mark_style(slot),
            Owner::Auxiliary => {
                if let Some(auxiliary) = self.auxiliary.as_mut() {
                    auxiliary.layout.mark_style(slot);
                }
            }
            Owner::Region(id) => self.region_engine(id).mark_region_style(id, slot),
            Owner::Static => {}
            Owner::Detached => {
                self.layout.mark_style(slot);
                if let Some(auxiliary) = self.auxiliary.as_mut() {
                    auxiliary.layout.mark_style(slot);
                }
            }
        }
        if self.tree.slots[slot as usize].region_root {
            // The region's solver root mirrors this node's layout style.
            let id = self.tree.slots[slot as usize].id(slot);
            self.region_engine(id).mark_region_style(id, slot);
        }
    }

    /// Keep `Node::region_root` and the engine's region table in step with
    /// the resolved `contain` value (text nodes never contain).
    fn refresh_region(&mut self, slot: u32) {
        let node = &self.tree.slots[slot as usize];
        let id = node.id(slot);
        let contained = node.node_type != spec::NodeType::Text as u8
            && style::resolve_contain(node, &self.styles) != spec::Contain::None as u8;
        if contained == node.region_root
            || id == spec::ROOT_ID
            || id == self.auxiliary_surface_root()
        {
            return;
        }
        self.tree.slots[slot as usize].region_root = contained;
        let auxiliary = self.auxiliary_surface_root();
        let in_auxiliary = auxiliary != 0 && self.tree.is_in_subtree(auxiliary, id);
        let engine = match self.auxiliary.as_mut() {
            Some(surface) if in_auxiliary => &mut surface.layout,
            _ => &mut self.layout,
        };
        if contained {
            engine.register_region(id);
        } else {
            engine.unregister_region(id);
        }
        // The children change projection; the node's own leaf changes shape.
        let owner = self.box_owner(slot);
        self.mark_structure_owner(owner);
    }

    /// Set how `id`'s rect is produced (tree::LAYOUT_LIVE, LAYOUT_STATIC or
    /// LAYOUT_FORMULA). A static node takes the given rect, relative to its
    /// parent, and its subtree leaves every solver projection; a formula node
    /// follows its own resolved inset and size (`layout::formula_rect`). The
    /// MicroTS compiler calls this for nodes whose geometry it proved; marks on
    /// a static node are no-ops, so a layout prop set on one does nothing.
    /// Output roots stay live.
    pub fn set_layout_mode(&mut self, id: i32, mode: u8, x: f32, y: f32, w: f32, h: f32) {
        let Some(slot) = self.tree.resolve(id) else {
            return;
        };
        if id == spec::ROOT_ID || id == self.auxiliary_surface_root() || mode > tree::LAYOUT_FORMULA
        {
            return;
        }
        let was_live = self.tree.slots[slot as usize].layout_mode == tree::LAYOUT_LIVE;
        self.tree.slots[slot as usize].layout_mode = mode;
        match mode {
            tree::LAYOUT_STATIC => {
                self.tree.slots[slot as usize].layout = tree::LayoutRect { x, y, w, h };
            }
            tree::LAYOUT_FORMULA => self.formula_layout(slot),
            _ => {}
        }
        if was_live != (mode == tree::LAYOUT_LIVE) {
            // The node enters or leaves its owner's projection. A detached
            // node (mount order: create, set the mode, insert) has none yet;
            // the insert marks its owner.
            let owner = self.box_owner(slot);
            if owner != Owner::Detached {
                self.mark_structure_owner(owner);
            }
        }
    }

    /// Layout mode of a node (tree::LAYOUT_*), or None for a stale id.
    pub fn layout_mode(&self, id: i32) -> Option<u8> {
        self.tree.get(id).map(|node| node.layout_mode)
    }

    /// Recompute a formula node's rect from its resolved style and its
    /// parent's rect.
    fn formula_layout(&mut self, slot: u32) {
        let parent = self.tree.slots[slot as usize].parent;
        let (parent_size, origin) = match self.tree.resolve(parent) {
            Some(parent_slot) => {
                let rect = self.tree.slots[parent_slot as usize].layout;
                (
                    (rect.w, rect.h),
                    layout::absolute_origin(&self.tree, parent_slot),
                )
            }
            None => ((0.0, 0.0), (0.0, 0.0)),
        };
        let resolved = style::resolve(&self.tree.slots[slot as usize], &self.styles, true);
        self.tree.slots[slot as usize].layout =
            layout::formula_rect(&resolved, parent_size, origin);
    }

    /// Unrounded solver output of a live node relative to its parent:
    /// (x, y, w, h). None for stale ids and nodes without a solver node.
    pub fn layout_unrounded_of(&self, id: i32) -> Option<(f32, f32, f32, f32)> {
        let slot = self.tree.resolve(id)?;
        layout::unrounded_of(&self.layout, &self.tree, slot).or_else(|| {
            self.auxiliary
                .as_ref()
                .and_then(|auxiliary| layout::unrounded_of(&auxiliary.layout, &self.tree, slot))
        })
    }

    /// Full-tree oracle: every live node under the primary root whose rect
    /// differs from a fresh solve of the whole tree with no regions, static or
    /// formula nodes, as (id, expected, actual). Empty means the modes agree.
    #[cfg(feature = "counters")]
    pub fn layout_mismatches(&mut self) -> Vec<(i32, tree::LayoutRect, tree::LayoutRect)> {
        let viewport = self.layout.viewport;
        layout::reference_mismatches(
            &mut self.tree,
            &self.styles,
            &self.fonts,
            viewport,
            spec::ROOT_ID,
        )
    }

    /// Create the fixed auxiliary UI root, or resize the existing one. The
    /// returned generation-tagged node id is a protected native root: callers
    /// may insert children under it but cannot attach or destroy the root.
    pub fn create_auxiliary_surface(&mut self, width: f32, height: f32) -> i32 {
        let width = width.clamp(1.0, 32000.0);
        let height = height.clamp(1.0, 32000.0);
        if self.auxiliary.is_some() {
            let root = self.auxiliary_surface_root();
            if let Some(auxiliary) = self.auxiliary.as_mut() {
                auxiliary.layout.viewport = (width, height);
                auxiliary.layout.dirty = true;
            }
            if let Some(node) = self.tree.get_mut(root) {
                tree::Node::put_entry(&mut node.overrides, spec::prop::WIDTH, width.to_bits());
                tree::Node::put_entry(&mut node.overrides, spec::prop::HEIGHT, height.to_bits());
            }
            return root;
        }
        let root = self.tree.alloc(spec::NodeType::View as u8);
        if root == 0 {
            return 0;
        }
        if let Some(node) = self.tree.get_mut(root) {
            tree::Node::put_entry(&mut node.overrides, spec::prop::WIDTH, width.to_bits());
            tree::Node::put_entry(&mut node.overrides, spec::prop::HEIGHT, height.to_bits());
            tree::Node::put_entry(
                &mut node.overrides,
                spec::prop::FLEX_DIR,
                spec::FlexDir::Col as u32,
            );
        }
        let mut surface_layout = layout::LayoutEngine::new();
        surface_layout.viewport = (width, height);
        surface_layout.set_other_output_root(spec::ROOT_ID);
        self.layout.set_other_output_root(root);
        self.auxiliary = Some(AuxiliarySurface {
            root,
            layout: surface_layout,
            draw_list: DrawList::new(),
            touch_table: touch::HitTable::default(),
            inspect_drawn: None,
        });
        root
    }

    pub fn auxiliary_surface_root(&self) -> i32 {
        self.auxiliary.as_ref().map_or(0, |surface| surface.root)
    }

    pub fn auxiliary_viewport(&self) -> Option<(f32, f32)> {
        self.auxiliary
            .as_ref()
            .map(|surface| surface.layout.viewport)
    }

    // ---- tree ops ---------------------------------------------------------

    /// Create a detached node of `node_type` (spec::NodeType value).
    /// Returns its generation-tagged id, or 0 on failure.
    pub fn create_node(&mut self, node_type: u8) -> i32 {
        if node_type > spec::NodeType::Image as u8 {
            return 0;
        }
        self.tree.alloc(node_type)
    }

    /// Destroy `id` and its whole subtree; frees anim tracks; clears focus
    /// if the focused node was inside. Stale/unknown ids are no-ops.
    pub fn destroy_node(&mut self, id: i32) {
        if id == spec::ROOT_ID
            || id == self.auxiliary_surface_root()
            || self.tree.resolve(id).is_none()
        {
            return;
        }
        if self.focused != 0 && self.tree.is_in_subtree(id, self.focused) {
            self.focused = 0;
        }
        let parent = self.tree.get(id).map_or(0, |node| node.parent);
        self.tree.detach(id);
        let mut slots = Vec::new();
        self.tree.collect_subtree(id, &mut slots);
        for slot in slots {
            let nid = self.tree.slots[slot as usize].id(slot);
            self.anims.kill_node(nid);
            if self.tree.slots[slot as usize].region_root {
                self.layout.unregister_region(nid);
                if let Some(auxiliary) = self.auxiliary.as_mut() {
                    auxiliary.layout.unregister_region(nid);
                }
            }
            self.tree.free_slot(slot);
        }
        self.mark_layout_structure_under(parent);
    }

    /// Insert `child` under `parent` before `anchor` (0 = append). DOM move
    /// semantics: if `child` is attached anywhere it is unlinked first.
    pub fn insert_before(&mut self, parent: i32, child: i32, anchor: i32) {
        if child == self.auxiliary_surface_root() {
            return;
        }
        let previous = self.tree.get(child).map_or(0, |node| node.parent);
        if self.tree.insert_before(parent, child, anchor) {
            self.mark_layout_structure_under(parent);
            if previous != 0 && previous != parent {
                self.mark_layout_structure_under(previous);
            }
            self.rehome_regions(child);
        }
    }

    /// A region belongs to the engine of the output its node is in. A node
    /// contained while detached (a renderer sets the class before it inserts)
    /// registered with the primary engine; inserting it, or an ancestor, under
    /// the auxiliary surface moves its region to the auxiliary engine, and
    /// moving it back moves the region back.
    fn rehome_regions(&mut self, id: i32) {
        let Some(auxiliary) = self.auxiliary.as_mut() else {
            return;
        };
        if self.layout.regions.is_empty() && auxiliary.layout.regions.is_empty() {
            return;
        }
        let in_auxiliary = self.tree.is_in_subtree(auxiliary.root, id);
        let (from, to) = if in_auxiliary {
            (&mut self.layout, &mut auxiliary.layout)
        } else {
            (&mut auxiliary.layout, &mut self.layout)
        };
        if from.regions.is_empty() {
            return;
        }
        let mut pending = alloc::vec![id];
        while let Some(current) = pending.pop() {
            let Some(slot) = self.tree.resolve(current) else {
                continue;
            };
            let node = &self.tree.slots[slot as usize];
            if node.region_root && from.is_region(current) {
                from.unregister_region(current);
                to.register_region(current);
            }
            pending.extend_from_slice(&node.children);
        }
    }

    /// Detach `child` from `parent`, keeping the node alive (Solid re-inserts
    /// during reorder; the JS renderer sweep destroys still-detached nodes).
    pub fn remove_child(&mut self, parent: i32, child: i32) {
        if self.tree.remove_child(parent, child) {
            self.mark_layout_structure_under(parent);
        }
    }

    /// Parent id of a live node, or 0 for the root, a detached node or a stale id.
    /// Native renderers use this retained tree directly instead of keeping a mirror.
    pub fn node_parent(&self, id: i32) -> i32 {
        self.tree.get(id).map_or(0, |node| node.parent)
    }

    /// Child ids in document order. Stale ids have no children.
    pub fn node_children(&self, id: i32) -> &[i32] {
        self.tree
            .get(id)
            .map_or(&[], |node| node.children.as_slice())
    }

    /// Whether a generation-tagged node id still resolves to a live node.
    pub fn node_exists(&self, id: i32) -> bool {
        self.tree.resolve(id).is_some()
    }

    /// Retained node kind for inspection. Stale generation-tagged ids return None.
    pub fn node_type(&self, id: i32) -> Option<u8> {
        self.tree.get(id).map(|node| node.node_type)
    }

    /// Retained text for inspection. Stale ids return None; non-text nodes are empty.
    pub fn node_text(&self, id: i32) -> Option<&str> {
        self.tree.get(id).map(|node| node.text.as_str())
    }

    /// Style-table record id of a node (spec::STYLE_ID_NONE when unstyled).
    /// Native presenters match mounted conditional branches by it.
    pub fn node_style(&self, id: i32) -> Option<i32> {
        self.tree.get(id).map(|node| node.style_id)
    }

    // ---- styling ----------------------------------------------------------

    /// Apply style-table record `style_id` (spec::STYLE_ID_NONE clears).
    /// Starts transitions for the animatable old→new diff if the node already
    /// had an established style and the new record carries a transition block.
    pub fn set_style(&mut self, id: i32, style_id: i32) {
        let Some(slot) = self.tree.resolve(id) else {
            return;
        };
        let old = style::resolve_animated(&self.tree.slots[slot as usize], &self.styles, true);
        let was_initialized = self.tree.slots[slot as usize].style_initialized;
        {
            let node = &mut self.tree.slots[slot as usize];
            node.style_id = if style_id < 0 {
                spec::STYLE_ID_NONE
            } else {
                style_id
            };
            node.style_initialized = true;
        }
        self.retarget(slot, &old, was_initialized);
        self.restart_timelines(slot);
        self.refresh_region(slot);
        self.mark_layout_style(slot);
    }

    /// Set a single dynamic prop. `value` carries the payload per
    /// spec::PROP_VALUE_KIND: f32 props pass the number; color/int props pass
    /// the u32 bits as an integral f64.
    pub fn set_prop(&mut self, id: i32, prop: u8, value: f64) {
        let kind = spec::PROP_VALUE_KIND[prop as usize];
        if kind == 0xff {
            return;
        }
        let Some(slot) = self.tree.resolve(id) else {
            return;
        };
        let bits = prop_bits(kind, value);
        // A direct set wins over any running animation on the same prop.
        let nid = self.tree.slots[slot as usize].id(slot);
        self.anims.kill_for(nid, prop);
        let node = &mut self.tree.slots[slot as usize];
        tree::Node::remove_entry(&mut node.anim_values, prop);
        tree::Node::put_entry(&mut node.overrides, prop, bits);
        if spec::is_layout_dirtying(prop) {
            if prop == spec::prop::CONTAIN {
                self.refresh_region(slot);
            }
            self.mark_layout_style(slot);
        }
    }

    // ---- text ------------------------------------------------------------

    /// Set the UTF-8 content of a text node. Empty text nodes are excluded
    /// from layout until they become non-empty.
    pub fn set_text(&mut self, id: i32, text: &str) {
        let Some(slot) = self.tree.resolve(id) else {
            return;
        };
        if self.tree.slots[slot as usize].node_type != spec::NodeType::Text as u8
            || self.tree.slots[slot as usize].text == text
        {
            return;
        }
        // Text updates ride the incremental style-dirty path (the restyle
        // branch re-collects the run and re-shapes ONCE). Only an empty <->
        // non-empty flip is structural: empty runs are excluded from the
        // taffy tree entirely, so the leaf has to (dis)appear.
        let root_slot = self.text_layout_root(slot);
        if self.tree.slots[root_slot as usize].layout_mode != tree::LAYOUT_LIVE {
            // An externally placed cell: the run never sizes the box.
            let node = &mut self.tree.slots[slot as usize];
            node.text.clear();
            node.text.push_str(text);
            return;
        }
        let mut run = alloc::string::String::new();
        self.tree.collect_run(root_slot, &mut run);
        let was_empty = run.is_empty();
        {
            let node = &mut self.tree.slots[slot as usize];
            node.text.clear();
            node.text.push_str(text);
        }
        run.clear();
        self.tree.collect_run(root_slot, &mut run);
        if was_empty != run.is_empty() {
            let parent = self.tree.slots[root_slot as usize].parent;
            self.mark_layout_structure_under(parent);
        } else if !run.is_empty() {
            // A text swap inside a FIXED cell (definite px width AND height
            // on the layout leaf) cannot move layout — the measure result is
            // ignored on both axes. Skip the relayout entirely; paint reads
            // the tree text directly, and any later relayout re-collects the
            // run from the tree (never from the stale taffy context).
            let r = style::resolve(&self.tree.slots[root_slot as usize], &self.styles, true);
            let fixed =
                r.width.is_finite() && r.width >= 0.0 && r.height.is_finite() && r.height >= 0.0;
            if !fixed {
                self.mark_layout_style(root_slot);
            }
        }
    }

    /// Solid universal calls this on text updates; same semantics as
    /// `set_text`.
    pub fn replace_text(&mut self, id: i32, text: &str) {
        self.set_text(id, text);
    }

    /// Measure `text` at `font_slot` (px width). Layout measures natively;
    /// this is the JS-facing convenience.
    pub fn measure_text(&self, text: &str, font_slot: u8) -> f32 {
        self.fonts.measure_run(text, font_slot, 0.0, f32::NAN).0
    }

    /// Soft-wrap break columns for one line of `text` at `font_slot` under
    /// `max_w` px (OP wrapText): ascending UTF-16 columns, empty when the
    /// line fits. Provider rules in [`text::Fonts::wrap_text`].
    pub fn wrap_text(&self, text: &str, font_slot: u8, max_w: f32) -> Vec<u32> {
        self.fonts.wrap_text(text, font_slot, max_w)
    }

    // ---- assets ----------------------------------------------------------

    /// Upload a texture (raw pixels in `format` — `spec::tex_format::*`, pow2
    /// dims <= spec::TEX_MAX_DIM). Bytes are copied. Returns the
    /// generation-tagged handle (the first upload into a fresh core is slot 0
    /// at gen 0 == handle 0 — goldens pin this) or -1.
    ///
    /// `INDEXED8` data layout: 1024-byte palette (256 x RGBA8), then
    /// w*h index bytes.
    pub fn upload_texture(&mut self, data: &[u8], w: u32, h: u32, format: u32) -> i32 {
        self.upload_texture_flags(data, w, h, format, 0)
    }

    /// `upload_texture` honoring spec::img flags: FLAG_RLE marks the pixel
    /// stream (for `INDEXED8`: the index bytes AFTER the palette — the palette
    /// itself is never compressed) as PackBits-RLE, which must decode to
    /// EXACTLY w*h*bpp bytes; FLAG_LINEAR requests bilinear sampling.
    pub fn upload_texture_flags(
        &mut self,
        data: &[u8],
        w: u32,
        h: u32,
        format: u32,
        flags: u8,
    ) -> i32 {
        let bpp = match format {
            spec::tex_format::BGR565 | spec::tex_format::RGB565 | spec::tex_format::ABGR4444 => {
                2usize
            }
            spec::tex_format::RGBA8 => 4usize,
            spec::tex_format::INDEXED8 => 1usize,
            _ => return -1,
        };
        let pow2 = |v: u32| v > 0 && v <= spec::TEX_MAX_DIM && v & (v - 1) == 0;
        if !pow2(w) || !pow2(h) {
            return -1;
        }
        // INDEXED8 leads with the raw CLUT; the pixel stream follows it.
        let (palette, stream) = if format == spec::tex_format::INDEXED8 {
            if data.len() < TEX_PALETTE_BYTES {
                return -1;
            }
            let Some(palette) = try_copy_aligned(data, TEX_PALETTE_BYTES) else {
                return -1;
            };
            (Some(TexturePalette::Owned(palette)), &data[TEX_PALETTE_BYTES..])
        } else {
            (None, data)
        };
        let byte_len = w as usize * h as usize * bpp;
        let chunks = if flags & spec::img::FLAG_RLE != 0 {
            // Decode straight into the aligned backing store. The stream must
            // decode to EXACTLY byte_len bytes (codec contract) — anything
            // else is a malformed asset.
            let Some(mut chunks) = try_zeroed_aligned(byte_len) else {
                return -1;
            };
            let dst = unsafe {
                core::slice::from_raw_parts_mut(chunks.as_mut_ptr() as *mut u8, byte_len)
            };
            if !pocket_media::codec::packbits_decode(stream, dst) {
                return -1;
            }
            chunks
        } else {
            if stream.len() < byte_len {
                return -1;
            }
            let Some(chunks) = try_copy_aligned(stream, byte_len) else {
                return -1;
            };
            chunks
        };
        let tex = Texture {
            data: core::cell::OnceCell::from(chunks),
            source: None,
            used: core::cell::Cell::new(0),
            byte_len,
            w,
            h,
            format,
            palette,
            linear: flags & spec::img::FLAG_LINEAR != 0,
            revision: 0,
        };
        let handle = tex_alloc(&mut self.textures, &mut self.tex_free, tex);
        if handle >= 0 {
            self.bump_raster_revision();
        }
        handle
    }

    /// `upload_texture_flags` for a pixel stream at `stream` of `storage`,
    /// which the caller keeps alive. A raw stream is decoded when the texture
    /// is first drawn and released again under `set_texture_budget`; an RLE
    /// stream is decoded here and stays.
    pub fn upload_texture_from(
        &mut self,
        storage: alloc::rc::Rc<dyn AsRef<[u8]>>,
        stream: core::ops::Range<usize>,
        w: u32,
        h: u32,
        format: u32,
        flags: u8,
    ) -> i32 {
        if flags & spec::img::FLAG_RLE != 0 {
            let Some(data) = (*storage).as_ref().get(stream) else {
                return -1;
            };
            return self.upload_texture_flags(data, w, h, format, flags);
        }
        let bpp = match format {
            spec::tex_format::BGR565 | spec::tex_format::RGB565 | spec::tex_format::ABGR4444 => {
                2usize
            }
            spec::tex_format::RGBA8 => 4usize,
            spec::tex_format::INDEXED8 => 1usize,
            _ => return -1,
        };
        let pow2 = |v: u32| v > 0 && v <= spec::TEX_MAX_DIM && v & (v - 1) == 0;
        if !pow2(w) || !pow2(h) {
            return -1;
        }
        let byte_len = w as usize * h as usize * bpp;
        let (palette, pixels) = {
            let Some(data) = (*storage).as_ref().get(stream.clone()) else {
                return -1;
            };
            if format == spec::tex_format::INDEXED8 {
                if data.len() < TEX_PALETTE_BYTES + byte_len {
                    return -1;
                }
                let Some(palette) = try_copy_aligned(data, TEX_PALETTE_BYTES) else {
                    return -1;
                };
                (
                    Some(TexturePalette::Owned(palette)),
                    stream.start + TEX_PALETTE_BYTES..stream.end,
                )
            } else {
                if data.len() < byte_len {
                    return -1;
                }
                (None, stream)
            }
        };
        let tex = Texture {
            data: core::cell::OnceCell::new(),
            source: Some(TextureSource {
                storage,
                stream: pixels,
            }),
            used: core::cell::Cell::new(0),
            byte_len,
            w,
            h,
            format,
            palette,
            linear: flags & spec::img::FLAG_LINEAR != 0,
            revision: 0,
        };
        let handle = tex_alloc(&mut self.textures, &mut self.tex_free, tex);
        if handle >= 0 {
            self.bump_raster_revision();
        }
        handle
    }

    /// `upload_img_entry` for the IMG entry at `blob` of `storage`; see
    /// `upload_texture_from`.
    pub fn upload_img_entry_from(
        &mut self,
        storage: alloc::rc::Rc<dyn AsRef<[u8]>>,
        blob: core::ops::Range<usize>,
    ) -> i32 {
        let Some((w, h, format, flags)) = (*storage)
            .as_ref()
            .get(blob.clone())
            .and_then(parse_img_header)
        else {
            return -1;
        };
        self.upload_texture_from(storage, blob.start + 8..blob.end, w, h, format, flags)
    }

    /// Package textures (`upload_texture_from`) beyond `bytes` of decoded
    /// pixels are released when the next frame is drawn, the least recently
    /// drawn first, sparing those the previous draw recorded and those a
    /// deferred submission still reads (`retain_textures`); a released
    /// texture is decoded again when a draw records it. Zero, the default,
    /// keeps every texture.
    pub fn set_texture_budget(&mut self, bytes: usize) {
        self.texture_budget = bytes;
    }

    /// Whether a texture's pixels occupy memory now; `None` for a stale
    /// handle.
    pub fn texture_resident(&self, handle: i32) -> Option<bool> {
        let slot = tex_resolve(&self.textures, handle)?;
        self.textures[slot as usize]
            .tex
            .as_ref()
            .map(Texture::is_resident)
    }

    /// At the start of a draw: release package textures and cached procedural
    /// masks beyond the budget that the previous draw did not record and no
    /// submission pins.
    fn evict_textures(&mut self) {
        let last_draw = self.texture_draw_frame as u32;
        self.texture_draw_frame = self.frame;
        if self.texture_budget == 0 {
            return;
        }
        let now = self.frame as u32;
        let mut resident = 0usize;
        let mut candidates: Vec<(u32, usize, bool)> = Vec::new();
        for (index, slot) in self.textures.iter().enumerate() {
            let Some(tex) = slot.tex.as_ref() else {
                continue;
            };
            if tex.source.is_none() || !tex.is_resident() {
                continue;
            }
            resident += tex.byte_len;
            let used = tex.used.get();
            if slot.fence == 0 && used != last_draw {
                candidates.push((now.wrapping_sub(used), index, false));
            }
        }
        self.paint_cache.collect_evictable_masks(
            &self.textures,
            last_draw,
            now,
            &mut resident,
            &mut candidates,
        );
        if resident <= self.texture_budget {
            return;
        }
        candidates.sort_unstable_by(|a, b| b.0.cmp(&a.0));
        let mut vacated_mask = false;
        for (_, index, is_mask) in candidates {
            if resident <= self.texture_budget {
                break;
            }
            if is_mask {
                let bytes = self.textures[index]
                    .tex
                    .as_ref()
                    .map_or(0, |tex| tex.byte_len);
                if bytes > 0 {
                    let slot = &mut self.textures[index];
                    slot.vacate();
                    slot.gen = ((slot.gen as u32 + 1) & TEX_GEN_MASK) as u16;
                    self.tex_free.push(index as u32);
                    resident = resident.saturating_sub(bytes);
                    vacated_mask = true;
                }
            } else if let Some(tex) = self.textures[index].tex.as_mut() {
                if tex.release() {
                    resident = resident.saturating_sub(tex.byte_len);
                }
            }
        }
        if vacated_mask {
            self.paint_cache.prune_dead_masks(&self.textures);
            // Bump `raster_revision` (for backend texture caches and per-handle
            // `DamageTracker::updated_textures` checks) without bumping
            // `resource_revision`, so evicting a mask unused in `last_draw`
            // does not force a full-screen repaint on an otherwise idle frame.
            self.bump_texture_content();
        }
    }

    /// Upload a self-contained IMG pak entry (spec op uploadImgEntry;
    /// framework/compiler/pak.ts layout: u16 w, u16 h, u8 format, u8 flags, u16 reserved,
    /// then the payload — for `INDEXED8` a 1024-byte palette then the pixel
    /// stream). Returns the texture handle, or -1 on malformed blobs.
    pub fn upload_img_entry(&mut self, blob: &[u8]) -> i32 {
        let Some((w, h, format, flags)) = parse_img_header(blob) else {
            return -1;
        };
        self.upload_texture_flags(&blob[8..], w, h, format, flags)
    }

    /// Decode ONE tile of a TILESET pak entry (spec op loadTileTexture; blob
    /// layout in spec.ts "TILESET pak entry") and upload it as an `INDEXED8`
    /// texture sharing the entry's palette. Returns the handle, or -1 for
    /// ABSENT tiles, SOLID tiles (the host reads the directory itself and
    /// draws those as plain RECTs — this op only materializes pixel-stream
    /// tiles), out-of-range indices and malformed blobs. Every offset/length
    /// read is bounds-checked: malformed blobs return -1, never panic.
    pub fn upload_tileset_tile(&mut self, blob: &[u8], index: u32) -> i32 {
        let Some(tile) = parse_tileset_tile(blob, index) else {
            return -1;
        };
        // Reassemble the upload_texture_flags INDEXED8 layout (palette, then
        // pixel stream) — palette and stream live at unrelated offsets in
        // the entry.
        let mut data = Vec::with_capacity(TEX_PALETTE_BYTES + tile.stream.len());
        data.extend_from_slice(tile.palette);
        data.extend_from_slice(tile.stream);
        let mut img_flags = 0u8;
        if tile.flags & spec::tileset::FLAG_RLE != 0 {
            img_flags |= spec::img::FLAG_RLE;
        }
        if tile.flags & spec::tileset::FLAG_LINEAR != 0 {
            img_flags |= spec::img::FLAG_LINEAR;
        }
        self.upload_texture_flags(
            &data,
            tile.tile_w,
            tile.tile_h,
            spec::tex_format::INDEXED8,
            img_flags,
        )
    }

    /// Overwrite a live `INDEXED8` texture's palette + pixels IN PLACE (the video
    /// plane's per-frame path: one texture for the whole session, so image
    /// bindings and the GE's texture pointer stay stable while the bytes
    /// change under them). `palette` must be exactly the 1024-byte CLUT and
    /// `pixels` exactly w*h index bytes for the texture's own dimensions —
    /// this never resizes or re-formats a slot. Returns false (and changes
    /// nothing) on stale handles, non-INDEXED8 textures, size mismatches, or a
    /// released package texture whose pixels cannot be decoded.
    /// Callers on the PSP must writeback the texture after (the GE samples
    /// RAM, not the dcache). While an in-flight submission reads the texture
    /// (`retain_textures`), the update writes new storage and the old storage
    /// stays unchanged until `release_textures`.
    pub fn update_texture_t8(&mut self, handle: i32, palette: &[u8], pixels: &[u8]) -> bool {
        let Some(slot) = tex_resolve(&self.textures, handle) else {
            return false;
        };
        let TexSlot {
            tex,
            fence,
            retained,
            ..
        } = &mut self.textures[slot as usize];
        let Some(tex) = tex.as_mut() else {
            return false;
        };
        if tex.format != spec::tex_format::INDEXED8 || palette.len() != TEX_PALETTE_BYTES {
            return false;
        }
        if pixels.len() != tex.byte_len || tex.palette.is_none() {
            return false;
        }
        if *fence != 0 {
            let replacement = Texture {
                data: core::cell::OnceCell::from(alloc::vec![0u128; tex.byte_len.div_ceil(16)]),
                source: None,
                used: core::cell::Cell::new(0),
                palette: Some(TexturePalette::Owned(alloc::vec![
                    0u128;
                    TEX_PALETTE_BYTES / 16
                ])),
                byte_len: tex.byte_len,
                w: tex.w,
                h: tex.h,
                format: tex.format,
                linear: tex.linear,
                revision: tex.revision,
            };
            retained.push((*fence, core::mem::replace(tex, replacement)));
            *fence = 0;
        }
        let Some(data) = tex.data_mut() else {
            return false;
        };
        let data = data.as_mut_ptr() as *mut u8;
        let Some(pal) = tex.palette.as_mut() else {
            return false;
        };
        let pal_ptr = pal.as_mut_ptr();
        unsafe {
            core::ptr::copy_nonoverlapping(palette.as_ptr(), pal_ptr, TEX_PALETTE_BYTES);
            core::ptr::copy_nonoverlapping(pixels.as_ptr(), data, tex.byte_len);
        }
        tex.revision = tex.revision.wrapping_add(1);
        self.bump_texture_content();
        true
    }

    /// Overwrite the rectangle `x, y, w, h` of a live non-T8 texture IN PLACE
    /// with `pixels`, `w * h` texels in the texture's own format, rows packed
    /// (a host's camera or video plane: the handle and its image bindings
    /// stay while the bytes change). Returns false, changing nothing, on
    /// stale handles, T8 textures, a rectangle outside the texture, a size
    /// mismatch or a released package texture whose pixels cannot be decoded.
    pub fn update_texture_rect(
        &mut self,
        handle: i32,
        x: u32,
        y: u32,
        w: u32,
        h: u32,
        pixels: &[u8],
    ) -> bool {
        let Some(slot) = tex_resolve(&self.textures, handle) else {
            return false;
        };
        let Some(tex) = self.textures[slot as usize].tex.as_mut() else {
            return false;
        };
        let bpp = match tex.format {
            spec::tex_format::BGR565 | spec::tex_format::RGB565 | spec::tex_format::ABGR4444 => {
                2usize
            }
            spec::tex_format::RGBA8 => 4usize,
            _ => return false,
        };
        if w == 0
            || h == 0
            || x.checked_add(w).is_none_or(|right| right > tex.w)
            || y.checked_add(h).is_none_or(|bottom| bottom > tex.h)
            || pixels.len() != w as usize * h as usize * bpp
        {
            return false;
        }
        let row_bytes = w as usize * bpp;
        let stride = tex.w as usize * bpp;
        let Some(data) = tex.data_mut() else {
            return false;
        };
        let base = data.as_mut_ptr() as *mut u8;
        for row in 0..h as usize {
            let offset = (y as usize + row) * stride + x as usize * bpp;
            // SAFETY: the rectangle lies inside the texture, whose storage
            // holds tex.h * stride bytes.
            unsafe {
                core::ptr::copy_nonoverlapping(
                    pixels.as_ptr().add(row * row_bytes),
                    base.add(offset),
                    row_bytes,
                );
            }
        }
        tex.revision = tex.revision.wrapping_add(1);
        self.bump_texture_content();
        true
    }

    /// Release a texture slot (spec op freeTexture): drop the pixels, bump
    /// the slot's generation so every outstanding copy of the handle goes
    /// stale (resolves to nothing, draws nothing), and push the slot on the
    /// LIFO free list. Stale/unknown handles are silent no-ops. Freeing a
    /// core-internal texture (a baked corner disc) is safe: the PaintCache
    /// re-validates its handles each use and re-bakes dead ones.
    pub fn free_texture(&mut self, handle: i32) {
        let Some(slot) = tex_resolve(&self.textures, handle) else {
            return;
        };
        let s = &mut self.textures[slot as usize];
        s.vacate();
        s.gen = ((s.gen as u32 + 1) & TEX_GEN_MASK) as u16;
        self.tex_free.push(slot);
        self.bump_raster_revision();
    }

    /// Mark texture storage that a deferred zero-copy submission of `frame`
    /// reads. Until `release_textures` reaches `frame`, freeing or
    /// overwriting one of these textures (`free_texture`, `update_texture_t8`,
    /// glyph-page replacement) moves its old storage aside, unchanged, rather
    /// than dropping or rewriting it. Stale handles are ignored.
    pub fn retain_textures(&mut self, frame: u64, handles: &[i32]) {
        if frame == 0 {
            return;
        }
        for &handle in handles {
            if let Some(slot) = tex_resolve(&self.textures, handle) {
                let slot = &mut self.textures[slot as usize];
                slot.fence = slot.fence.max(frame);
                self.texture_fence = self.texture_fence.max(frame);
            }
        }
    }

    /// Every submission of `frame` and earlier frames has retired: drop the
    /// storage retained for them and unpin the live textures they read.
    ///
    /// # Safety
    /// No device still reads storage pinned for `frame` or an earlier frame.
    pub unsafe fn release_textures(&mut self, frame: u64) {
        if self.texture_fence == 0 {
            return;
        }
        for slot in &mut self.textures {
            if slot.fence <= frame {
                slot.fence = 0;
            }
            slot.retained.retain(|(fence, _)| *fence > frame);
        }
        if self.texture_fence <= frame {
            self.texture_fence = 0;
        }
    }

    /// Bytes of freed or overwritten texture storage kept for in-flight
    /// submissions, excluding live pinned textures.
    pub fn retained_texture_bytes(&self) -> usize {
        self.textures
            .iter()
            .flat_map(|slot| &slot.retained)
            .map(|(_, texture)| {
                let pal_bytes = match texture.palette.as_ref() {
                    Some(TexturePalette::Owned(_)) => TEX_PALETTE_BYTES,
                    Some(TexturePalette::Static(_)) | None => 0,
                };
                texture.byte_len + pal_bytes
            })
            .sum()
    }

    /// Bind an uploaded texture to an image node. Handles are 0-based, so
    /// tex < 0 CLEARS the binding (node.tex = -1, the "none" sentinel);
    /// unknown/stale positive handles are ignored.
    pub fn set_image(&mut self, id: i32, tex: i32) {
        if tex >= 0 && tex_resolve(&self.textures, tex).is_none() {
            return;
        }
        let Some(slot) = self.tree.resolve(id) else {
            return;
        };
        let node = &mut self.tree.slots[slot as usize];
        if node.node_type == spec::NodeType::Image as u8 {
            node.tex = if tex < 0 { -1 } else { tex };
            node.sprite_frames = 0; // set_image reverts a sprite to a static image
            node.mesh = None;
        }
    }

    /// Bind an ANIMATED SPRITE to an image node: `atlas` is an uploaded texture
    /// holding a `cols`-wide grid of `frames` cells; the core auto-plays it,
    /// advancing one cell every `step` vblanks (drawn as a UV sub-rect of the
    /// atlas). `frames == 0` clears the sprite (back to a plain/no image). The
    /// animation is deterministic — frame = (Ui.frame - start) / step % frames —
    /// and starts at frame 0 the moment the node is displayed.
    pub fn set_sprite(&mut self, id: i32, atlas: i32, frames: u32, cols: u32, step: u32) {
        if atlas >= 0 && tex_resolve(&self.textures, atlas).is_none() {
            return;
        }
        let frame = self.frame;
        let Some(slot) = self.tree.resolve(id) else {
            return;
        };
        let node = &mut self.tree.slots[slot as usize];
        if node.node_type != spec::NodeType::Image as u8 {
            return;
        }
        node.mesh = None;
        if frames == 0 || atlas < 0 {
            node.sprite_frames = 0;
            node.tex = -1;
            return;
        }
        node.tex = atlas;
        node.sprite_frames = frames.min(u16::MAX as u32) as u16;
        node.sprite_cols = cols.clamp(1, u16::MAX as u32) as u16;
        node.sprite_step = step.clamp(1, u16::MAX as u32) as u16;
        node.sprite_start = frame;
    }

    /// Bind or update an indexed 2D textured triangle mesh on a view or image
    /// node (`spec::OP::setMesh`).
    pub fn set_mesh(&mut self, id: i32, tex: i32, data: &[u8]) {
        let Some(slot) = self.tree.resolve(id) else {
            return;
        };
        if self.tree.slots[slot as usize].node_type == spec::NodeType::Text as u8 {
            return;
        }
        if tex < 0 || data.is_empty() {
            self.tree.slots[slot as usize].mesh = None;
            return;
        }
        if tex_resolve(&self.textures, tex).is_none() {
            return;
        }
        if data.len() < 8 {
            return;
        }
        let vcount = u16::from_le_bytes([data[0], data[1]]) as usize;
        let icount = u16::from_le_bytes([data[2], data[3]]) as usize;
        let flags = u32::from_le_bytes([data[4], data[5], data[6], data[7]]);
        if vcount == 0 || icount == 0 {
            self.tree.slots[slot as usize].mesh = None;
            return;
        }
        if icount % 3 != 0
            || vcount > tree::MAX_MESH_VERTICES
            || icount > tree::MAX_MESH_INDICES
        {
            return;
        }
        let vert_bytes = vcount * 16;
        let idx_bytes = icount * 2;
        let expected_len = 8 + vert_bytes + idx_bytes;
        if data.len() != expected_len {
            return;
        }
        let vert_slice = &data[8..8 + vert_bytes];
        let idx_slice = &data[8 + vert_bytes..expected_len];
        for chunk in vert_slice.chunks_exact(4) {
            let bits = u32::from_le_bytes([chunk[0], chunk[1], chunk[2], chunk[3]]);
            if (bits & 0x7f80_0000) == 0x7f80_0000 {
                return;
            }
        }
        let reuse_indices = self.tree.slots[slot as usize]
            .mesh
            .as_ref()
            .is_some_and(|m| {
                #[cfg(target_endian = "little")]
                {
                    if m.indices.len() == icount && vcount >= m.vertices.len() {
                        let existing_bytes = unsafe {
                            core::slice::from_raw_parts(
                                m.indices.as_ptr().cast::<u8>(),
                                m.indices.len() * 2,
                            )
                        };
                        return existing_bytes == idx_slice;
                    }
                }
                false
            });
        if !reuse_indices {
            for chunk in idx_slice.chunks_exact(2) {
                let idx = u16::from_le_bytes([chunk[0], chunk[1]]) as usize;
                if idx >= vcount {
                    return;
                }
            }
        }
        let node = &mut self.tree.slots[slot as usize];
        let mesh = node.mesh.get_or_insert_with(|| {
            alloc::boxed::Box::new(tree::NodeMesh {
                tex,
                flags,
                cage_spec_id: 0,
                vertices: Vec::with_capacity(vcount),
                indices: Vec::with_capacity(icount),
            })
        });
        mesh.tex = tex;
        mesh.flags = flags;
        mesh.cage_spec_id = 0;
        mesh.vertices.clear();
        mesh.vertices.reserve(vcount.saturating_sub(mesh.vertices.capacity()));
        for chunk in vert_slice.chunks_exact(16) {
            mesh.vertices.push(tree::MeshVertex {
                x: f32::from_le_bytes([chunk[0], chunk[1], chunk[2], chunk[3]]),
                y: f32::from_le_bytes([chunk[4], chunk[5], chunk[6], chunk[7]]),
                u: f32::from_le_bytes([chunk[8], chunk[9], chunk[10], chunk[11]]),
                v: f32::from_le_bytes([chunk[12], chunk[13], chunk[14], chunk[15]]),
            });
        }
        if !reuse_indices {
            mesh.indices.clear();
            mesh.indices.reserve(icount.saturating_sub(mesh.indices.capacity()));
            for chunk in idx_slice.chunks_exact(2) {
                mesh.indices.push(u16::from_le_bytes([chunk[0], chunk[1]]));
            }
        }
    }

    /// Evaluate a generic 2D bilinear lattice cage + K-basis linear displacement
    /// skinning (`spec::OP::setMeshCage`, K <= 5) directly into a node's
    /// `NodeMesh`, eliminating per-vertex guest loops and duplicate wire copies.
    pub fn set_mesh_cage(&mut self, id: i32, tex: i32, spec: &[u8], params: &[u8]) {
        const MAX_GRID_DIM: usize = 16;
        const MAX_GRID_PTS: usize = MAX_GRID_DIM * MAX_GRID_DIM;
        const MAX_BASES: usize = 5;

        let Some(slot) = self.tree.resolve(id) else {
            return;
        };
        if self.tree.slots[slot as usize].node_type == spec::NodeType::Text as u8 {
            return;
        }
        if tex < 0 || spec.is_empty() {
            self.tree.slots[slot as usize].mesh = None;
            return;
        }
        if tex_resolve(&self.textures, tex).is_none() {
            return;
        }
        if spec.len() < 16 {
            return;
        }
        let vcount = u16::from_le_bytes([spec[0], spec[1]]) as usize;
        let icount = u16::from_le_bytes([spec[2], spec[3]]) as usize;
        let grid_cols = spec[4] as usize;
        let grid_rows = spec[5] as usize;
        let basis_count = spec[6] as usize;
        let cage_flags = spec[7];
        let mesh_flags = u32::from_le_bytes([spec[8], spec[9], spec[10], spec[11]]);
        let spec_id = u32::from_le_bytes([spec[12], spec[13], spec[14], spec[15]]);

        if vcount == 0
            || icount == 0
            || icount % 3 != 0
            || vcount > tree::MAX_MESH_VERTICES
            || icount > tree::MAX_MESH_INDICES
            || grid_cols < 2
            || grid_rows < 2
            || grid_cols > MAX_GRID_DIM
            || grid_rows > MAX_GRID_DIM
            || basis_count > MAX_BASES
        {
            return;
        }

        let grid_pts = grid_cols * grid_rows;
        let vert_stride = 28 + basis_count * 4;
        let vert_bytes = vcount * vert_stride;
        let idx_bytes = icount * 2;
        let expected_spec_len = 16 + vert_bytes + idx_bytes;
        if spec.len() != expected_spec_len {
            return;
        }

        let expected_param_floats = grid_pts * 2 + 2 + basis_count * 2 + 1;
        if params.len() < expected_param_floats * 4 {
            return;
        }

        let read_f32 = |buf: &[u8], off: usize| -> f32 {
            f32::from_le_bytes([buf[off], buf[off + 1], buf[off + 2], buf[off + 3]])
        };
        let mut gx = [0.0f32; MAX_GRID_PTS];
        let mut gy = [0.0f32; MAX_GRID_PTS];
        let mut p_off = 0usize;
        for i in 0..grid_pts {
            let x = read_f32(params, p_off);
            let y = read_f32(params, p_off + 4);
            if !x.is_finite() || !y.is_finite() {
                return;
            }
            gx[i] = x;
            gy[i] = y;
            p_off += 8;
        }
        let off_x = read_f32(params, p_off);
        let off_y = read_f32(params, p_off + 4);
        if !off_x.is_finite() || !off_y.is_finite() {
            return;
        }
        p_off += 8;
        let mut bvx = [0.0f32; MAX_BASES];
        let mut bvy = [0.0f32; MAX_BASES];
        for k in 0..basis_count {
            let vx = read_f32(params, p_off);
            let vy = read_f32(params, p_off + 4);
            if !vx.is_finite() || !vy.is_finite() {
                return;
            }
            bvx[k] = vx;
            bvy[k] = vy;
            p_off += 8;
        }
        let clamp_y = (cage_flags & 1) != 0;
        let clamp_max_y = read_f32(params, p_off);
        if clamp_y && !clamp_max_y.is_finite() {
            return;
        }

        let vert_slice = &spec[16..16 + vert_bytes];
        let idx_slice = &spec[16 + vert_bytes..expected_spec_len];
        let max_cell = grid_pts - grid_cols - 1;

        let reuse_static = spec_id != 0
            && self.tree.slots[slot as usize]
                .mesh
                .as_ref()
                .is_some_and(|m| {
                    m.cage_spec_id == spec_id
                        && m.vertices.len() == vcount
                        && m.indices.len() == icount
                });

        if !reuse_static {
            for v in 0..vcount {
                let base = v * vert_stride;
                let u = read_f32(vert_slice, base);
                let vv = read_f32(vert_slice, base + 4);
                let cell = u16::from_le_bytes([vert_slice[base + 8], vert_slice[base + 9]]) as usize;
                let w00 = read_f32(vert_slice, base + 12);
                let w10 = read_f32(vert_slice, base + 16);
                let w01 = read_f32(vert_slice, base + 20);
                let w11 = read_f32(vert_slice, base + 24);
                if cell >= max_cell
                    || !u.is_finite()
                    || !vv.is_finite()
                    || !w00.is_finite()
                    || !w10.is_finite()
                    || !w01.is_finite()
                    || !w11.is_finite()
                {
                    return;
                }
                for k in 0..basis_count {
                    if !read_f32(vert_slice, base + 28 + k * 4).is_finite() {
                        return;
                    }
                }
            }
            for chunk in idx_slice.chunks_exact(2) {
                let idx = u16::from_le_bytes([chunk[0], chunk[1]]) as usize;
                if idx >= vcount {
                    return;
                }
            }
        }

        let node = &mut self.tree.slots[slot as usize];
        let mesh = node.mesh.get_or_insert_with(|| {
            alloc::boxed::Box::new(tree::NodeMesh {
                tex,
                flags: mesh_flags,
                cage_spec_id: 0,
                vertices: Vec::with_capacity(vcount),
                indices: Vec::with_capacity(icount),
            })
        });
        mesh.tex = tex;
        mesh.flags = mesh_flags;
        mesh.cage_spec_id = spec_id;

        if !reuse_static {
            mesh.vertices.clear();
            mesh.vertices.reserve(vcount.saturating_sub(mesh.vertices.capacity()));
            for v in 0..vcount {
                let base = v * vert_stride;
                mesh.vertices.push(tree::MeshVertex {
                    x: 0.0,
                    y: 0.0,
                    u: read_f32(vert_slice, base),
                    v: read_f32(vert_slice, base + 4),
                });
            }
            mesh.indices.clear();
            mesh.indices.reserve(icount.saturating_sub(mesh.indices.capacity()));
            for chunk in idx_slice.chunks_exact(2) {
                mesh.indices.push(u16::from_le_bytes([chunk[0], chunk[1]]));
            }
        }

        let verts = &mut mesh.vertices;
        for i in 0..vcount {
            let base = i * vert_stride;
            let c00 = u16::from_le_bytes([vert_slice[base + 8], vert_slice[base + 9]]) as usize;
            let c01 = c00 + grid_cols;
            if c00 >= max_cell {
                return;
            }
            let w00 = read_f32(vert_slice, base + 12);
            let w10 = read_f32(vert_slice, base + 16);
            let w01 = read_f32(vert_slice, base + 20);
            let w11 = read_f32(vert_slice, base + 24);
            let mut x =
                gx[c00] * w00 + gx[c00 + 1] * w10 + gx[c01] * w01 + gx[c01 + 1] * w11 + off_x;
            let mut y =
                gy[c00] * w00 + gy[c00 + 1] * w10 + gy[c01] * w01 + gy[c01 + 1] * w11 + off_y;
            match basis_count {
                0 => {}
                1 => {
                    let b0 = read_f32(vert_slice, base + 28);
                    x += b0 * bvx[0];
                    y += b0 * bvy[0];
                }
                2 => {
                    let b0 = read_f32(vert_slice, base + 28);
                    let b1 = read_f32(vert_slice, base + 32);
                    x += b0 * bvx[0] + b1 * bvx[1];
                    y += b0 * bvy[0] + b1 * bvy[1];
                }
                3 => {
                    let b0 = read_f32(vert_slice, base + 28);
                    let b1 = read_f32(vert_slice, base + 32);
                    let b2 = read_f32(vert_slice, base + 36);
                    x += b0 * bvx[0] + b1 * bvx[1] + b2 * bvx[2];
                    y += b0 * bvy[0] + b1 * bvy[1] + b2 * bvy[2];
                }
                4 => {
                    let b0 = read_f32(vert_slice, base + 28);
                    let b1 = read_f32(vert_slice, base + 32);
                    let b2 = read_f32(vert_slice, base + 36);
                    let b3 = read_f32(vert_slice, base + 40);
                    x += b0 * bvx[0] + b1 * bvx[1] + b2 * bvx[2] + b3 * bvx[3];
                    y += b0 * bvy[0] + b1 * bvy[1] + b2 * bvy[2] + b3 * bvy[3];
                }
                _ => {
                    let b0 = read_f32(vert_slice, base + 28);
                    let b1 = read_f32(vert_slice, base + 32);
                    let b2 = read_f32(vert_slice, base + 36);
                    let b3 = read_f32(vert_slice, base + 40);
                    let b4 = read_f32(vert_slice, base + 44);
                    x += b0 * bvx[0] + b1 * bvx[1] + b2 * bvx[2] + b3 * bvx[3] + b4 * bvx[4];
                    y += b0 * bvy[0] + b1 * bvy[1] + b2 * bvy[2] + b3 * bvy[3] + b4 * bvy[4];
                }
            }
            if clamp_y && y > clamp_max_y {
                y = clamp_max_y;
            }
            verts[i].x = x;
            verts[i].y = y;
        }
    }

    /// Parse a styles.bin blob (spec.ts STYLE TABLE format). Replaces the
    /// current table. Returns false on bad magic/version.
    pub fn load_styles(&mut self, bytes: &[u8]) -> bool {
        match style::StyleTable::parse(bytes) {
            Some(t) => {
                self.styles = t;
                self.mark_layout_dirty();
                self.bump_raster_revision();
                true
            }
            None => false,
        }
    }

    /// Parse a font-atlas blob (spec.ts FONT ATLAS format) and register it at
    /// the slot in its header. Returns false on bad magic/version.
    pub fn load_font_atlas(&mut self, bytes: &[u8]) -> bool {
        let ok = self.fonts.load(bytes);
        if ok {
            let slot = bytes[12] as usize;
            self.font_atlas_loaded(slot);
        }
        ok
    }

    /// `load_font_atlas` for the blob at `range` of `storage`, which the
    /// caller keeps alive: the atlas reads its coverage cells from that
    /// storage in place (`text::Coverage`) instead of copying them.
    pub fn load_font_atlas_shared(
        &mut self,
        storage: alloc::rc::Rc<dyn AsRef<[u8]>>,
        range: core::ops::Range<usize>,
    ) -> bool {
        let Some(slot) = (*storage)
            .as_ref()
            .get(range.start + 12)
            .map(|slot| *slot as usize)
        else {
            return false;
        };
        let ok = self.fonts.load_shared(storage, range);
        if ok {
            self.font_atlas_loaded(slot);
        }
        ok
    }

    fn font_atlas_loaded(&mut self, slot: usize) {
        self.font_revisions[slot] = self.font_revisions[slot].wrapping_add(1);
        self.mark_layout_dirty();
        self.bump_raster_revision();
    }

    // ---- animation ---------------------------------------------------------

    /// Start a tween/spring on an animatable prop; `from` = current value.
    /// `easing` is a spec::Easing ordinal. Returns anim id, or -1 if the prop
    /// is not animatable. Layout-dirtying props relayout each animated frame.
    pub fn animate(
        &mut self,
        id: i32,
        prop: u8,
        to: f64,
        dur_ms: u32,
        easing: u8,
        delay_ms: u32,
    ) -> i32 {
        if !spec::is_animatable(prop) || easing > spec::Easing::SpringBouncy as u8 {
            return -1;
        }
        let Some(slot) = self.tree.resolve(id) else {
            return -1;
        };
        let kind = spec::PROP_VALUE_KIND[prop as usize];
        let is_color = kind == spec::value_kind::COLOR;
        let from = style::resolve_animated(&self.tree.slots[slot as usize], &self.styles, true)
            .get_bits(prop);
        let to_bits = prop_bits(kind, to);
        let nid = self.tree.slots[slot as usize].id(slot);
        if !is_color {
            let (f, t) = (f32::from_bits(from), f32::from_bits(to_bits));
            // SIZE_FULL sentinel (any negative width/height) is NOT animatable
            // per spec.ts: animate() to/from it is a no-op.
            if (prop == spec::prop::WIDTH || prop == spec::prop::HEIGHT) && (f < 0.0 || t < 0.0) {
                return -1;
            }
            // NaN endpoints (auto/unset) cannot tween — interp would hold NaN
            // for the whole duration. Snap: write the target directly as a
            // dynamic override (browser-style "transition from auto" snap).
            if f.is_nan() || t.is_nan() {
                self.anims.kill_for(nid, prop);
                let node = &mut self.tree.slots[slot as usize];
                tree::Node::remove_entry(&mut node.anim_values, prop);
                tree::Node::put_entry(&mut node.overrides, prop, to_bits);
                if spec::is_layout_dirtying(prop) {
                    self.mark_layout_style(slot);
                }
                return -1;
            }
        }
        let anim_id = self.anims.spawn(
            nid,
            prop,
            is_color,
            anim::TrackKind::Explicit,
            from,
            to_bits,
            dur_ms,
            easing,
            delay_ms,
            self.tick_hz,
        );
        if anim_id > 0 {
            let node = &mut self.tree.slots[slot as usize];
            tree::Node::put_entry(&mut node.anim_values, prop, from);
        }
        anim_id
    }

    /// Stable ids and reasons of tracks that completed in the latest tick.
    pub fn animation_completions(&self) -> &[anim::TrackCompletion] {
        self.anims.completions()
    }
    /// Drain completed tracks, including replacements or removals between ticks.
    pub fn drain_animation_completions(&mut self, receive: impl FnMut(anim::TrackCompletion)) {
        self.anims.drain_completions(receive);
    }

    /// Cancel a running animation (leaves the prop at its current value, as a
    /// dynamic override).
    pub fn cancel_anim(&mut self, anim_id: i32) {
        let Some(tslot) = self.anims.resolve(anim_id) else {
            return;
        };
        let (node_id, prop) = {
            let t = &self.anims.tracks[tslot as usize];
            (t.node, t.prop)
        };
        if let Some(slot) = self.tree.resolve(node_id) {
            let node = &mut self.tree.slots[slot as usize];
            if let Some(cur) = tree::Node::find_entry(&node.anim_values, prop) {
                tree::Node::put_entry(&mut node.overrides, prop, cur);
                tree::Node::remove_entry(&mut node.anim_values, prop);
            }
        }
        self.anims.kill(tslot);
    }

    // ---- focus -------------------------------------------------------------

    /// Move focus to `id` (0 clears). Applies the `focus:` style variant
    /// natively — zero JS runs on focus change. Variant swaps run through the
    /// record's transition block like `set_style`.
    pub fn set_focus(&mut self, id: i32) {
        let target = if id == 0 {
            0
        } else if self.tree.resolve(id).is_some() {
            id
        } else {
            return;
        };
        if target == self.focused {
            return;
        }
        let old_focused = self.focused;
        self.focused = target;
        if let Some(slot) = self.tree.resolve(old_focused) {
            let old = style::resolve_animated(&self.tree.slots[slot as usize], &self.styles, true);
            self.tree.slots[slot as usize].focused = false;
            self.retarget(slot, &old, true);
            self.mark_layout_style(slot);
        }
        if let Some(slot) = self.tree.resolve(target) {
            let old = style::resolve_animated(&self.tree.slots[slot as usize], &self.styles, true);
            self.tree.slots[slot as usize].focused = true;
            self.retarget(slot, &old, true);
            self.mark_layout_style(slot);
        }
    }

    /// The node under the pointer (spec op setHover, input.pointer): it and
    /// its ancestors take their `hover:` variant, as CSS `:hover` applies to
    /// the ancestors of the element under the pointer; 0 or a stale id
    /// clears. A node whose record has no `hover:` variant flips its flag
    /// without retargeting, so moving across it never restarts a transition.
    pub fn set_hover(&mut self, id: i32) {
        let mut chain = Vec::new();
        let mut at = if id == 0 { None } else { self.tree.resolve(id) };
        while let Some(slot) = at {
            let node = &self.tree.slots[slot as usize];
            chain.push(node.id(slot));
            at = if node.parent == 0 { None } else { self.tree.resolve(node.parent) };
        }
        if chain == self.hovered {
            return;
        }
        let old = core::mem::replace(&mut self.hovered, chain);
        for &id in &old {
            if !self.hovered.contains(&id) {
                self.set_hovered_flag(id, false);
            }
        }
        for index in 0..self.hovered.len() {
            let id = self.hovered[index];
            if !old.contains(&id) {
                self.set_hovered_flag(id, true);
            }
        }
    }

    /// The system cursor for the pointer (spec::Cursor ordinal): the first
    /// `cursor` set along the hovered chain, node first; Default when no
    /// node under the pointer sets one. Hosts with input.pointer read it
    /// after each frame and show the matching OS cursor.
    pub fn hover_cursor(&self) -> u8 {
        for &id in &self.hovered {
            if let Some(slot) = self.tree.resolve(id) {
                let cursor = style::resolve(&self.tree.slots[slot as usize], &self.styles, true).cursor;
                if cursor != spec::Cursor::Inherit as u8 {
                    return cursor;
                }
            }
        }
        spec::Cursor::Default as u8
    }

    fn set_hovered_flag(&mut self, id: i32, hovered: bool) {
        let Some(slot) = self.tree.resolve(id) else {
            return;
        };
        if self.tree.slots[slot as usize].hovered == hovered {
            return;
        }
        let has_hover = self
            .styles
            .record(self.tree.slots[slot as usize].style_id)
            .is_some_and(|r| !r.hover.is_empty());
        if !has_hover {
            self.tree.slots[slot as usize].hovered = hovered;
            return;
        }
        let old = style::resolve_animated(&self.tree.slots[slot as usize], &self.styles, true);
        self.tree.slots[slot as usize].hovered = hovered;
        self.retarget(slot, &old, true);
        self.mark_layout_style(slot);
    }

    /// Rounded layout box of a node after pending layout settles, as four
    /// little-endian f32 (x, y relative to the parent, w, h); empty for a
    /// missing node (spec op layoutOf).
    pub fn layout_rect_bytes(&mut self, id: i32) -> Vec<u8> {
        if self.layout.needs() {
            layout::relayout(&mut self.tree, &self.styles, &self.fonts, &mut self.layout);
        }
        let Some((x, y, w, h)) = self.layout_of(id) else {
            return Vec::new();
        };
        let mut out = Vec::with_capacity(16);
        for value in [x, y, w, h] {
            out.extend_from_slice(&value.to_le_bytes());
        }
        out
    }

    /// Set the `active:` pressed state (same native variant machinery as
    /// focus; spec op 26 — the JS input layer holds it while the press
    /// button is down).
    pub fn set_active(&mut self, id: i32, active: bool) {
        let Some(slot) = self.tree.resolve(id) else {
            return;
        };
        if self.tree.slots[slot as usize].active == active {
            return;
        }
        // A record without an `active:` variant cannot change the resolved
        // style — flip the flag without retargeting, so a press/release never
        // restarts in-flight transitions (CSS :active semantics).
        let has_active = self
            .styles
            .record(self.tree.slots[slot as usize].style_id)
            .is_some_and(|r| !r.active.is_empty());
        if !has_active {
            self.tree.slots[slot as usize].active = active;
            return;
        }
        let old = style::resolve_animated(&self.tree.slots[slot as usize], &self.styles, true);
        self.tree.slots[slot as usize].active = active;
        self.retarget(slot, &old, true);
        self.mark_layout_style(slot);
    }

    // ---- virtual cursor (spec ops 27..29, input.cursor capability) ---------

    /// Topmost node at a logical point (spec op hitTest; see draw::hit_test
    /// for the exact semantics — layout boxes, paint order, clips). Returns
    /// the generation-tagged id, or 0. Relayouts first if dirty so mid-frame
    /// queries (the cursor moves before this frame's mutations settle) see
    /// current geometry — layout is a pure function of the tree, so running
    /// it early never changes what the next `draw()` shows.
    pub fn hit_test(&mut self, x: f32, y: f32) -> i32 {
        if self.layout.needs() {
            layout::relayout(&mut self.tree, &self.styles, &self.fonts, &mut self.layout);
        }
        draw::hit_point(
            &self.tree,
            &self.styles,
            spec::ROOT_ID,
            self.layout.viewport,
            x,
            y,
            true,
            self.stable_motion_paint,
        )
    }

    /// `hit_test`'s bounds-only twin (spec op hitTestBounds): pure layout
    /// containers claim their box — the touch hit FACT resolver (see
    /// draw::hit_test_bounds). Same relayout-if-dirty rule.
    pub fn hit_test_bounds(&mut self, x: f32, y: f32) -> i32 {
        if self.layout.needs() {
            layout::relayout(&mut self.tree, &self.styles, &self.fonts, &mut self.layout);
        }
        draw::hit_point(
            &self.tree,
            &self.styles,
            spec::ROOT_ID,
            self.layout.viewport,
            x,
            y,
            false,
            self.stable_motion_paint,
        )
    }

    pub fn hit_test_auxiliary(&mut self, x: f32, y: f32) -> i32 {
        let Some(auxiliary) = self.auxiliary.as_mut() else {
            return 0;
        };
        if auxiliary.layout.needs() {
            layout::relayout_root(
                &mut self.tree,
                &self.styles,
                &self.fonts,
                &mut auxiliary.layout,
                auxiliary.root,
            );
        }
        draw::hit_point(
            &self.tree,
            &self.styles,
            auxiliary.root,
            auxiliary.layout.viewport,
            x,
            y,
            true,
            self.stable_motion_paint,
        )
    }

    pub fn hit_test_bounds_auxiliary(&mut self, x: f32, y: f32) -> i32 {
        let Some(auxiliary) = self.auxiliary.as_mut() else {
            return 0;
        };
        if auxiliary.layout.needs() {
            layout::relayout_root(
                &mut self.tree,
                &self.styles,
                &self.fonts,
                &mut auxiliary.layout,
                auxiliary.root,
            );
        }
        draw::hit_point(
            &self.tree,
            &self.styles,
            auxiliary.root,
            auxiliary.layout.viewport,
            x,
            y,
            false,
            self.stable_motion_paint,
        )
    }

    /// Resolve the touch hit facts for this frame's packed contacts (frame()
    /// argument 4; docs/TOUCH.md). A NEW contact id is bounds-hit ONCE
    /// against the committed layout and the node id is carried until the id
    /// lifts — hosts call this right before the guest frame, so the guest
    /// never issues a hit query on the touch path. Returns the number of
    /// entries written to `out` (parallel to `packed`, capped at 8).
    pub fn touch_hits(&mut self, packed: &[u32], out: &mut [i32; 8]) -> usize {
        if self.layout.needs() {
            layout::relayout(&mut self.tree, &self.styles, &self.fonts, &mut self.layout);
        }
        let screen = self.layout.viewport;
        let snap = self.stable_motion_paint;
        let tree = &self.tree;
        let styles = &self.styles;
        self.touch_table.resolve(packed, out, |x, y| {
            draw::hit_point(tree, styles, spec::ROOT_ID, screen, x, y, false, snap)
        })
    }

    pub fn touch_hits_auxiliary(&mut self, packed: &[u32], out: &mut [i32; 8]) -> usize {
        let Some(auxiliary) = self.auxiliary.as_mut() else {
            return 0;
        };
        if auxiliary.layout.needs() {
            layout::relayout_root(
                &mut self.tree,
                &self.styles,
                &self.fonts,
                &mut auxiliary.layout,
                auxiliary.root,
            );
        }
        let root = auxiliary.root;
        let screen = auxiliary.layout.viewport;
        let snap = self.stable_motion_paint;
        let tree = &self.tree;
        let styles = &self.styles;
        auxiliary.touch_table.resolve(packed, out, |x, y| {
            draw::hit_point(tree, styles, root, screen, x, y, false, snap)
        })
    }

    /// Bind the virtual cursor sprite (spec op setCursor): an uploaded
    /// texture drawn last every frame at the cursor position, offset by
    /// (hot_x, hot_y). tex < 0 or a stale handle hides the cursor; w/h <= 0
    /// draw at the texture's own pixel size.
    pub fn set_cursor(&mut self, tex: i32, hot_x: f32, hot_y: f32, w: f32, h: f32) {
        self.cursor_tex = if tex >= 0 && tex_resolve(&self.textures, tex).is_some() {
            tex
        } else {
            -1
        };
        self.cursor_hot = (hot_x, hot_y);
        self.cursor_size = (w.max(0.0), h.max(0.0));
    }

    /// Move the cursor hotspot (spec op setCursorPos), logical px. Clamped
    /// to the DrawList's i16-safe coordinate range.
    pub fn set_cursor_pos(&mut self, x: f32, y: f32) {
        self.cursor_pos = (x.clamp(-32000.0, 32000.0), y.clamp(-32000.0, 32000.0));
    }

    // ---- frame -------------------------------------------------------------

    /// Advance one frame: tick animations by exactly one `set_tick_rate`
    /// step, step physics worlds against current layout, then re-run layout
    /// if dirty. Call once per vblank, BEFORE `draw()`.
    pub fn tick(&mut self) {
        self.ticked = true;
        if self.paused {
            if !self.step_pending {
                return;
            }
            self.step_pending = false;
        }
        self.frame = self.frame.wrapping_add(1);
        // Advance every live track (index loop: tracks may be killed inside).
        for tslot in 0..self.anims.tracks.len() as u32 {
            if !self.anims.tracks[tslot as usize].alive {
                continue;
            }
            let (value, done) = self.anims.tracks[tslot as usize].step(self.dt);
            let (node_id, prop, kind, to) = {
                let t = &self.anims.tracks[tslot as usize];
                (t.node, t.prop, t.kind, t.to)
            };
            let Some(slot) = self.tree.resolve(node_id) else {
                self.anims.finish(tslot, anim::CompletionReason::Dropped);
                continue;
            };
            let node = &mut self.tree.slots[slot as usize];
            if done {
                match kind {
                    // Transition target == the new resolved value: drop the
                    // anim entry and the style shows through seamlessly.
                    anim::TrackKind::Transition => {
                        tree::Node::remove_entry(&mut node.anim_values, prop)
                    }
                    // Explicit animate(): the final value persists as a
                    // dynamic override.
                    anim::TrackKind::Explicit => {
                        tree::Node::remove_entry(&mut node.anim_values, prop);
                        tree::Node::put_entry(&mut node.overrides, prop, to);
                    }
                }
                self.anims.finish(tslot, anim::CompletionReason::Ended);
            } else {
                tree::Node::put_entry(&mut node.anim_values, prop, value);
            }
            if spec::is_layout_dirtying(prop) {
                self.mark_layout_style(slot);
            }
        }
        self.anims.publish_completions();
        self.tick_timelines();
        if let Some(physics) = self.physics.as_mut().filter(|physics| !physics.is_idle()) {
            // Anchors and node colliders read layout, so it must be current.
            if self.layout.needs() {
                layout::relayout(&mut self.tree, &self.styles, &self.fonts, &mut self.layout);
            }
            if let Some(auxiliary) = self.auxiliary.as_mut() {
                if auxiliary.layout.needs() {
                    layout::relayout_root(
                        &mut self.tree,
                        &self.styles,
                        &self.fonts,
                        &mut auxiliary.layout,
                        auxiliary.root,
                    );
                }
            }
            let aux_root = self.auxiliary.as_ref().map_or(0, |auxiliary| auxiliary.root);
            physics.step(self.dt, &mut self.tree, aux_root);
        }
        if self.layout.needs() {
            layout::relayout(&mut self.tree, &self.styles, &self.fonts, &mut self.layout);
        }
    }

    // ---- physics (ui.physics; contracts/spec/physics.ts) ----------------------

    /// Install the physics engine (`pocket-physics`). Programs install it
    /// before boot; the runtime admits `ui.physics` only when one is
    /// installed. Replacing an engine drops its worlds without releasing
    /// their views, so install it before the first physics op.
    pub fn set_physics(&mut self, physics: alloc::boxed::Box<dyn Physics>) {
        self.physics = Some(physics);
    }

    /// Whether a physics engine is installed.
    pub fn has_physics(&self) -> bool {
        self.physics.is_some()
    }

    /// `physicsCreate(kind, params)` → handle, or 0 (always 0 without an
    /// installed engine).
    pub fn physics_create(&mut self, kind: u32, params: &[f64]) -> i32 {
        self.physics.as_mut().map_or(0, |physics| physics.create(kind, params))
    }

    /// `physicsApply(records)`.
    pub fn physics_apply(&mut self, records: &[f64]) {
        if let Some(physics) = self.physics.as_mut() {
            physics.apply(records);
        }
    }

    /// `physicsDestroy(handle)`.
    pub fn physics_destroy(&mut self, handle: i32) {
        if let Some(physics) = self.physics.as_mut() {
            physics.destroy(handle, &mut self.tree);
        }
    }

    /// `physicsEvents()`: move the pending records into `out`.
    pub fn physics_take_events(&mut self, out: &mut Vec<f64>) {
        match self.physics.as_mut() {
            Some(physics) => physics.take_events(out),
            None => out.clear(),
        }
    }

    /// Whether `physicsEvents()` would return records.
    pub fn physics_has_events(&self) -> bool {
        self.physics.as_ref().is_some_and(|physics| physics.has_events())
    }

    /// `physicsQuery(query, handle, a, b, c, d)`; 0 without an installed
    /// engine, as for a stale handle.
    pub fn physics_query(&self, query: u32, handle: i32, a: f64, b: f64, c: f64, d: f64) -> f64 {
        self.physics
            .as_ref()
            .map_or(0.0, |physics| physics.query(query, handle, a, b, c, d))
    }

    // The wire form the C ABI hosts cross: packed little-endian Float64
    // fields, whatever the host's own byte order. A trailing partial field is
    // ignored.

    /// `physicsCreate(kind, params)` from its wire bytes.
    pub fn physics_create_wire(&mut self, kind: u32, bytes: &[u8]) -> i32 {
        self.physics_create(kind, &wire_f64s(bytes))
    }

    /// `physicsApply(records)` from its wire bytes.
    pub fn physics_apply_wire(&mut self, bytes: &[u8]) {
        self.physics_apply(&wire_f64s(bytes));
    }

    /// `physicsEvents()` as wire bytes: `out` is replaced by the pending
    /// records, and stays empty when there are none.
    pub fn physics_take_events_wire(&mut self, out: &mut Vec<u8>) {
        out.clear();
        let Some(physics) = self.physics.as_mut().filter(|physics| physics.has_events()) else {
            return;
        };
        let mut words = Vec::new();
        physics.take_events(&mut words);
        out.reserve(words.len() * 8);
        for word in words {
            out.extend_from_slice(&word.to_le_bytes());
        }
    }

    /// Advance every playing baked timeline one frame and write the sampled
    /// values into the nodes' `anim_values`. Instances of one node are
    /// processed as one contiguous batch so CSS comma-list precedence holds:
    /// the LAST animation currently writing a prop wins; an animation that is
    /// not applying (delay without backwards fill / finished without forwards
    /// fill) yields to earlier list entries, and the prop entry is dropped
    /// when nothing writes it.
    fn tick_timelines(&mut self) {
        use spec::style_table as st;
        // (prop, Some(bits) = write | None = drop) fold buffer, list order.
        let mut writes: Vec<(u8, Option<u32>)> = Vec::new();
        let mut i = 0usize;
        while i < self.timelines.len() {
            if !self.timelines[i].alive {
                i += 1;
                continue;
            }
            let node_id = self.timelines[i].node;
            let mut end = i;
            while end < self.timelines.len() && self.timelines[end].node == node_id {
                end += 1;
            }
            let Some(slot) = self.tree.resolve(node_id) else {
                for inst in &mut self.timelines[i..end] {
                    inst.alive = false;
                }
                i = end;
                continue;
            };
            writes.clear();
            for j in i..end {
                let inst = &mut self.timelines[j];
                if !inst.alive {
                    continue;
                }
                let Some(tl) = self.styles.anims.get(inst.anim as usize) else {
                    inst.alive = false;
                    continue;
                };
                let t_abs = if inst.loop_frames > 0 {
                    inst.clock % inst.loop_frames as u32
                } else {
                    inst.clock
                };
                inst.clock = inst.clock.wrapping_add(1);
                let rel = t_abs as i64 - tl.delay_frames as i64;
                let total = tl.period_frames as i64 * tl.iterations as i64; // 0 = infinite
                for track in &tl.tracks {
                    let is_color =
                        spec::PROP_VALUE_KIND[track.prop as usize] == spec::value_kind::COLOR;
                    let value: Option<u32> = if rel < 0 {
                        (tl.fill & st::ANIM_FILL_BACKWARDS != 0)
                            .then(|| anim::sample_track(track, 0, is_color))
                    } else if tl.iterations != 0 && rel >= total {
                        (tl.fill & st::ANIM_FILL_FORWARDS != 0)
                            .then(|| anim::sample_track(track, tl.period_frames as u32, is_color))
                    } else {
                        let lt = (rel % tl.period_frames as i64) as u32;
                        Some(anim::sample_track(track, lt, is_color))
                    };
                    match writes.iter_mut().find(|(p, _)| *p == track.prop) {
                        // Later list entries override — but only while writing.
                        Some(entry) => {
                            if value.is_some() {
                                entry.1 = value;
                            }
                        }
                        None => writes.push((track.prop, value)),
                    }
                }
            }
            let mut layout_changed = false;
            {
                let node = &mut self.tree.slots[slot as usize];
                for &(prop, value) in &writes {
                    let prev = tree::Node::find_entry(&node.anim_values, prop);
                    match value {
                        Some(bits) => {
                            if prev != Some(bits) {
                                tree::Node::put_entry(&mut node.anim_values, prop, bits);
                                layout_changed |= spec::is_layout_dirtying(prop);
                            }
                        }
                        None => {
                            if prev.is_some() {
                                tree::Node::remove_entry(&mut node.anim_values, prop);
                                layout_changed |= spec::is_layout_dirtying(prop);
                            }
                        }
                    }
                }
            }
            if layout_changed {
                self.mark_layout_style(slot);
            }
            i = end;
        }
        self.timelines.retain(|t| t.alive);
    }

    /// After a style application on `slot`: stop the node's playing timelines
    /// and start the new record's animation block (if any) from frame 0.
    fn restart_timelines(&mut self, slot: u32) {
        let node_id = self.tree.slots[slot as usize].id(slot);
        for inst in self.timelines.iter_mut() {
            if inst.alive && inst.node == node_id {
                inst.alive = false;
            }
        }
        let style_id = self.tree.slots[slot as usize].style_id;
        let Some(animation) = self
            .styles
            .record(style_id)
            .and_then(|r| r.animation.clone())
        else {
            return;
        };
        for &aid in &animation.anims {
            if (aid as usize) < self.styles.anims.len() {
                self.timelines.push(TimelineInst {
                    alive: true,
                    node: node_id,
                    anim: aid,
                    clock: 0,
                    loop_frames: animation.loop_frames,
                });
            }
        }
    }

    /// Solve pending layout for both outputs now. `draw` and `draw_auxiliary`
    /// solve on demand; a host that times layout apart from the DrawList
    /// build calls this first.
    pub fn relayout_outputs(&mut self) {
        if self.layout.needs() {
            layout::relayout(&mut self.tree, &self.styles, &self.fonts, &mut self.layout);
        }
        if let Some(auxiliary) = self.auxiliary.as_mut() {
            if auxiliary.layout.needs() {
                layout::relayout_root(
                    &mut self.tree,
                    &self.styles,
                    &self.fonts,
                    &mut auxiliary.layout,
                    auxiliary.root,
                );
            }
        }
    }

    /// Walk the tree into the DrawList (spec.ts DRAWLIST format) and return
    /// it. Output is valid until the next mutating call.
    pub fn draw(&mut self) -> &DrawList {
        self.evict_textures();
        self.draw_list.stable_motion_paint = self.stable_motion_paint;
        self.fonts.stream_begin(self.frame);
        if self.layout.needs() {
            layout::relayout(&mut self.tree, &self.styles, &self.fonts, &mut self.layout);
        }
        // Cursor sprite quad: resolved here so a texture freed after
        // set_cursor simply stops drawing (generation-tagged handles).
        let cursor = if self.cursor_tex >= 0 {
            tex_resolve(&self.textures, self.cursor_tex)
                .and_then(|slot| self.textures[slot as usize].tex.as_ref())
                .map(|t| {
                    let w = if self.cursor_size.0 > 0.0 {
                        self.cursor_size.0
                    } else {
                        t.w as f32
                    };
                    let h = if self.cursor_size.1 > 0.0 {
                        self.cursor_size.1
                    } else {
                        t.h as f32
                    };
                    (
                        self.cursor_tex as u32,
                        self.cursor_pos.0 - self.cursor_hot.0,
                        self.cursor_pos.1 - self.cursor_hot.1,
                        w,
                        h,
                    )
                })
        } else {
            None
        };
        let (target, drawn, provider_stale) = draw::build(
            &self.tree,
            &self.styles,
            &self.fonts,
            &self.font_revisions,
            self.frame,
            self.layout.viewport,
            &mut self.textures,
            &mut self.tex_free,
            &mut self.paint_cache,
            self.raster_density,
            &mut self.draw_list,
            self.inspect_id,
            self.inspect_drawn,
            cursor,
        );
        let (mut target, mut drawn) = (target, drawn);
        if provider_stale {
            // A paint-only transform change (rotate/scale never relayout)
            // left some text node's recorded provider stale. Re-decide and
            // REPAINT within this same draw — the frame that leaves here is
            // always provider-correct. One retry suffices: the draw walk
            // and layout build share one gate (Resolved::declares_transform
            // accumulated down identical recursions), so the rebuilt record
            // matches the repaint's expectation by construction.
            self.mark_layout_dirty();
            layout::relayout(&mut self.tree, &self.styles, &self.fonts, &mut self.layout);
            let retry = draw::build(
                &self.tree,
                &self.styles,
                &self.fonts,
                &self.font_revisions,
                self.frame,
                self.layout.viewport,
                &mut self.textures,
                &mut self.tex_free,
                &mut self.paint_cache,
                self.raster_density,
                &mut self.draw_list,
                self.inspect_id,
                self.inspect_drawn,
                cursor,
            );
            target = retry.0;
            drawn = retry.1;
            debug_assert!(!retry.2, "provider gate must be stable after re-decision");
        }
        self.inspect_drawn = drawn;
        if self.inspect_id != 0 {
            self.inspect_rect = target;
        }
        &self.draw_list
    }

    /// Return the DrawList most recently produced by [`draw`](Self::draw)
    /// without rebuilding it. Transactional render hosts use this to replay
    /// several dirty strips from one stable frame snapshot.
    pub fn current_draw_list(&self) -> &DrawList {
        &self.draw_list
    }

    /// Build the auxiliary output DrawList for the current frame. Returns
    /// None until the host creates the auxiliary surface before guest mount.
    pub fn draw_auxiliary(&mut self) -> Option<&DrawList> {
        let auxiliary = self.auxiliary.as_mut()?;
        if auxiliary.layout.needs() {
            layout::relayout_root(
                &mut self.tree,
                &self.styles,
                &self.fonts,
                &mut auxiliary.layout,
                auxiliary.root,
            );
        }
        auxiliary.draw_list.stable_motion_paint = self.stable_motion_paint;
        let (target, drawn, provider_stale) = draw::build_root(
            &self.tree,
            &self.styles,
            &self.fonts,
            &self.font_revisions,
            self.frame,
            auxiliary.root,
            auxiliary.layout.viewport,
            &mut self.textures,
            &mut self.tex_free,
            &mut self.paint_cache,
            self.raster_density,
            &mut auxiliary.draw_list,
            self.inspect_id,
            auxiliary.inspect_drawn,
            None,
        );
        let (mut target, mut drawn) = (target, drawn);
        if provider_stale {
            auxiliary.layout.invalidate_measurements();
            layout::relayout_root(
                &mut self.tree,
                &self.styles,
                &self.fonts,
                &mut auxiliary.layout,
                auxiliary.root,
            );
            let retry = draw::build_root(
                &self.tree,
                &self.styles,
                &self.fonts,
                &self.font_revisions,
                self.frame,
                auxiliary.root,
                auxiliary.layout.viewport,
                &mut self.textures,
                &mut self.tex_free,
                &mut self.paint_cache,
                self.raster_density,
                &mut auxiliary.draw_list,
                self.inspect_id,
                auxiliary.inspect_drawn,
                None,
            );
            target = retry.0;
            drawn = retry.1;
            debug_assert!(!retry.2, "provider gate must be stable after re-decision");
        }
        auxiliary.inspect_drawn = drawn;
        if target.is_some() {
            self.inspect_rect = target;
        }
        Some(&auxiliary.draw_list)
    }

    pub fn current_auxiliary_draw_list(&self) -> Option<&DrawList> {
        self.auxiliary.as_ref().map(|surface| &surface.draw_list)
    }

    /// Install (or clear) a native text measurer (text::MeasureFn). Native-
    /// text backends (docs/BACKENDS.md) call this BEFORE the guest mounts:
    /// every text leaf's metrics change provider, so the layout tree is
    /// rebuilt. Fixed-function hosts never call this, so goldens are
    /// unaffected.
    pub fn set_text_measure(&mut self, f: Option<text::MeasureFn>) {
        self.fonts.set_native_measure(f);
        self.mark_layout_dirty();
    }

    /// Install (or clear) a native line wrapper (text::WrapFn) next to the
    /// measurer — OP wrapText then returns the host's break positions.
    /// A pure query: no layout state depends on it.
    pub fn set_text_wrap(&mut self, f: Option<text::WrapFn>) {
        self.fonts.set_native_wrap(f);
    }

    /// Resize the logical viewport (root node + layout bounds + draw clip).
    /// Defaults to the PSP's 480x272; resizable hosts call this with their
    /// surface size. Values are clamped to the DrawList's i16 coordinate
    /// range. PSP/wasm hosts never call this, so goldens are unaffected.
    pub fn set_viewport(&mut self, w: f32, h: f32) {
        let w = w.clamp(1.0, 32000.0);
        let h = h.clamp(1.0, 32000.0);
        if self.layout.viewport == (w, h) {
            return;
        }
        self.layout.viewport = (w, h);
        self.set_prop(spec::ROOT_ID, spec::prop::WIDTH, w as f64);
        self.set_prop(spec::ROOT_ID, spec::prop::HEIGHT, h as f64);
    }

    /// The current logical viewport (w, h) in px.
    pub fn viewport(&self) -> (f32, f32) {
        self.layout.viewport
    }

    // ---- introspection (hosts/backends/tests; not spec ops) -----------------

    /// Currently focused node id (0 = none).
    pub fn focused(&self) -> i32 {
        self.focused
    }

    /// cmap-miss count (unmapped codepoints rendered as tofu).
    pub fn glyph_misses(&self) -> u32 {
        self.fonts.misses.get()
    }

    /// Layout work of the main and auxiliary outputs since the last reset.
    #[cfg(feature = "counters")]
    pub fn layout_counters(&self) -> counters::LayoutCounters {
        let mut counts = self.layout.counters;
        if let Some(auxiliary) = &self.auxiliary {
            counts.add(auxiliary.layout.counters);
        }
        counts
    }

    /// Clear the layout totals; the live Taffy node count is kept.
    #[cfg(feature = "counters")]
    pub fn reset_counters(&mut self) {
        self.layout.counters.reset();
        if let Some(auxiliary) = &mut self.auxiliary {
            auxiliary.layout.counters.reset();
        }
    }

    /// Rebuild the next layout with a fresh Taffy tree. Differential tests use
    /// this to compare retained synchronization with a full rebuild.
    #[cfg(feature = "counters")]
    #[doc(hidden)]
    pub fn force_layout_rebuild_for_validation(&mut self) {
        self.layout.force_rebuild_for_validation();
        if let Some(auxiliary) = &mut self.auxiliary {
            auxiliary.layout.force_rebuild_for_validation();
        }
    }

    // ---- DevTools ops (spec ops 18..22, docs/DEVTOOLS.md) ------------------------

    /// Set (0 = clear) the inspected node. The next `draw()` that paints it
    /// captures its world AABB and appends the highlight overlay on top.
    pub fn debug_inspect(&mut self, id: i32) {
        self.inspect_id = id;
        self.inspect_rect = None;
        // Keep inspect_drawn: switching targets glides the box from the old
        // node to the new one. Clearing (id 0) hides it via the draw path.
        if id == 0 {
            self.inspect_drawn = None;
        }
    }

    /// Arm a capture of the text runs painted inside node `root`'s subtree
    /// on the next draw of `surface` (0 the primary output, 1 the auxiliary
    /// one); `root` 0 reads the whole surface. Returns false for a surface
    /// this Ui does not have or a node it does not hold.
    pub fn capture_texts(&mut self, surface: u32, root: i32) -> bool {
        if root != 0 && self.tree.resolve(root).is_none() {
            return false;
        }
        match surface {
            0 => self.draw_list.capture_texts = if root == 0 { spec::ROOT_ID } else { root },
            1 => match self.auxiliary.as_mut() {
                Some(auxiliary) => {
                    auxiliary.draw_list.capture_texts =
                        if root == 0 { auxiliary.root } else { root }
                }
                None => return false,
            },
            _ => return false,
        }
        true
    }

    /// The last capture of `surface`, one painted text run per line:
    /// `x,y,w,h` (whole px of its visible box), a tab, then the text with
    /// tabs and line breaks as spaces. Empty until a capture completes.
    pub fn captured_texts(&self, surface: u32) -> alloc::string::String {
        use core::fmt::Write;
        let list = match surface {
            0 => &self.draw_list,
            1 => match self.auxiliary.as_ref() {
                Some(auxiliary) => &auxiliary.draw_list,
                None => return alloc::string::String::new(),
            },
            _ => return alloc::string::String::new(),
        };
        let mut out = alloc::string::String::new();
        for text in &list.texts {
            let _ = write!(
                out,
                "{},{},{},{}\t",
                text.x as i32,
                text.y as i32,
                (text.w + 0.999) as i32,
                (text.h + 0.999) as i32
            );
            for ch in text.text.chars() {
                out.push(if ch == '\t' || ch == '\n' || ch == '\r' {
                    ' '
                } else {
                    ch
                });
            }
            out.push('\n');
        }
        out
    }

    /// Packed `x | y << 16` (i16 halves) of the inspected node's last-drawn
    /// world AABB; -1 if it hasn't been painted since `debug_inspect`.
    pub fn debug_rect_xy(&self) -> i32 {
        match self.inspect_rect {
            Some((x, y, _, _)) => (x as i32 & 0xffff) | ((y as i32) << 16),
            None => -1,
        }
    }

    /// Packed `w | h << 16` of the same AABB; -1 if none.
    pub fn debug_rect_wh(&self) -> i32 {
        match self.inspect_rect {
            Some((_, _, w, h)) => (w as i32 & 0xffff) | ((h as i32) << 16),
            None => -1,
        }
    }

    /// Freeze (or resume) the world: while paused `tick()` is a no-op — the
    /// frame counter, tracks, timelines and sprite clocks all hold. `draw()`
    /// still runs so the highlight overlay stays live.
    pub fn debug_pause(&mut self, on: bool) {
        self.paused = on;
        if !on {
            self.step_pending = false;
        }
    }

    /// Arm exactly one `tick()` while paused (no-op when running).
    pub fn debug_step(&mut self) {
        if self.paused {
            self.step_pending = true;
        }
    }

    /// Whether the world is frozen by `debug_pause`.
    pub fn debug_paused(&self) -> bool {
        self.paused
    }

    /// Rounded layout rect of a node, relative to its parent: (x, y, w, h).
    pub fn layout_of(&self, id: i32) -> Option<(f32, f32, f32, f32)> {
        let n = self.tree.get(id)?;
        Some((n.layout.x, n.layout.y, n.layout.w, n.layout.h))
    }

    /// The fully-resolved style of a node (variants + overrides + anims).
    pub fn resolved_style(&self, id: i32) -> Option<style::Resolved> {
        let n = self.tree.get(id)?;
        Some(style::resolve(n, &self.styles, true))
    }

    /// Pixels + metadata of a live texture (backends sample through this;
    /// byte slices are 16-byte aligned). Stale/freed handles resolve to None
    /// — a freed texture "draws nothing" through exactly this path — and so
    /// does a released package texture whose pixels cannot be decoded.
    pub fn texture(&self, handle: i32) -> Option<TexView<'_>> {
        let slot = tex_resolve(&self.textures, handle)?;
        self.textures[slot as usize].tex.as_ref()?.view()
    }

    /// Content revision of a live texture. Generation-tagged handles catch
    /// free/reuse; this value changes when the bytes behind one still-live
    /// handle are overwritten in place.
    pub fn texture_revision(&self, handle: i32) -> Option<u64> {
        let slot = tex_resolve(&self.textures, handle)?;
        self.textures[slot as usize]
            .tex
            .as_ref()
            .map(|texture| texture.revision)
    }

    /// Number of texture slots ever allocated (live or free) — the walk
    /// bound for `texture_at` (the wgpu backend's texture-sync sweep).
    pub fn texture_slot_count(&self) -> usize {
        self.textures.len()
    }

    /// The live texture in `slot` plus its CURRENT generation-tagged handle
    /// (the value draw-list words reference right now). None for free slots.
    pub fn texture_at(&self, slot: u32) -> Option<(i32, TexView<'_>)> {
        let s = self.textures.get(slot as usize)?;
        let t = s.tex.as_ref()?;
        Some((make_tex_handle(s.gen, slot), t.view()?))
    }

    /// Versioned texture-slot walk for GPU caches. This is additive to the
    /// long-standing `texture_at`/`TexView` API so downstream struct literals
    /// and exhaustive patterns do not break merely to support cache refresh.
    pub fn texture_at_versioned(&self, slot: u32) -> Option<(i32, u64, TexView<'_>)> {
        let s = self.textures.get(slot as usize)?;
        let t = s.tex.as_ref()?;
        Some((make_tex_handle(s.gen, slot), t.revision, t.view()?))
    }

    /// A registered font atlas (backends read glyph bitmaps through this).
    pub fn font_atlas(&self, slot: u8) -> Option<&text::Atlas> {
        self.fonts.atlas(slot)
    }

    /// Per-slot GPU cache invalidation, including same-count atlas replacements.
    pub fn font_atlas_revision(&self, slot: u8) -> u64 {
        self.font_revisions.get(slot as usize).copied().unwrap_or(0)
    }

    /// Share a generation-checked coverage page between GLYPH_RUN consumers
    /// and transformed TEX_QUAD text. Only requested pages become resident.
    /// The returned descriptor must be revalidated after any resource mutation.
    pub fn prepare_glyph_page(&mut self, slot: u8, gid: u16) -> Option<draw::GlyphSampler> {
        let atlas = self.fonts.atlas(slot)?;
        draw::glyph_page(
            &mut self.paint_cache,
            &mut self.textures,
            &mut self.tex_free,
            atlas,
            self.font_revisions[slot as usize],
            gid,
        )
    }

    /// Prepare single-page, baked fonts within a coverage-byte budget before
    /// the first presentation. Streamed and multi-page fonts stay demand-loaded.
    /// GLES uses two GPU bytes per coverage byte; other hosts need not opt in.
    pub fn warm_static_glyph_pages(&mut self, byte_budget: usize) -> usize {
        let mut used = 0;
        for slot in 0..spec::MAX_FONT_SLOTS {
            let Some(atlas) = self.fonts.atlas(slot as u8) else {
                continue;
            };
            if atlas.stream.is_some() {
                continue;
            }
            let Some(page) = draw::GlyphPageLayout::new(atlas, 0) else {
                continue;
            };
            if page.count() != atlas.glyph_count as u32 {
                continue;
            }
            let bytes = page.coverage_bytes();
            if bytes > byte_budget.saturating_sub(used) {
                continue;
            }
            if self.prepare_glyph_page(slot as u8, 0).is_some() {
                used += bytes;
            }
        }
        used
    }

    // ---- internals -----------------------------------------------------------

    /// The taffy leaf affected by a text-node content update. Text children
    /// are absorbed into the nearest top-level text ancestor instead of being
    /// laid out independently.
    fn text_layout_root(&self, mut slot: u32) -> u32 {
        loop {
            let parent = self.tree.slots[slot as usize].parent;
            let Some(parent_slot) = self.tree.resolve(parent) else {
                return slot;
            };
            if self.tree.slots[parent_slot as usize].node_type != spec::NodeType::Text as u8 {
                return slot;
            }
            slot = parent_slot;
        }
    }

    /// After a style/variant mutation on `slot`: spawn transition tweens for
    /// the masked animatable props that changed (from = `old` appearance,
    /// to = the new resolved target sans animation values), and drop stale
    /// anim values so the new style shows through.
    fn retarget(&mut self, slot: u32, old: &style::Resolved, allow_transition: bool) {
        let node_id = self.tree.slots[slot as usize].id(slot);
        let target = style::resolve(&self.tree.slots[slot as usize], &self.styles, false);
        let transition = self
            .styles
            .record(self.tree.slots[slot as usize].style_id)
            .and_then(|r| r.transition);
        // Which props spawn tweens?
        let mut spawned: [bool; 256] = [false; 256];
        if allow_transition {
            if let Some(tr) = transition {
                for prop in 0u16..=255 {
                    let prop = prop as u8;
                    let bit = spec::ANIM_BIT[prop as usize];
                    // bits >= 32 are timeline/animate()-only (beyond the u32
                    // transition mask — see spec.ts ANIMATABLE).
                    if bit >= 32 || tr.mask & (1u32 << bit) == 0 {
                        continue;
                    }
                    let from = old.get_bits(prop);
                    let to = target.get_bits(prop);
                    if from == to {
                        continue;
                    }
                    let is_color = spec::PROP_VALUE_KIND[prop as usize] == spec::value_kind::COLOR;
                    if !is_color {
                        let (f, t) = (f32::from_bits(from), f32::from_bits(to));
                        // SIZE_FULL (any negative width/height) is NOT animatable
                        // (spec.ts), and NaN (auto) endpoints cannot tween: spawn
                        // nothing — the new resolved style shows through
                        // immediately (snap), matching browser transitions.
                        let sentinel = (prop == spec::prop::WIDTH || prop == spec::prop::HEIGHT)
                            && (f < 0.0 || t < 0.0);
                        if sentinel || f.is_nan() || t.is_nan() {
                            continue;
                        }
                    }
                    let aid = self.anims.spawn(
                        node_id,
                        prop,
                        is_color,
                        anim::TrackKind::Transition,
                        from,
                        to,
                        tr.dur_ms as u32,
                        tr.easing,
                        tr.delay_ms as u32,
                        self.tick_hz,
                    );
                    if aid > 0 {
                        spawned[prop as usize] = true;
                        let node = &mut self.tree.slots[slot as usize];
                        tree::Node::put_entry(&mut node.anim_values, prop, from);
                    }
                }
            }
        }
        // Drop anim values that no live track backs (stale completions from a
        // previous style) so the new resolved style isn't masked. Props we
        // just spawned keep their entry; other live tracks keep theirs.
        let anims = &self.anims;
        let node = &mut self.tree.slots[slot as usize];
        node.anim_values
            .retain(|&(p, _)| spawned[p as usize] || anims.has_live(node_id, p));
    }
}

/// Bounds-checked IMG entry header read (framework/compiler/pak.ts layout): returns
/// (w, h, format, flags); None when the blob is shorter than the 8-byte header
/// (which also guarantees `blob[8..]` — the payload — is indexable).
fn parse_img_header(blob: &[u8]) -> Option<(u32, u32, u32, u8)> {
    let w = rd_u16(blob, 0)? as u32;
    let h = rd_u16(blob, 2)? as u32;
    let format = *blob.get(4)? as u32;
    let flags = *blob.get(5)?;
    rd_u16(blob, 6)?; // reserved — read keeps the payload offset in bounds
    Some((w, h, format, flags))
}

/// One decoded pixel-stream tile of a TILESET entry (borrowed from the blob).
struct TilesetTile<'a> {
    tile_w: u32,
    tile_h: u32,
    /// Entry-level flags (spec::tileset::FLAG_*; shared by every tile).
    flags: u16,
    /// The entry's shared 1024-byte CLUT.
    palette: &'a [u8],
    /// This tile's pixel stream (raw or RLE per `flags` bit 0).
    stream: &'a [u8],
}

/// Bounds-checked TILESET reader (spec.ts "TILESET pak entry"): header +
/// directory entry `index`. Returns the tile for a pixel-stream tile; None
/// for ABSENT tiles, SOLID tiles (len == 0: `off` holds the palette index —
/// the host's job), out-of-range indices and malformed blobs.
/// checked_add/checked_mul keep hostile offsets from overflowing 32-bit
/// usize (wasm).
fn parse_tileset_tile(blob: &[u8], index: u32) -> Option<TilesetTile<'_>> {
    use spec::tileset as ts;
    if rd_u32(blob, 0)? != ts::MAGIC || rd_u16(blob, 4)? != ts::VERSION {
        return None;
    }
    let flags = rd_u16(blob, 6)?;
    let tile_w = rd_u16(blob, 8)? as u32;
    let tile_h = rd_u16(blob, 10)? as u32;
    let cols = rd_u16(blob, 12)? as u32;
    let rows = rd_u16(blob, 14)? as u32;
    let palette_off = rd_u32(blob, 16)? as usize;
    let dir_off = rd_u32(blob, 20)? as usize;
    let data_off = rd_u32(blob, 24)? as usize;
    if index >= cols.checked_mul(rows)? {
        return None;
    }
    let entry = dir_off.checked_add((index as usize).checked_mul(ts::DIR_ENTRY_SIZE)?)?;
    let off = rd_u32(blob, entry)?;
    let len = rd_u32(blob, entry.checked_add(4)?)? as usize;
    // ABSENT (transparent) and SOLID (uniform-color) tiles carry no pixel
    // stream; the framework reads the directory itself and draws them as
    // background/plain RECTs — this op only materializes pixel-stream tiles.
    if off == ts::ABSENT || len == 0 {
        return None;
    }
    let palette = blob.get(palette_off..palette_off.checked_add(TEX_PALETTE_BYTES)?)?;
    let start = data_off.checked_add(off as usize)?;
    let stream = blob.get(start..start.checked_add(len)?)?;
    Some(TilesetTile {
        tile_w,
        tile_h,
        flags,
        palette,
        stream,
    })
}

/// Convert a `set_prop`/`animate` f64 payload to raw u32 prop bits per its
/// VALUE_KIND (f32 props carry the number; color/int carry integral bits).
fn prop_bits(kind: u8, value: f64) -> u32 {
    if kind == spec::value_kind::F32 {
        (value as f32).to_bits()
    } else {
        // i64 route so negative ints (e.g. zIndex -1) wrap to their two's
        // complement u32 instead of saturating to 0.
        value as i64 as u32
    }
}

#[cfg(test)]
mod tests;

#[cfg(test)]
mod driver_contract_identity {
    #[test]
    fn public_core_paths_preserve_external_driver_type_identity() {
        let mut ui = super::Ui::new();
        let list: &pocket_drivers::DrawList = ui.draw();
        let _: &super::draw::DrawList = list;
        let _: &dyn pocket_drivers::RenderResources = &ui;
        let _: &dyn super::resources::RenderResources = &ui;
        let text = super::draw::TextBox {
            x: 0.0,
            y: 0.0,
            w: 1.0,
            h: 1.0,
            text: alloc::string::String::new(),
        };
        let _: pocket_drivers::TextBox = text;
        fn texture<'a>(view: super::TexView<'a>) -> pocket_drivers::TexView<'a> {
            view
        }
        fn font<'a>(view: super::resources::FontView<'a>) -> pocket_drivers::FontView<'a> {
            view
        }
        let _ = (texture, font);
    }
}

/// Little-endian Float64 fields of a physics wire record.
fn wire_f64s(bytes: &[u8]) -> Vec<f64> {
    let (fields, _) = bytes.as_chunks::<8>();
    fields
        .iter()
        .map(|field| f64::from_le_bytes(*field))
        .collect()
}
