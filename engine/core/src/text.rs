//! Font atlas registry + text measurement + inline-run layout.
//!
//! Parses font-atlas blobs (spec.ts "FONT ATLAS binary format", constants in
//! spec::font_atlas) into a MAX_FONT_SLOTS registry. cmap lookups binary
//! search (entries are sorted ascending by codepoint); a miss resolves to
//! gid 0 (the tofu box) and bumps the per-core miss counter.
//!
//! v1 line model (documented limitation): NO automatic word wrap — a run
//! breaks only on explicit '\n'. Measurement is the max line width (sum of
//! advances + tracking per glyph) by lines x line height.

use alloc::rc::Rc;
use alloc::vec::Vec;
use core::cell::Cell;
use core::ops::{Deref, DerefMut, Range};

use crate::spec;
use crate::system_font::{is_unseen, is_wide, FontPack, Found, SystemFonts};

/// The coverage cells of an atlas: the package's own bytes, read in place
/// while the storage they came from lives, or a copy. A write (a streaming
/// font taking over a baked slot) copies shared cells first.
pub enum Coverage {
    Owned(Vec<u8>),
    Shared {
        storage: Rc<dyn AsRef<[u8]>>,
        range: Range<usize>,
    },
}

impl Coverage {
    /// Cells at `range` of `storage`; `None` when the range is outside it.
    pub fn shared(storage: Rc<dyn AsRef<[u8]>>, range: Range<usize>) -> Option<Self> {
        let length = (*storage).as_ref().len();
        (range.start <= range.end && range.end <= length).then_some(Self::Shared { storage, range })
    }

    /// True while the cells are the package's bytes.
    pub fn is_shared(&self) -> bool {
        matches!(self, Self::Shared { .. })
    }

    /// The cells as an owned vector, copied out of shared storage first.
    pub fn to_mut(&mut self) -> &mut Vec<u8> {
        if self.is_shared() {
            *self = Self::Owned(self.as_slice().to_vec());
        }
        match self {
            Self::Owned(cells) => cells,
            Self::Shared { .. } => unreachable!("copied above"),
        }
    }

    /// Bytes an owned copy holds beyond its cells; zero for shared cells.
    pub fn capacity(&self) -> usize {
        match self {
            Self::Owned(cells) => cells.capacity(),
            Self::Shared { .. } => 0,
        }
    }

    fn as_slice(&self) -> &[u8] {
        match self {
            Self::Owned(cells) => cells,
            Self::Shared { storage, range } => &(**storage).as_ref()[range.clone()],
        }
    }
}

impl Default for Coverage {
    fn default() -> Self {
        Self::Owned(Vec::new())
    }
}

impl From<Vec<u8>> for Coverage {
    fn from(cells: Vec<u8>) -> Self {
        Self::Owned(cells)
    }
}

impl Deref for Coverage {
    type Target = [u8];
    fn deref(&self) -> &[u8] {
        self.as_slice()
    }
}

impl DerefMut for Coverage {
    fn deref_mut(&mut self) -> &mut [u8] {
        self.to_mut().as_mut_slice()
    }
}

impl Clone for Coverage {
    fn clone(&self) -> Self {
        match self {
            Self::Owned(cells) => Self::Owned(cells.clone()),
            Self::Shared { storage, range } => Self::Shared {
                storage: storage.clone(),
                range: range.clone(),
            },
        }
    }
}

impl PartialEq for Coverage {
    fn eq(&self, other: &Self) -> bool {
        self.as_slice() == other.as_slice()
    }
}

impl core::fmt::Debug for Coverage {
    fn fmt(&self, f: &mut core::fmt::Formatter<'_>) -> core::fmt::Result {
        write!(
            f,
            "Coverage({} bytes{})",
            self.len(),
            if self.is_shared() { ", shared" } else { "" }
        )
    }
}

#[inline]
fn rd_u16(b: &[u8], off: usize) -> Option<u16> {
    Some(u16::from_le_bytes([*b.get(off)?, *b.get(off + 1)?]))
}

#[inline]
fn rd_u32(b: &[u8], off: usize) -> Option<u32> {
    Some(u32::from_le_bytes([
        *b.get(off)?,
        *b.get(off + 1)?,
        *b.get(off + 2)?,
        *b.get(off + 3)?,
    ]))
}

/// One cmap entry (sorted ascending by codepoint in the blob).
#[derive(Clone, Copy, Debug)]
pub struct CmapEntry {
    pub codepoint: u32,
    pub gid: u16,
    /// Logical px advance; independent of atlas raster density.
    pub advance: u8,
    /// Left-side-bearing shift (cmap byte +7): logical px the outline was shifted
    /// RIGHT at bake so negative-LSB ink stays inside the cell. The cell is
    /// placed at penX - xoff when drawing.
    pub xoff: u8,
}

/// One parsed font atlas (a (family-weight, px) bake bound to a slot).
pub struct Atlas {
    /// Logical cell dimensions. Coverage dimensions are these times
    /// `raster_density`.
    pub cell_w: u32,
    pub cell_h: u32,
    pub(crate) texture_cell_w: u32,
    /// Logical px from cell top to the baseline.
    pub baseline: u32,
    /// Default logical line advance in px.
    pub line_height: u32,
    /// Raster samples per logical pixel (v2 atlases resolve to 1).
    pub raster_density: u8,
    pub slot: u8,
    pub flags: u8,
    /// Logical px of the em the atlas was baked at.
    pub em_px: u8,
    pub glyph_count: u16,
    pub(crate) cmap: Vec<CmapEntry>,
    pub(crate) stream: Option<crate::font_stream::Stream>,
    /// Coverage cells: glyphCount x (cellH*density) x (cellW*density)
    /// alpha bytes, left-to-right; the package's bytes in place or a copy.
    pub bitmap: Coverage,
}

impl Atlas {
    /// An atlas without a cmap, for the glyphs `system_font` decodes. Glyph 0
    /// is a blank cell.
    pub(crate) fn empty(
        slot: u8,
        flags: u8,
        cell_w: u32,
        cell_h: u32,
        baseline: u32,
        raster_density: u8,
        em_px: u8,
    ) -> Atlas {
        let mut atlas = Atlas {
            cell_w,
            cell_h,
            texture_cell_w: cell_w,
            baseline,
            line_height: cell_h,
            raster_density,
            slot,
            flags,
            em_px,
            glyph_count: 0,
            cmap: Vec::new(),
            stream: None,
            bitmap: Coverage::default(),
        };
        atlas.clear();
        atlas
    }

    /// Drop every glyph but the blank one.
    pub(crate) fn clear(&mut self) {
        let cell = self.coverage_height() as usize * self.bytes_per_row();
        self.bitmap = alloc::vec![0u8; cell].into();
        self.glyph_count = 1;
    }

    /// Parse a font-atlas blob (copies the bytes it keeps). `None` on bad
    /// magic/version/slot or truncation.
    pub fn parse(bytes: &[u8]) -> Option<Atlas> {
        let (mut atlas, cells) = Self::parse_header(bytes)?;
        let mut bitmap = Vec::with_capacity(cells.len());
        bitmap.extend_from_slice(&bytes[cells]);
        atlas.bitmap = Coverage::Owned(bitmap);
        Some(atlas)
    }

    /// Parse the blob at `range` of `storage`; its coverage cells are then
    /// read from that storage in place until a write copies them.
    pub fn parse_shared(storage: Rc<dyn AsRef<[u8]>>, range: Range<usize>) -> Option<Atlas> {
        let (mut atlas, cells) = {
            let bytes = (*storage).as_ref().get(range.clone())?;
            Self::parse_header(bytes)?
        };
        atlas.bitmap =
            Coverage::shared(storage, range.start + cells.start..range.start + cells.end)?;
        Some(atlas)
    }

    /// The header and cmap of a blob and the position of its coverage cells
    /// in it; the returned atlas has no cells yet.
    fn parse_header(bytes: &[u8]) -> Option<(Atlas, Range<usize>)> {
        use spec::font_atlas as fa;
        if rd_u32(bytes, 0)? != fa::MAGIC {
            return None;
        }
        let version = rd_u16(bytes, 4)?;
        // Atlas v2 used bytes 14..15 as reserved and had one coverage sample
        // per logical pixel. Keep loading it so old packs remain usable.
        let raster_density = if version == 2 {
            1
        } else if version == fa::VERSION {
            let density = *bytes.get(14)?;
            if density == 0 {
                return None;
            }
            density
        } else {
            return None;
        };
        let glyph_count = rd_u16(bytes, 6)?;
        let cell_w = *bytes.get(8)? as u32;
        let cell_h = *bytes.get(9)? as u32;
        let baseline = *bytes.get(10)? as u32;
        let line_height = *bytes.get(11)? as u32;
        let slot = *bytes.get(12)?;
        let flags = *bytes.get(13)?;
        if slot as usize >= spec::MAX_FONT_SLOTS || glyph_count == 0 || cell_w == 0 || cell_h == 0 {
            return None;
        }
        let em_px = match *bytes.get(15)? {
            px if px > 0 && version == fa::VERSION => px,
            // An atlas from before the field: its baseline is at the face's
            // ascender, 0.97 em in Inter.
            _ => ((baseline * 100 + 48) / 97).clamp(1, 255) as u8,
        };
        let cmap_off = fa::HEADER_SIZE;
        let bitmap_off = (glyph_count as usize)
            .checked_mul(fa::CMAP_ENTRY_SIZE)?
            .checked_add(cmap_off)?;
        let coverage_w = (cell_w as usize).checked_mul(raster_density as usize)?;
        let coverage_h = (cell_h as usize).checked_mul(raster_density as usize)?;
        let bitmap_len = (glyph_count as usize)
            .checked_mul(coverage_h)?
            .checked_mul(coverage_w)?;
        let bitmap_end = bitmap_off.checked_add(bitmap_len)?;
        if bytes.len() < bitmap_end {
            return None;
        }
        let mut cmap = Vec::with_capacity(glyph_count as usize);
        for i in 0..glyph_count as usize {
            let o = cmap_off + i * fa::CMAP_ENTRY_SIZE;
            let gid = rd_u16(bytes, o + 4)?;
            if gid >= glyph_count {
                return None;
            }
            cmap.push(CmapEntry {
                codepoint: rd_u32(bytes, o)?,
                gid,
                advance: *bytes.get(o + 6)?,
                xoff: *bytes.get(o + 7)?,
            });
        }
        Some((
            Atlas {
                cell_w,
                cell_h,
                baseline,
                line_height,
                raster_density,
                slot,
                flags,
                em_px,
                glyph_count,
                cmap,
                stream: None,
                texture_cell_w: cell_w,
                bitmap: Coverage::default(),
            },
            bitmap_off..bitmap_end,
        ))
    }

    /// GPU cells omit transparent right-hand archive padding. Source coverage
    /// retains its fixed row stride; this width includes every resident ink pixel.
    pub fn texture_coverage_width(&self) -> u32 {
        self.texture_cell_w * self.raster_density as u32
    }

    /// Binary-search the cmap. `None` = unmapped codepoint (caller decides
    /// whether that bumps the miss counter).
    pub fn lookup(&self, codepoint: u32) -> Option<(u16, u8)> {
        self.lookup_entry(codepoint).map(|e| (e.gid, e.advance))
    }

    /// Full cmap entry for a codepoint (gid + advance + xoff).
    pub fn lookup_entry(&self, codepoint: u32) -> Option<&CmapEntry> {
        self.cmap
            .binary_search_by(|e| e.codepoint.cmp(&codepoint))
            .ok()
            .map(|i| &self.cmap[i])
    }

    #[inline]
    pub fn bytes_per_row(&self) -> usize {
        self.coverage_width() as usize
    }

    #[inline]
    pub fn coverage_width(&self) -> u32 {
        self.cell_w * self.raster_density as u32
    }

    #[inline]
    pub fn coverage_height(&self) -> u32 {
        self.cell_h * self.raster_density as u32
    }

    /// The density-scaled coverage bytes of one glyph (top row first).
    pub fn glyph_rows(&self, gid: u16) -> &[u8] {
        let per_glyph = self.coverage_height() as usize * self.bytes_per_row();
        let start = gid as usize * per_glyph;
        &self.bitmap[start..start + per_glyph]
    }

    /// Average one logical pixel's density×density coverage samples. This is
    /// the reference reduction for logical-resolution software/CPU fallback
    /// renderers; density 1 returns the original byte exactly.
    pub fn logical_coverage(&self, gid: u16, x: u32, y: u32) -> u8 {
        if gid >= self.glyph_count || x >= self.cell_w || y >= self.cell_h {
            return 0;
        }
        let density = self.raster_density as usize;
        let rows = self.glyph_rows(gid);
        let bpr = self.bytes_per_row();
        let x0 = x as usize * density;
        let y0 = y as usize * density;
        let mut sum = 0u32;
        for sample_y in 0..density {
            let row = (y0 + sample_y) * bpr;
            for sample_x in 0..density {
                sum += rows[row + x0 + sample_x] as u32;
            }
        }
        let samples = (density * density) as u32;
        ((sum + samples / 2) / samples) as u8
    }
}

/// A placed glyph from inline-run layout: cell top-left relative to the box
/// origin.
#[derive(Clone, Copy, Debug)]
pub struct GlyphPos {
    /// The slot whose atlas holds the glyph: the run's, or a system face's.
    pub slot: u8,
    pub gid: u16,
    pub codepoint: u32,
    pub x: f32,
    pub y: f32,
}

/// A host-installed native text measurer: `(text, slot, tracking,
/// line_h_override) -> (max line width, total height)` in logical px, with the
/// same `'\n'`-only line-break contract as [`Fonts::measure_run`]
/// (`line_h_override` NAN = the measurer's default for the slot). Installed by
/// native-text backends (docs/BACKENDS.md) through `Ui::set_text_measure`
/// before the guest mounts; fixed-function hosts never install one.
pub type MeasureFn = alloc::boxed::Box<dyn Fn(&str, u8, f32, f32) -> (f32, f32)>;

/// A host-installed native line wrapper: `(text, slot, max_w) -> soft-break
/// columns` (ascending, in UTF-16 code units — the guest slices JS strings
/// with them). Installed by native-text backends through `Ui::set_text_wrap`
/// next to the measurer, so break positions and measured advances always
/// come from the same provider; without one, `wrap_text` computes greedy
/// breaks over whatever provider `measure_run` resolves to.
pub type WrapFn = alloc::boxed::Box<dyn Fn(&str, u8, f32) -> alloc::vec::Vec<u32>>;

/// The per-core atlas registry.
pub struct Fonts {
    slots: [Option<Atlas>; spec::MAX_FONT_SLOTS],
    /// cmap-miss counter (Cell: measurement is `&self` per the pinned `Ui`
    /// signature but a miss must still count).
    pub misses: Cell<u32>,
    /// Native measurer; when present, runs measure through it with their
    /// tracking (and draw.rs emits TEXT_RUN, which carries the tracking,
    /// instead of GLYPH_RUN for them). Runs under 3D transforms keep the
    /// baked path on BOTH sides so a node's measured metrics always match
    /// its painted glyphs.
    native: Option<MeasureFn>,
    /// Native line wrapper (OP wrapText); absent = greedy over `measure_run`.
    wrap_native: Option<WrapFn>,
    /// The device's glyphs for what an atlas lacks.
    system: Option<SystemFonts>,
}

impl Default for Fonts {
    fn default() -> Self {
        Self::new()
    }
}

impl Fonts {
    pub(crate) fn merge_atlases(&mut self, staged: &mut Fonts) {
        for (destination, source) in self.slots.iter_mut().zip(staged.slots.iter_mut()) {
            if source.is_some() {
                *destination = source.take();
                if let (Some(system), Some(atlas)) = (&mut self.system, destination.as_ref()) {
                    system.bind(atlas);
                }
            }
        }
    }

    pub fn new() -> Fonts {
        Fonts {
            slots: core::array::from_fn(|_| None),
            misses: Cell::new(0),
            native: None,
            wrap_native: None,
            system: None,
        }
    }

    /// Take every character an atlas lacks from `pack`, or stop doing so.
    pub fn set_system(&mut self, pack: Option<FontPack>) {
        self.system = pack.map(|pack| {
            let mut system = SystemFonts::new(pack);
            for atlas in self.slots.iter().flatten() {
                system.bind(atlas);
            }
            system
        });
    }

    pub(crate) fn has_system(&self) -> bool {
        self.system.is_some()
    }

    /// Moves when a placement made before may be wrong.
    pub(crate) fn system_epoch(&self) -> u64 {
        self.system.as_ref().map_or(0, SystemFonts::epoch)
    }

    /// Counts the characters met whose glyphs are on their way.
    pub(crate) fn pending(&self) -> u32 {
        self.system.as_ref().map_or(0, SystemFonts::pending)
    }

    /// Whether a glyph can be on its way: the host reads a larger font pack.
    pub(crate) fn can_wait(&self) -> bool {
        let system = self.system.as_ref();
        system.is_some_and(SystemFonts::has_extension)
    }

    pub(crate) fn system_revision(&self, slot: u8) -> u64 {
        let system = self.system.as_ref();
        system.and_then(|system| system.revision(slot)).unwrap_or(0)
    }

    pub(crate) fn system_mut(&mut self) -> Option<&mut SystemFonts> {
        self.system.as_mut()
    }

    /// Install (or clear) the native measurer. Callers relayout afterwards —
    /// every text leaf's metrics change provider.
    pub fn set_native_measure(&mut self, f: Option<MeasureFn>) {
        self.native = f;
    }

    /// Install (or clear) the native line wrapper (OP wrapText).
    pub fn set_native_wrap(&mut self, f: Option<WrapFn>) {
        self.wrap_native = f;
    }

    /// True when a native measurer is installed.
    #[inline]
    /// At least the height a row of `slot` paints in: its line, or the cell of
    /// its glyphs where that is taller.
    pub(crate) fn row_extent(&self, slot: u8, line_height: f32) -> f32 {
        // A host's own text has the metrics of a face that is not here.
        let face = self.atlas(slot).filter(|_| self.native.is_none());
        let cell = face.map_or(64, |atlas| atlas.line_height.max(atlas.cell_h));
        if line_height.is_nan() {
            cell as f32
        } else {
            line_height.max(cell as f32)
        }
    }

    pub fn native_active(&self) -> bool {
        self.native.is_some()
    }

    /// Parse + register an atlas at the slot in its header.
    pub fn load(&mut self, bytes: &[u8]) -> bool {
        self.register(Atlas::parse(bytes))
    }

    /// `load` for a blob at `range` of `storage`, whose cells stay there.
    pub fn load_shared(&mut self, storage: Rc<dyn AsRef<[u8]>>, range: Range<usize>) -> bool {
        self.register(Atlas::parse_shared(storage, range))
    }

    fn register(&mut self, parsed: Option<Atlas>) -> bool {
        match parsed {
            Some(a) => {
                let slot = a.slot as usize;
                if let Some(system) = &mut self.system {
                    system.bind(&a);
                }
                self.slots[slot] = Some(a);
                true
            }
            None => false,
        }
    }

    #[inline]
    pub fn atlas(&self, slot: u8) -> Option<&Atlas> {
        match self.slots.get(slot as usize) {
            Some(atlas) => atlas.as_ref(),
            None => self.system.as_ref()?.atlas(slot),
        }
    }

    pub(crate) fn atlas_mut(&mut self, slot: u8) -> Option<&mut Atlas> {
        self.slots.get_mut(slot as usize)?.as_mut()
    }

    /// The system font for the characters `atlas` lacks. A streamed atlas
    /// brings its own.
    fn fallback(&self, atlas: &Atlas) -> Option<&SystemFonts> {
        self.system.as_ref().filter(|_| atlas.stream.is_none())
    }

    /// True when a character comes from the system font even though `atlas`
    /// has it: ideographs, kana and hangul in the framework's own slots, so
    /// that a word a package baked and one that arrives at run time are in
    /// one face. An application's own slots name their face.
    fn prefers_system(atlas: &Atlas, cp: u32) -> bool {
        (atlas.slot as usize) < spec::APP_FONT_SLOT_FIRST && is_wide(cp)
    }

    /// The advance of the box drawn for a character no font has.
    fn missing_advance(atlas: &Atlas, cp: u32, system: bool) -> f32 {
        if system && is_wide(cp) {
            return atlas.em_px as f32;
        }
        atlas
            .stream
            .as_ref()
            .map_or(atlas.cell_w as f32, |s| s.advance as f32)
    }

    fn miss(&self) {
        self.misses.set(self.misses.get().wrapping_add(1));
    }

    /// A joiner, a selector or a control that `atlas` does not draw either.
    fn is_nothing(atlas: &Atlas, cp: u32) -> bool {
        is_unseen(cp) && atlas.lookup_entry(cp).is_none()
    }

    /// A character's advance; one that no font has counts as a miss.
    fn advance(&self, atlas: &Atlas, cp: u32) -> f32 {
        if Self::is_nothing(atlas, cp) {
            return 0.0;
        }
        let own = atlas.lookup_entry(cp);
        let Some(system) = self.fallback(atlas) else {
            return own.map_or_else(
                || {
                    self.miss();
                    Self::missing_advance(atlas, cp, false)
                },
                |entry| entry.advance as f32,
            );
        };
        match own {
            Some(_) if Self::prefers_system(atlas, cp) => atlas.em_px as f32,
            Some(entry) => entry.advance as f32,
            None => system.advance(atlas.slot, cp).unwrap_or_else(|| {
                self.miss();
                Self::missing_advance(atlas, cp, true)
            }),
        }
    }

    /// Where a character is drawn from, relative to the pen and the top of
    /// `atlas`'s cell, and its advance.
    fn place(&self, atlas: &Atlas, cp: u32) -> (GlyphPos, f32) {
        let own = atlas.lookup_entry(cp);
        let system = self.fallback(atlas);
        let at = |gid: u16, x: f32| GlyphPos {
            slot: atlas.slot,
            gid,
            codepoint: cp,
            x,
            y: 0.0,
        };
        let prefers = system.is_some() && Self::prefers_system(atlas, cp);
        if let (Some(system), true) = (system, own.is_none() || prefers) {
            match system.place(atlas.slot, cp, own.is_none()) {
                Found::Glyph(glyph) => {
                    let placed = GlyphPos {
                        slot: glyph.slot,
                        gid: glyph.gid,
                        codepoint: cp,
                        x: -glyph.pen,
                        y: atlas.baseline as f32 - glyph.baseline,
                    };
                    return (placed, glyph.advance);
                }
                Found::Pending { advance } => return (at(0, 0.0), advance),
                Found::Absent => {}
            }
        }
        match own {
            // The cell holds the outline shifted right by xoff (negative LSB
            // accents): place it at pen - xoff so the ink lands at the pen.
            Some(entry) => {
                let advance = if prefers { atlas.em_px } else { entry.advance };
                (at(entry.gid, -(entry.xoff as f32)), advance as f32)
            }
            None => {
                self.miss();
                (
                    at(0, 0.0),
                    Self::missing_advance(atlas, cp, system.is_some()),
                )
            }
        }
    }

    /// Measure a run: (max line width, line count x line height). Empty text
    /// or an unregistered slot measures (0, 0). With a native measurer
    /// installed, runs route to it — the auto-gate the JS-facing
    /// `measureText` op uses. Layout does NOT call this: it picks a provider
    /// per node and records it (`measure_run_provider`; layout.rs build()).
    pub fn measure_run(
        &self,
        text: &str,
        slot: u8,
        tracking: f32,
        line_h_override: f32,
    ) -> (f32, f32) {
        self.measure_run_provider(
            self.native.is_some(),
            text,
            slot,
            tracking,
            line_h_override,
        )
    }

    /// Measure with an EXPLICIT provider choice. `native: true` requires an
    /// installed measurer (falls back to the atlas without one); layout
    /// records the choice on the node so paint always uses the provider
    /// that sized the box (docs/BACKENDS.md).
    pub fn measure_run_provider(
        &self,
        native: bool,
        text: &str,
        slot: u8,
        tracking: f32,
        line_h_override: f32,
    ) -> (f32, f32) {
        if text.is_empty() {
            return (0.0, 0.0);
        }
        if native {
            if let Some(f) = &self.native {
                return f(text, slot, tracking, line_h_override);
            }
        }
        let Some(atlas) = self.atlas(slot) else {
            return (0.0, 0.0);
        };
        let lh = if line_h_override.is_nan() {
            atlas.line_height as f32
        } else {
            line_h_override
        };
        let mut max_w = 0.0f32;
        let mut line_w = 0.0f32;
        let mut lines = 1u32;
        for ch in text.chars() {
            if ch == '\n' {
                max_w = max_w.max(line_w);
                line_w = 0.0;
                lines += 1;
                continue;
            }
            line_w += self.advance(atlas, ch as u32) + tracking;
        }
        max_w = max_w.max(line_w);
        (max_w, lines as f32 * lh)
    }

    /// Soft-wrap break columns for ONE line of text under `max_w` px
    /// (ascending, UTF-16 code units; empty = the line fits). With a native
    /// wrapper installed it decides; otherwise greedy word wrap over
    /// whatever provider `measure_run` resolves to (atlas advances, or the
    /// native measurer for tracking-0 native apps) — break positions always
    /// derive from the metrics that size and paint the text.
    ///
    /// Greedy rules (pinned by the JS-fallback parity test): break BEFORE
    /// the word that overflows; space runs never break — they hang past
    /// `max_w` on the row they follow (classic Notepad); a word wider than a
    /// whole row splits at character level.
    pub fn wrap_text(&self, text: &str, slot: u8, max_w: f32) -> Vec<u32> {
        if let Some(f) = &self.wrap_native {
            return f(text, slot, max_w);
        }
        self.wrap_greedy(self.native.is_some(), text, slot, max_w)
    }

    /// Soft-wrap break columns with an EXPLICIT provider choice, as
    /// [`Fonts::measure_run_provider`]: a node measured by the atlas wraps
    /// over atlas advances even when a native measurer is installed.
    pub fn wrap_text_provider(&self, native: bool, text: &str, slot: u8, max_w: f32) -> Vec<u32> {
        if native {
            if let Some(f) = &self.wrap_native {
                return f(text, slot, max_w);
            }
        }
        self.wrap_greedy(native && self.native.is_some(), text, slot, max_w)
    }

    /// `text` with a `'\n'` at every soft-wrap break of every line under
    /// `max_w` (PROP textWrap). Spaces a break leaves at the end of a row
    /// are dropped, so alignment sees the row's ink width. Returns `None`
    /// when every line fits.
    pub fn soft_wrap(
        &self,
        native: bool,
        text: &str,
        slot: u8,
        max_w: f32,
    ) -> Option<alloc::string::String> {
        let mut out = alloc::string::String::with_capacity(text.len() + 8);
        let mut wrapped = false;
        for (index, line) in text.split('\n').enumerate() {
            if index > 0 {
                out.push('\n');
            }
            let breaks = self.wrap_text_provider(native, line, slot, max_w);
            if breaks.is_empty() {
                out.push_str(line);
                continue;
            }
            wrapped = true;
            let mut from = 0usize;
            let mut column = 0u32;
            let mut cut = breaks.iter().copied().peekable();
            for (byte, ch) in line.char_indices() {
                while cut.peek().is_some_and(|&at| at < column) {
                    cut.next();
                }
                if byte > from && cut.peek() == Some(&column) {
                    cut.next();
                    out.push_str(line[from..byte].trim_end_matches(' '));
                    out.push('\n');
                    from = byte;
                }
                column += ch.len_utf16() as u32;
            }
            out.push_str(&line[from..]);
        }
        wrapped.then_some(out)
    }

    fn wrap_greedy(&self, native: bool, text: &str, slot: u8, max_w: f32) -> Vec<u32> {
        let mut breaks = Vec::new();
        if text.is_empty() || max_w.is_nan() || max_w <= 0.0 {
            return breaks;
        }
        let width = |a: usize, b: usize| {
            self.measure_run_provider(native, &text[a..b], slot, 0.0, f32::NAN)
                .0
        };
        if width(0, text.len()) <= max_w {
            return breaks;
        }
        // Per-char byte offsets + running UTF-16 columns (the guest slices
        // JS strings, whose indices are UTF-16 code units).
        let chars: Vec<(usize, char)> = text.char_indices().collect();
        let n = chars.len();
        let mut u16_at = Vec::with_capacity(n + 1);
        let mut acc = 0u32;
        for &(_, c) in &chars {
            u16_at.push(acc);
            acc += c.len_utf16() as u32;
        }
        u16_at.push(acc);
        let byte_at = |ci: usize| if ci < n { chars[ci].0 } else { text.len() };
        let w = |a: usize, b: usize| width(byte_at(a), byte_at(b));

        let mut seg_from = 0usize; // char index of the current visual row start
        let mut x = 0f32; // committed row width (hanging spaces included)
        let mut i = 0usize;
        while i < n {
            if chars[i].1 == ' ' {
                let mut j = i;
                while j < n && chars[j].1 == ' ' {
                    j += 1;
                }
                x += w(i, j);
                i = j;
                continue;
            }
            let mut j = i;
            while j < n && chars[j].1 != ' ' {
                j += 1;
            }
            let word_w = w(i, j);
            if x + word_w > max_w && (i..j).any(|k| breaks_around(chars[k].1)) {
                // CJK text breaks on either side of an ideograph or kana
                // (never before closing punctuation): fill the current row
                // instead of moving the whole run to the next one.
                let mut cw = x;
                for k in i..j {
                    let ch_w = w(k, k + 1);
                    let opportunity = k > seg_from
                        && (k == i || breaks_around(chars[k].1) || breaks_around(chars[k - 1].1))
                        && !closes(chars[k].1);
                    if opportunity && cw + ch_w > max_w {
                        breaks.push(u16_at[k]);
                        seg_from = k;
                        cw = 0.0;
                    }
                    cw += ch_w;
                }
                x = cw;
                i = j;
                continue;
            }
            if i > seg_from && x + word_w > max_w {
                breaks.push(u16_at[i]);
                seg_from = i;
                x = 0.0;
            }
            if word_w > max_w {
                // A word wider than a whole row: hard character chunks.
                let mut cw = 0f32;
                for k in i..j {
                    let ch_w = w(k, k + 1);
                    if k > seg_from && cw + ch_w > max_w {
                        breaks.push(u16_at[k]);
                        seg_from = k;
                        cw = 0.0;
                    }
                    cw += ch_w;
                }
                x = cw;
                i = j;
                continue;
            }
            x += word_w;
            i = j;
        }
        breaks
    }

    /// Inline-run layout: place every glyph (cell top-left, relative to the
    /// box origin) honoring text-align within `box_w` and per-line vertical
    /// centering of the glyph cell inside the line box.
    pub fn layout_run(
        &self,
        text: &str,
        slot: u8,
        tracking: f32,
        line_h_override: f32,
        align: u8,
        box_w: f32,
        out: &mut Vec<GlyphPos>,
    ) {
        let Some(atlas) = self.atlas(slot) else {
            return;
        };
        if text.is_empty() {
            return;
        }
        let lh = if line_h_override.is_nan() {
            atlas.line_height as f32
        } else {
            line_h_override
        };
        let cell_h = atlas.cell_h as f32;
        let mut line_top = 0.0f32;
        for line in text.split('\n') {
            // Single glyph pass per line (so cmap misses count once): place
            // at pen-from-0, then shift the whole line by the align offset.
            let line_start = out.len();
            let mut pen = 0.0f32;
            let y = line_top + (lh - cell_h) * 0.5;
            for ch in line.chars() {
                if Self::is_nothing(atlas, ch as u32) {
                    pen += tracking;
                    continue;
                }
                let (mut glyph, advance) = self.place(atlas, ch as u32);
                glyph.x += pen;
                glyph.y += y;
                out.push(glyph);
                pen += advance + tracking;
            }
            let offset = match align {
                a if a == spec::TextAlign::Center as u8 => (box_w - pen) * 0.5,
                a if a == spec::TextAlign::Right as u8 => box_w - pen,
                _ => 0.0,
            };
            if offset != 0.0 {
                for g in &mut out[line_start..] {
                    g.x += offset;
                }
            }
            line_top += lh;
        }
    }
}

#[cfg(test)]
mod coverage_tests {
    use super::*;

    #[test]
    fn shared_cells_are_read_in_place_and_copied_on_write() {
        let storage: Rc<dyn AsRef<[u8]>> = Rc::new(alloc::vec![1u8, 2, 3, 4, 5, 6]);
        let base = (*storage).as_ref().as_ptr() as usize;
        let mut cells = Coverage::shared(storage.clone(), 2..5).unwrap();
        assert!(cells.is_shared());
        assert_eq!(&cells[..], &[3, 4, 5]);
        assert_eq!(cells.as_ptr() as usize, base + 2);
        assert_eq!(cells.capacity(), 0);
        assert_eq!(cells.clone(), cells);
        cells[0] = 9;
        assert!(!cells.is_shared());
        assert_eq!(&cells[..], &[9, 4, 5]);
        assert_eq!((*storage).as_ref()[2], 3);
        assert!(Coverage::shared(storage.clone(), 4..7).is_none());
        assert!(Coverage::shared(storage, 5..4).is_none());
    }
}

/// Ideographs, kana and CJK punctuation: a line may break before or after
/// each of them (UAX #14 classes ID, CJ and their neighbours, simplified).
fn breaks_around(ch: char) -> bool {
    matches!(ch as u32,
        0x2E80..=0x2FDF | 0x3000..=0x303F | 0x3040..=0x30FF | 0x3100..=0x312F | 0x31A0..=0x31FF
        | 0x3400..=0x4DBF | 0x4E00..=0x9FFF | 0xAC00..=0xD7AF | 0xF900..=0xFAFF
        | 0xFE30..=0xFE4F | 0xFF00..=0xFFEF | 0x20000..=0x3FFFF)
}

/// Closing punctuation never starts a row.
fn closes(ch: char) -> bool {
    matches!(
        ch,
        '，' | '。'
            | '、'
            | '；'
            | '：'
            | '？'
            | '！'
            | '）'
            | '」'
            | '』'
            | '》'
            | '〉'
            | '】'
            | '…'
            | ','
            | '.'
            | ';'
            | ':'
            | '?'
            | '!'
            | ')'
            | ']'
            | '}'
            | '～'
            | '·'
    )
}
