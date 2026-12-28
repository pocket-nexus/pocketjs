//! The system font: the glyphs of whole character sets, held once by the
//! device and shared by every application (docs/SYSTEM-FONT.md).
//!
//! An application's package bakes the characters its source names. A
//! character its atlas lacks comes from a FONT PACK (contracts/spec
//! font-pack.ts) that the host maps from flash or holds in memory. The first
//! frame that draws a glyph decodes it into a cell of a *face*. A face is an
//! atlas like a baked one, in a slot after the applications'
//! (`spec::SYSTEM_FONT_SLOT`), so a renderer draws it as it draws any other.
//!
//! A character the pack lacks can be in a larger pack that the host reads in
//! the background (`set_extension`). A text naming one is `pending`: it takes
//! its place in the layout, and is drawn once every glyph of it is here or
//! known to be nowhere.
//!
//! Measuring and drawing take `&Fonts`. A face hands out glyph ids during the
//! walk; `settle` decodes their cells after it, before a renderer reads them.

use alloc::boxed::Box;
use alloc::collections::{BTreeMap, BTreeSet};
use alloc::rc::Rc;
use alloc::vec::Vec;
use core::cell::{Cell, RefCell};

use crate::spec;
use crate::spec::font_pack as fp;
use crate::text::Atlas;

/// Cell bytes a face holds before it starts over, at a frame's start.
const FACE_BYTES: usize = 1024 * 1024;

/// Records of the larger pack kept: rare characters, a few hundred bytes each.
const EXTENSION_RECORDS: usize = 2048;

fn u16_at(bytes: &[u8], at: usize) -> Option<u16> {
    Some(u16::from_le_bytes(bytes.get(at..at + 2)?.try_into().ok()?))
}

fn u32_at(bytes: &[u8], at: usize) -> Option<u32> {
    Some(u32::from_le_bytes(bytes.get(at..at + 4)?.try_into().ok()?))
}

/// Whether a character advances one em whichever font draws it.
pub fn is_wide(codepoint: u32) -> bool {
    codepoint >= fp::WIDE[0].0
        && fp::WIDE
            .iter()
            .any(|&(from, to)| (from..=to).contains(&codepoint))
}

/// Whether a character is one that no font draws.
pub fn is_unseen(codepoint: u32) -> bool {
    fp::UNSEEN
        .iter()
        .rev()
        .find(|&&(from, _)| from <= codepoint)
        .is_some_and(|&(_, to)| codepoint <= to)
}

/// One size and weight of a pack, in raster px.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Strike {
    /// The em.
    pub px: u8,
    pub bold: bool,
    /// The most ink above and below the baseline, and left and right of the pen.
    pub ascent: u8,
    pub descent: u8,
    pub left: u8,
    pub right: u8,
    block_count: u32,
    pages: u32,
    blocks: u32,
    data: u32,
    data_bytes: u32,
}

impl Strike {
    fn parse(entry: &[u8; fp::STRIKE_SIZE], pack_bytes: u32) -> Option<Strike> {
        let strike = Strike {
            px: entry[0],
            bold: entry[1] & fp::FLAG_BOLD != 0,
            ascent: entry[2],
            descent: entry[3],
            left: entry[4],
            right: entry[5],
            block_count: u16_at(entry, 6)? as u32,
            pages: u32_at(entry, 8)?,
            blocks: u32_at(entry, 12)?,
            data: u32_at(entry, 16)?,
            data_bytes: u32_at(entry, 20)?,
        };
        let inside = |at: u32, length: u64| at as u64 + length <= pack_bytes as u64;
        (strike.px > 0
            && (strike.left > 0 || strike.right > 0)
            && (strike.ascent > 0 || strike.descent > 0)
            && inside(strike.pages, fp::PAGE_COUNT as u64 * 2)
            && inside(
                strike.blocks,
                strike.block_count as u64 * fp::BLOCK_BYTES as u64,
            )
            && inside(strike.data, strike.data_bytes as u64))
        .then_some(strike)
    }

    /// Where a character's record is, read with `read(offset, buffer)`:
    /// `Ok(None)` when the strike has no glyph for it, `Err` when a read
    /// failed.
    fn find(
        &self,
        read: &mut dyn FnMut(u32, &mut [u8]) -> bool,
        codepoint: u32,
    ) -> Result<Option<u32>, ()> {
        let page = codepoint >> 8;
        if page as usize >= fp::PAGE_COUNT {
            return Ok(None);
        }
        let mut word = [0u8; 2];
        if !read(self.pages + page * 2, &mut word) {
            return Err(());
        }
        let block = u16::from_le_bytes(word) as u32;
        if block == 0 || block > self.block_count {
            return Ok(None);
        }
        let block = self.blocks + (block - 1) * fp::BLOCK_BYTES as u32;
        let mut base = [0u8; 4];
        if !read(block + 4 + (codepoint & 255) * 2, &mut word) || !read(block, &mut base) {
            return Err(());
        }
        let entry = u16::from_le_bytes(word) as u32;
        if entry == 0 {
            return Ok(None);
        }
        let offset = u32::from_le_bytes(base) as u64 + (entry - 1) as u64 * fp::RECORD_ALIGN as u64;
        Ok((offset < self.data_bytes as u64).then_some(offset as u32))
    }
}

/// The strikes to draw an em of `px` samples from, best first: that size, then
/// larger ones, then smaller ones, nearest first; all of the weight before any
/// of the other.
fn ranked(strikes: &[Strike], px: u32, bold: bool) -> Vec<u8> {
    let mut order: Vec<u8> = (0..strikes.len() as u8).collect();
    order.sort_by_key(|&index| {
        let strike = &strikes[index as usize];
        let size = strike.px as u32;
        (strike.bold != bold, size < px, size.abs_diff(px))
    });
    order
}

/// A pack's strikes from its head, read with `read(offset, buffer)`.
fn parse_strikes(read: &mut dyn FnMut(u32, &mut [u8]) -> bool) -> Option<(Vec<Strike>, u32)> {
    let mut head = [0u8; fp::HEADER_SIZE];
    if !read(0, &mut head) || u32_at(&head, 0)? != fp::MAGIC || u16_at(&head, 4)? != fp::VERSION {
        return None;
    }
    let (count, bytes) = (u16_at(&head, 6)? as usize, u32_at(&head, 8)?);
    if count == 0 || count > fp::MAX_STRIKES {
        return None;
    }
    let mut strikes = Vec::with_capacity(count);
    for index in 0..count {
        let mut entry = [0u8; fp::STRIKE_SIZE];
        if !read(
            (fp::HEADER_SIZE + index * fp::STRIKE_SIZE) as u32,
            &mut entry,
        ) {
            return None;
        }
        strikes.push(Strike::parse(&entry, bytes)?);
    }
    Some((strikes, bytes))
}

/// A pack in slow storage: its strikes in memory, its records read one at a
/// time by whatever task answers `FontRequest`s.
pub struct FontPackFile {
    strikes: Vec<Strike>,
}

impl FontPackFile {
    /// `read(offset, buffer)` fills the buffer or returns false.
    pub fn open(read: &mut dyn FnMut(u32, &mut [u8]) -> bool) -> Option<FontPackFile> {
        parse_strikes(read).map(|(strikes, _)| FontPackFile { strikes })
    }

    /// Read the record a request names into `out`, for `Ui::answer_font_request`.
    /// `Ok(false)` when the pack has no such glyph, `Err` when a read failed.
    pub fn read_record(
        &self,
        read: &mut dyn FnMut(u32, &mut [u8]) -> bool,
        request: FontRequest,
        out: &mut Vec<u8>,
    ) -> Result<bool, ()> {
        out.clear();
        for index in ranked(&self.strikes, request.px as u32, request.bold) {
            let strike = &self.strikes[index as usize];
            let Some(at) = strike.find(read, request.codepoint)? else {
                continue;
            };
            let left = (strike.data_bytes - at) as usize;
            let mut head = [0u8; fp::RECORD_HEAD];
            if left < head.len() || !read(strike.data + at, &mut head) {
                return Err(());
            }
            // The strike's px, then the record: a sample takes a byte and a
            // half at most.
            let samples = head[3] as usize * head[4] as usize;
            let most = fp::RECORD_HEAD + 4 + samples * 3 / 2;
            out.resize(1 + most.min(left), strike.px);
            return read(strike.data + at, &mut out[1..])
                .then_some(true)
                .ok_or(());
        }
        Ok(false)
    }
}

/// A glyph as a pack stores it: where its ink is, and its coded coverage.
#[derive(Clone, Copy)]
struct Record<'a> {
    /// Raster px of the em it was baked at; the other measures are in these.
    px: u8,
    advance: u8,
    /// Columns from the pen, and rows from the baseline up, to the ink.
    left: i8,
    rise: i8,
    w: u8,
    h: u8,
    coded: &'a [u8],
}

impl<'a> Record<'a> {
    fn parse(px: u8, bytes: &'a [u8]) -> Option<Record<'a>> {
        let head = bytes.get(..fp::RECORD_HEAD)?;
        Some(Record {
            px,
            advance: head[0],
            left: head[1] as i8,
            rise: head[2] as i8,
            w: head[3],
            h: head[4],
            coded: &bytes[fp::RECORD_HEAD..],
        })
    }

    /// Its advance in logical px at `px` logical px of the em.
    fn advance_at(&self, px: u8) -> u8 {
        let (px, em) = (px as u32, self.px as u32);
        ((self.advance as u32 * px * 2 + em) / (em * 2)).min(255) as u8
    }

    /// The ink box's levels, 0..15, into `levels`.
    fn decode(&self, levels: &mut Vec<u8>) {
        let (width, height) = (self.w as usize, self.h as usize);
        levels.clear();
        levels.resize(width * height, 0);
        if levels.is_empty() || self.coded.len() < 4 {
            return;
        }
        let (start, rest) = self.coded.split_at(4);
        let mut state = u32::from_be_bytes([start[0], start[1], start[2], start[3]]);
        let mut rest = rest.iter();
        // The part of a sample's context (font-pack.ts coverageContext) its
        // level gives to the sample right of it, to the one under it, and to
        // the ones under it on either side.
        const LEFT: [u8; 16] = [
            0, 36, 36, 36, 36, 36, 36, 36, 72, 72, 72, 72, 72, 72, 72, 108,
        ];
        const ABOVE: [u8; 16] = [0, 9, 9, 9, 9, 9, 9, 9, 18, 18, 18, 18, 18, 18, 18, 27];
        const CORNER: [u8; 16] = [0, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 2];
        // The row above, with an empty sample at each end.
        let mut above = [0u8; 257];
        for line in levels.chunks_exact_mut(width) {
            let mut left = 0u8;
            let mut corner = 0u8;
            for (x, sample) in line.iter_mut().enumerate() {
                let up = above[x + 1];
                let context = LEFT[left as usize]
                    + ABOVE[up as usize]
                    + CORNER[above[x + 2] as usize] * 3
                    + CORNER[corner as usize];
                let below = &fp::MODEL[context as usize];
                let slot = (state % fp::MODEL_TOTAL) as u16;
                // The last level whose shares start at or under the slot.
                let mut level = if slot >= below[8] { 8 } else { 0 };
                level += if slot >= below[level + 4] { 4 } else { 0 };
                level += if slot >= below[level + 2] { 2 } else { 0 };
                level += usize::from(slot >= below[level + 1]);
                let next = below
                    .get(level + 1)
                    .map_or(fp::MODEL_TOTAL, |&at| at as u32);
                let start = below[level] as u32;
                state = (next - start) * (state / fp::MODEL_TOTAL) + slot as u32 - start;
                while state < fp::STATE_LOW {
                    // A record cut short decodes to something of the right size.
                    state = (state << 8) | *rest.next().unwrap_or(&0x80) as u32;
                }
                above[x] = left;
                corner = up;
                left = level as u8;
                *sample = left;
            }
            above[width] = left;
            above[width + 1] = 0;
        }
    }
}

/// A cell to draw into: `origin` is the pen on the baseline.
struct Cell8<'a> {
    cells: &'a mut [u8],
    width: usize,
    height: usize,
    origin: (isize, isize),
}

impl Cell8<'_> {
    /// Copy a glyph of this cell's size, cut at the cell's edges.
    fn copy(&mut self, record: &Record, levels: &[u8]) {
        let left = self.origin.0 + record.left as isize;
        let top = self.origin.1 - record.rise as isize;
        let from = (-left).clamp(0, record.w as isize) as usize;
        let to = (self.width as isize - left).clamp(from as isize, record.w as isize) as usize;
        for (row, line) in levels.chunks_exact((record.w as usize).max(1)).enumerate() {
            let y = top + row as isize;
            if from < to && (0..self.height as isize).contains(&y) {
                let at = y as usize * self.width + (left + from as isize) as usize;
                for (sample, level) in self.cells[at..].iter_mut().zip(&line[from..to]) {
                    *sample = level * 17;
                }
            }
        }
    }

    /// Draw a glyph whose em is `from` samples where this cell's is `to`: the
    /// mean of the area a sample covers, or of the four nearest samples when
    /// it covers less than one.
    fn resample(&mut self, record: &Record, levels: &[u8], from: usize, to: usize) {
        let (w, h) = (record.w as usize, record.h as usize);
        // Positions along the glyph in 1/(2 * to) samples.
        let unit = 2 * to as isize;
        let reach = from.max(to) as isize;
        let span = |at: usize, origin: isize, ink: isize, limit: usize| {
            let middle = (2 * (at as isize - origin) + 1) * from as isize - ink * unit;
            let (a, b) = (middle - reach, middle + reach);
            let first = a.div_euclid(unit).max(0) as usize;
            let last = ((b + unit - 1).div_euclid(unit).max(0) as usize).min(limit);
            (a, b, first..last)
        };
        let weight = |sample: usize, a: isize, b: isize| {
            let start = sample as isize * unit;
            (b.min(start + unit) - a.max(start)) as u32
        };
        let area = (2 * reach as u64).pow(2);
        for y in 0..self.height {
            let (top, bottom, rows) = span(y, self.origin.1, -(record.rise as isize), h);
            if rows.is_empty() {
                continue;
            }
            for x in 0..self.width {
                let (left, right, columns) = span(x, self.origin.0, record.left as isize, w);
                if columns.is_empty() {
                    continue;
                }
                let mut sum = 0u64;
                for row in rows.clone() {
                    let line = &levels[row * w..(row + 1) * w];
                    let mut across = 0u32;
                    for column in columns.clone() {
                        across += line[column] as u32 * weight(column, left, right);
                    }
                    sum += across as u64 * weight(row, top, bottom) as u64;
                }
                self.cells[y * self.width + x] = ((sum * 17 + area / 2) / area) as u8;
            }
        }
    }
}

/// Whole character sets at a device's sizes, in the host's storage.
pub struct FontPack {
    storage: Rc<dyn AsRef<[u8]>>,
    strikes: Vec<Strike>,
}

fn reader(bytes: &[u8]) -> impl FnMut(u32, &mut [u8]) -> bool + '_ {
    |at, buffer| match bytes.get(at as usize..at as usize + buffer.len()) {
        Some(from) => {
            buffer.copy_from_slice(from);
            true
        }
        None => false,
    }
}

impl FontPack {
    /// `None` when `storage` does not start with a whole pack.
    pub fn parse(storage: Rc<dyn AsRef<[u8]>>) -> Option<FontPack> {
        let strikes = {
            let bytes = (*storage).as_ref();
            let (strikes, length) = parse_strikes(&mut reader(bytes))?;
            if length as usize > bytes.len() {
                return None;
            }
            strikes
        };
        Some(FontPack { storage, strikes })
    }

    pub fn strikes(&self) -> &[Strike] {
        &self.strikes
    }

    /// A character's record in the first of these strikes that has it.
    fn record(&self, order: &[u8], codepoint: u32) -> Option<Record<'_>> {
        let bytes = (*self.storage).as_ref();
        order.iter().find_map(|&index| {
            let strike = self.strikes.get(index as usize)?;
            let at = strike.find(&mut reader(bytes), codepoint).ok()??;
            let start = strike.data as usize + at as usize;
            let end = strike.data as usize + strike.data_bytes as usize;
            Record::parse(strike.px, &bytes[start..end])
        })
    }
}

/// A character asked of the larger pack in the background, and the size and
/// weight it is wanted at.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub struct FontRequest {
    pub codepoint: u32,
    /// Raster px of the em.
    pub px: u8,
    pub bold: bool,
}

#[derive(Default)]
struct Extension {
    /// A host reads one. Without it a character the pack lacks is nowhere.
    present: bool,
    /// `None` is a character neither pack has.
    known: BTreeMap<FontRequest, Option<Box<[u8]>>>,
    waiting: RefCell<BTreeSet<FontRequest>>,
    asked: RefCell<Vec<FontRequest>>,
}

/// The size, sample density and weight an application's slot asks for.
#[derive(Clone, Copy, PartialEq, Eq)]
struct FaceKey {
    px: u8,
    density: u8,
    bold: bool,
}

#[derive(Clone, Copy)]
struct Placed {
    gid: u16,
    advance: u8,
}

struct Face {
    key: FaceKey,
    /// The pack's strikes, best for this face first.
    order: Vec<u8>,
    atlas: Atlas,
    /// Logical px from a cell's left to the pen.
    pen: u8,
    /// Times this face started over.
    starts: u32,
    placed: RefCell<BTreeMap<u32, Placed>>,
    /// Ids whose cells are still to decode.
    fresh: RefCell<Vec<(u32, u16)>>,
}

impl Face {
    fn new(key: FaceKey, index: usize, strikes: &[Strike]) -> Face {
        // Logical px that hold the ink of every strike.
        let hold = |samples: fn(&Strike) -> u8| {
            let held = strikes
                .iter()
                .map(|strike| (samples(strike) as u32 * key.px as u32).div_ceil(strike.px as u32));
            held.max().unwrap_or(0).min(255)
        };
        let pen = hold(|strike| strike.left);
        let baseline = hold(|strike| strike.ascent);
        Face {
            key,
            order: ranked(strikes, key.px as u32 * key.density as u32, key.bold),
            atlas: Atlas::empty(
                (spec::SYSTEM_FONT_SLOT + index) as u8,
                if key.bold {
                    spec::font_atlas::FLAG_BOLD
                } else {
                    0
                },
                pen + hold(|strike| strike.right),
                baseline + hold(|strike| strike.descent),
                baseline,
                key.density,
                key.px,
            ),
            pen: pen as u8,
            starts: 0,
            placed: RefCell::default(),
            fresh: RefCell::default(),
        }
    }

    fn place(&self, codepoint: u32, record: &Record) -> Placed {
        let mut placed = self.placed.borrow_mut();
        // 0 is the box of a missing glyph in every atlas.
        let gid = placed.len() + 1;
        let glyph = Placed {
            gid: u16::try_from(gid).unwrap_or(0),
            advance: record.advance_at(self.key.px),
        };
        if glyph.gid != 0 {
            placed.insert(codepoint, glyph);
            self.fresh.borrow_mut().push((codepoint, glyph.gid));
        }
        glyph
    }
}

/// Where a character that an application's atlas lacks is drawn from.
pub(crate) struct Placement {
    pub slot: u8,
    pub gid: u16,
    pub advance: f32,
    /// Logical px from a cell's left to the pen, and to its baseline.
    pub pen: f32,
    pub baseline: f32,
}

pub(crate) enum Found {
    Glyph(Placement),
    /// On its way: `advance` is the room to keep for it.
    Pending {
        advance: f32,
    },
    /// In no pack.
    Absent,
}

pub(crate) struct SystemFonts {
    pack: FontPack,
    extension: Extension,
    faces: Vec<Face>,
    /// The face of each application slot: index + 1, 0 without one.
    face_of: [u8; spec::MAX_FONT_SLOTS],
    epoch: u64,
    pending: Cell<u32>,
}

impl SystemFonts {
    pub fn new(pack: FontPack) -> SystemFonts {
        SystemFonts {
            pack,
            extension: Extension::default(),
            faces: Vec::new(),
            face_of: [0; spec::MAX_FONT_SLOTS],
            epoch: 0,
            pending: Cell::new(0),
        }
    }

    /// Moves when glyph ids or advances given before no longer hold.
    pub fn epoch(&self) -> u64 {
        self.epoch
    }

    /// Counts the characters met on their way: a text whose layout moves it
    /// is not ready to be drawn.
    pub fn pending(&self) -> u32 {
        self.pending.get()
    }

    pub fn atlas(&self, slot: u8) -> Option<&Atlas> {
        let index = (slot as usize).checked_sub(spec::SYSTEM_FONT_SLOT)?;
        self.faces.get(index).map(|face| &face.atlas)
    }

    /// Moves when the cells of a face's atlas change, and says how: the low 32
    /// bits are its glyph count, which grows as cells are added after the ones
    /// there are, and the high 32 bits move when the face starts over. While
    /// those stay, a renderer that keeps a texture of the face adds the cells
    /// it lacks and leaves the rest.
    pub fn revision(&self, slot: u8) -> Option<u64> {
        let index = (slot as usize).checked_sub(spec::SYSTEM_FONT_SLOT)?;
        let face = self.faces.get(index)?;
        Some((face.starts as u64) << 32 | face.atlas.glyph_count as u64)
    }

    /// Whether a character can be on its way.
    pub fn has_extension(&self) -> bool {
        self.extension.present
    }

    pub fn set_extension(&mut self, present: bool) {
        self.extension = Extension {
            present,
            ..Extension::default()
        };
        self.epoch += 1;
    }

    /// Give an application's slot the face its atlas asks for.
    pub fn bind(&mut self, atlas: &Atlas) {
        let key = FaceKey {
            px: atlas.em_px,
            density: atlas.raster_density,
            bold: atlas.flags & spec::font_atlas::FLAG_BOLD != 0,
        };
        let index = self.faces.iter().position(|face| face.key == key);
        let index = index.unwrap_or_else(|| {
            let index = self.faces.len();
            if index < spec::SYSTEM_FONT_SLOTS {
                self.faces.push(Face::new(key, index, self.pack.strikes()));
            }
            index
        });
        // More sizes than faces: the slot keeps the box of a missing glyph.
        self.face_of[atlas.slot as usize] = if index < self.faces.len() {
            index as u8 + 1
        } else {
            0
        };
    }

    fn face(&self, slot: u8) -> Option<&Face> {
        let index = (*self.face_of.get(slot as usize)? as usize).checked_sub(1)?;
        self.faces.get(index)
    }

    /// A character's record for a face: `Ok(None)` when it is in no pack,
    /// `Err` while the larger one is not read yet.
    fn record(&self, face: &Face, codepoint: u32) -> Result<Option<Record<'_>>, FontRequest> {
        if let Some(record) = self.pack.record(&face.order, codepoint) {
            return Ok(Some(record));
        }
        if !self.extension.present {
            return Ok(None);
        }
        let request = FontRequest {
            codepoint,
            px: (face.key.px as u32 * face.key.density as u32).min(255) as u8,
            bold: face.key.bold,
        };
        match self.extension.known.get(&request) {
            Some(answer) => Ok(answer
                .as_deref()
                .and_then(|bytes| Record::parse(*bytes.first()?, &bytes[1..]))),
            None => Err(request),
        }
    }

    fn ask(&self, request: FontRequest) {
        if self.extension.waiting.borrow_mut().insert(request) {
            self.extension.asked.borrow_mut().push(request);
        }
    }

    /// The advance of a character in `slot`'s face, for measuring; `None`
    /// when it is in no pack. A wide one takes an em unread.
    pub fn advance(&self, slot: u8, codepoint: u32) -> Option<f32> {
        let face = self.face(slot)?;
        if is_wide(codepoint) {
            return Some(face.key.px as f32);
        }
        if let Some(placed) = face.placed.borrow().get(&codepoint) {
            return Some(placed.advance as f32);
        }
        match self.record(face, codepoint) {
            Ok(record) => record.map(|record| record.advance_at(face.key.px) as f32),
            Err(request) => {
                self.ask(request);
                Some(pending_advance(face.key.px))
            }
        }
    }

    /// The glyph of a character in `slot`'s face, for drawing. `wait` asks the
    /// larger pack for one that is not here; without it that one is absent.
    pub fn place(&self, slot: u8, codepoint: u32, wait: bool) -> Found {
        let Some(face) = self.face(slot) else {
            return Found::Absent;
        };
        let known = face.placed.borrow().get(&codepoint).copied();
        let placed = match known {
            Some(placed) => placed,
            None => match self.record(face, codepoint) {
                Ok(Some(record)) => face.place(codepoint, &record),
                Ok(None) => return Found::Absent,
                Err(_) if !wait => return Found::Absent,
                Err(request) => {
                    self.ask(request);
                    self.pending.set(self.pending.get().wrapping_add(1));
                    return Found::Pending {
                        advance: if is_wide(codepoint) {
                            face.key.px as f32
                        } else {
                            pending_advance(face.key.px)
                        },
                    };
                }
            },
        };
        if placed.gid == 0 {
            return Found::Absent;
        }
        Found::Glyph(Placement {
            slot: face.atlas.slot,
            gid: placed.gid,
            advance: placed.advance as f32,
            pen: face.pen as f32,
            baseline: face.atlas.baseline as f32,
        })
    }

    /// Requests made since the last call.
    pub fn take_requests(&mut self) -> Vec<FontRequest> {
        core::mem::take(self.extension.asked.get_mut())
    }

    /// The answer to a request: its record, or `None` for a character the
    /// larger pack lacks too. False when nothing waits for it.
    pub fn answer(&mut self, request: FontRequest, record: Option<&[u8]>) -> bool {
        if !self.extension.waiting.get_mut().remove(&request) {
            return false;
        }
        // Placed glyphs keep their cells: a forgotten record is asked for
        // again by a face that has not drawn it.
        if self.extension.known.len() >= EXTENSION_RECORDS {
            self.extension.known.clear();
        }
        self.extension
            .known
            .insert(request, record.map(|bytes| bytes.into()));
        self.epoch += 1;
        true
    }

    /// Decode the cells of the ids given since the last call. True when there
    /// were any.
    pub fn settle(&mut self) -> bool {
        let mut any = false;
        let mut levels = Vec::new();
        for index in 0..self.faces.len() {
            let fresh = core::mem::take(self.faces[index].fresh.get_mut());
            if fresh.is_empty() {
                continue;
            }
            any = true;
            // Taken out while `record` borrows the packs.
            let mut cells = core::mem::take(self.faces[index].atlas.bitmap.to_mut());
            let face = &self.faces[index];
            let (width, height) = (
                face.atlas.coverage_width() as usize,
                face.atlas.coverage_height() as usize,
            );
            let density = face.key.density as isize;
            let origin = (
                face.pen as isize * density,
                face.atlas.baseline as isize * density,
            );
            let em = face.key.px as usize * face.key.density as usize;
            let last = fresh.iter().map(|&(_, gid)| gid).max().unwrap_or(0);
            cells.resize((last as usize + 1) * width * height, 0);
            for (codepoint, gid) in fresh {
                let Ok(Some(record)) = self.record(face, codepoint) else {
                    continue;
                };
                record.decode(&mut levels);
                let mut cell = Cell8 {
                    cells: &mut cells[gid as usize * width * height..][..width * height],
                    width,
                    height,
                    origin,
                };
                if record.px as usize == em {
                    cell.copy(&record, &levels);
                } else {
                    cell.resample(&record, &levels, record.px as usize, em);
                }
            }
            let face = &mut self.faces[index];
            face.atlas.bitmap = cells.into();
            face.atlas.glyph_count = last + 1;
        }
        any
    }

    /// At a frame's start: a face past its budget starts over. True when one
    /// did, and glyph ids drawn before mean other glyphs from now on.
    pub fn trim(&mut self) -> bool {
        let mut any = false;
        for face in &mut self.faces {
            if face.atlas.bitmap.len() > FACE_BYTES {
                face.placed.get_mut().clear();
                face.fresh.get_mut().clear();
                face.atlas.clear();
                face.starts = face.starts.wrapping_add(1);
                any = true;
            }
        }
        self.epoch += u64::from(any);
        any
    }
}

/// The room kept for a narrow character before its glyph is here.
fn pending_advance(px: u8) -> f32 {
    (px as u32 * 11).div_ceil(20) as f32
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{spec, Ui};
    use alloc::string::String;

    const PACK: &[u8] = include_bytes!("../tests/data/system-font.pack");
    const EXTENSION: &[u8] = include_bytes!("../tests/data/system-font-extension.pack");

    fn pack() -> Rc<dyn AsRef<[u8]>> {
        Rc::new(PACK)
    }

    /// The sample of a fixture glyph's ink (tests/font-pack.test.ts).
    fn level(codepoint: u32, x: u32, y: u32) -> u8 {
        match y {
            0 => 255,
            1 => 0,
            _ => ((x + 2 * y + codepoint) % 16) as u8 * 17,
        }
    }

    /// A baked atlas of 16 px: 'a' of advance 8, and the box.
    fn baked(slot: u8, density: u8, flags: u8, extra: &[u32]) -> Vec<u8> {
        let mut chars = alloc::vec!['a' as u32, 0xfffd];
        chars.extend_from_slice(extra);
        chars.sort();
        let mut out = Vec::new();
        out.extend_from_slice(&spec::font_atlas::MAGIC.to_le_bytes());
        out.extend_from_slice(&spec::font_atlas::VERSION.to_le_bytes());
        out.extend_from_slice(&(chars.len() as u16).to_le_bytes());
        out.extend_from_slice(&[8, 20, 15, 22, slot, flags, density, 16]);
        let mut gid = 1u16;
        for &cp in &chars {
            out.extend_from_slice(&cp.to_le_bytes());
            let own = if cp == 0xfffd { 0 } else { gid };
            out.extend_from_slice(&own.to_le_bytes());
            out.extend_from_slice(&[8, 0]);
            gid += u16::from(cp != 0xfffd);
        }
        let cell = 8 * 20 * density as usize * density as usize;
        out.resize(out.len() + cell * chars.len(), 0xff);
        out
    }

    fn text(ui: &mut Ui, text: &str) -> i32 {
        let node = ui.create_node(spec::NodeType::Text as u8);
        ui.set_text(node, text);
        let absolute = spec::PosType::Absolute as u32 as f64;
        ui.set_prop(node, spec::prop::POS_TYPE, absolute);
        ui.set_prop(node, spec::prop::INSET_L, 10.0);
        ui.set_prop(node, spec::prop::INSET_T, 10.0);
        ui.set_prop(node, spec::prop::FONT_SLOT, 2.0);
        ui.insert_before(spec::ROOT_ID, node, 0);
        node
    }

    fn ui(extension: bool) -> Ui {
        let mut ui = Ui::new();
        assert!(ui.set_system_font(pack()));
        ui.set_system_font_extension(extension);
        assert!(ui.load_font_atlas(&baked(2, 1, 0, &[])));
        ui
    }

    /// Every glyph a frame draws: slot, gid, x, y.
    fn glyphs(ui: &mut Ui) -> Vec<(u8, u16, i32, i32)> {
        let words = ui.draw().words.clone();
        let (mut at, mut out) = (0, Vec::new());
        while at < words.len() {
            assert_eq!(
                words[at],
                spec::draw_op::GLYPH_RUN,
                "text draws glyph runs alone"
            );
            let (slot, count) = (words[at + 1] as u8, words[at + 1] >> 16);
            for glyph in 0..count as usize {
                let (xy, gid) = (words[at + 3 + glyph * 2], words[at + 4 + glyph * 2] as u16);
                let atlas = ui.font_atlas(slot).expect("the run's atlas");
                assert!(gid < atlas.glyph_count, "a drawn glyph has a cell");
                out.push((slot, gid, (xy as i16) as i32, (xy >> 16) as i16 as i32));
            }
            at += 3 + count as usize * 2;
        }
        out
    }

    #[test]
    fn a_missing_character_is_drawn_from_the_pack_on_the_same_baseline() {
        let mut ui = ui(false);
        assert_eq!(ui.measure_text("a中é", 2), 8.0 + 16.0 + 9.0);
        text(&mut ui, "a中é");
        let drawn = glyphs(&mut ui);
        let face = spec::SYSTEM_FONT_SLOT as u8;
        // The strike reaches 13 rows over the baseline and one column left of
        // the pen; the text's own baseline is 15 rows down its 20 row cell,
        // which sits one row down the 22 px line.
        let baseline = 10 + 1 + 15;
        assert_eq!(
            drawn,
            [
                (2, 1, 10, 11),
                (face, 1, 10 + 8 - 1, baseline - 13),
                (face, 2, 10 + 8 + 16 - 1, baseline - 13),
            ]
        );
        assert_eq!(ui.glyph_misses(), 0);
        let atlas = ui.font_atlas(face).unwrap();
        assert_eq!((atlas.cell_w, atlas.cell_h, atlas.baseline), (16, 15, 13));
        let cell = atlas.glyph_rows(1);
        for y in 0..15u32 {
            for x in 0..16u32 {
                let ink = if (2..16).contains(&x) {
                    level(0x4e2d, x - 2, y)
                } else {
                    0
                };
                assert_eq!(cell[(y * 16 + x) as usize], ink, "中 at {x},{y}");
            }
        }
    }

    #[test]
    fn a_face_follows_the_slots_weight_size_and_density() {
        let mut ui = Ui::new();
        assert!(ui.load_font_atlas(&baked(2, 2, 0, &[])));
        assert!(ui.load_font_atlas(&baked(9, 1, spec::font_atlas::FLAG_BOLD, &[])));
        assert!(ui.set_system_font(pack()));
        let regular = text(&mut ui, "中");
        let _ = glyphs(&mut ui);
        let sharp = ui.font_atlas(spec::SYSTEM_FONT_SLOT as u8).unwrap();
        // 16 px at two samples a pixel is the 32 px strike as it is.
        assert_eq!(
            (sharp.raster_density, sharp.cell_w, sharp.cell_h),
            (2, 16, 15)
        );
        assert_eq!(sharp.glyph_rows(1)[2 + 2], 255);
        ui.set_prop(regular, spec::prop::FONT_SLOT, 9.0);
        let slots: Vec<u8> = glyphs(&mut ui).iter().map(|g| g.0).collect();
        assert_eq!(slots, [spec::SYSTEM_FONT_SLOT as u8 + 1]);
        // Bold is there at 32 px alone, and drawn at half of it: the mean of
        // the full first row and the empty second.
        let bold = ui.font_atlas(slots[0]).unwrap();
        assert_eq!(bold.flags, spec::font_atlas::FLAG_BOLD);
        let top = (bold.baseline as usize - 13) * bold.cell_w as usize;
        let middle = bold.glyph_rows(1)[top + 8];
        assert!((120..=135).contains(&middle), "{middle}");
    }

    #[test]
    fn a_character_the_bold_strike_lacks_comes_from_the_regular_one() {
        let mut ui = Ui::new();
        assert!(ui.load_font_atlas(&baked(9, 2, spec::font_atlas::FLAG_BOLD, &[])));
        assert!(ui.set_system_font(pack()));
        let node = text(&mut ui, "î中");
        ui.set_prop(node, spec::prop::FONT_SLOT, 9.0);
        assert_eq!(glyphs(&mut ui).iter().filter(|g| g.0 != 9).count(), 2);
        assert_eq!(ui.glyph_misses(), 0);
    }

    #[test]
    fn the_framework_slots_take_ideographs_from_the_pack_and_an_applications_do_not() {
        let mut ui = ui(false);
        assert!(ui.load_font_atlas(&baked(2, 1, 0, &[0x4e2d, 0x9f98])));
        assert!(ui.load_font_atlas(&baked(30, 1, 0, &[0x4e2d])));
        let node = text(&mut ui, "中龘");
        let face = spec::SYSTEM_FONT_SLOT as u8;
        assert_eq!(ui.measure_text("中龘", 2), 32.0);
        // What the pack lacks stays the atlas's own glyph, an em wide.
        let drawn: Vec<(u8, i32)> = glyphs(&mut ui).iter().map(|g| (g.0, g.2)).collect();
        assert_eq!(drawn, [(2, 26), (face, 9)]);
        ui.set_prop(node, spec::prop::FONT_SLOT, 30.0);
        assert_eq!(ui.measure_text("中", 30), 8.0);
        assert!(glyphs(&mut ui).iter().all(|g| g.0 != 2));
        assert_eq!(glyphs(&mut ui)[0].0, 30);
    }

    #[test]
    fn joiners_and_selectors_take_no_room() {
        let joined = "\u{e9}\u{fe0f}\u{ee}\u{200d}\u{1f3fb}\r";
        let mut ui = ui(false);
        assert_eq!(ui.measure_text(joined, 2), ui.measure_text("\u{e9}\u{ee}", 2));
        text(&mut ui, joined);
        ui.tick();
        assert_eq!(glyphs(&mut ui).len(), 2);
    }

    #[test]
    fn a_character_in_no_pack_is_a_box_from_the_first_frame() {
        let mut ui = ui(false);
        assert_eq!(ui.measure_text("龘", 2), 16.0);
        text(&mut ui, "中龘中");
        let drawn: Vec<(u8, u16)> = glyphs(&mut ui).iter().map(|g| (g.0, g.1)).collect();
        let face = spec::SYSTEM_FONT_SLOT as u8;
        assert_eq!(drawn, [(2, 0), (face, 1), (face, 1)]);
        assert!(ui.take_font_requests().is_empty());
        assert!(ui.glyph_misses() > 0);
    }

    fn read(at: u32, buffer: &mut [u8]) -> bool {
        reader(EXTENSION)(at, buffer)
    }

    #[test]
    fn a_text_waits_whole_for_the_larger_pack() {
        let mut ui = ui(true);
        let node = text(&mut ui, "a中龘กa");
        let width = ui.measure_text("a中龘", 2);
        assert!(glyphs(&mut ui).is_empty(), "no part of the text shows");
        let file = FontPackFile::open(&mut read).unwrap();
        let mut requests = ui.take_font_requests();
        requests.sort();
        let codepoints: Vec<u32> = requests.iter().map(|r| r.codepoint).collect();
        assert_eq!(codepoints, [0x0e01, 0x9f98]);
        // Asked once, however many frames pass.
        assert!(glyphs(&mut ui).is_empty());
        assert!(ui.take_font_requests().is_empty());
        let mut record = Vec::new();
        for (index, &request) in requests.iter().enumerate() {
            assert!(
                glyphs(&mut ui).is_empty(),
                "nothing shows before the last answer"
            );
            assert_eq!(file.read_record(&mut read, request, &mut record), Ok(true));
            ui.answer_font_request(request, Some(&record));
            assert_eq!(index == 1, !glyphs(&mut ui).is_empty());
        }
        assert_eq!(glyphs(&mut ui).len(), 5);
        assert_eq!(ui.measure_text("a中龘", 2), width);
        assert_eq!(ui.measure_text("ก", 2), 9.0);
        // A character the larger pack lacks too is a box once that is known.
        ui.set_text(node, "中鿿");
        assert!(glyphs(&mut ui).is_empty());
        let request = ui.take_font_requests()[0];
        assert_eq!(file.read_record(&mut read, request, &mut record), Ok(false));
        ui.answer_font_request(request, None);
        let drawn: Vec<(u8, u16)> = glyphs(&mut ui).iter().map(|g| (g.0, g.1)).collect();
        assert_eq!(drawn[0], (2, 0));
        assert_eq!(drawn.len(), 2);
        assert!(ui.take_font_requests().is_empty());
    }

    #[test]
    fn a_text_that_grows_keeps_what_it_has_shown() {
        let mut ui = ui(true);
        let node = text(&mut ui, "中文");
        let shown = glyphs(&mut ui);
        assert_eq!(shown.len(), 2);
        ui.set_text(node, "中文a龘a");
        assert_eq!(glyphs(&mut ui), shown, "the new end waits, whole");
        for request in ui.take_font_requests() {
            ui.answer_font_request(request, None);
        }
        assert_eq!(glyphs(&mut ui).len(), 5);
        // Another text, even one that starts alike, has shown nothing.
        ui.set_text(node, "中a鿿");
        assert!(glyphs(&mut ui).is_empty());
    }

    /// A paragraph as a framework lays it out: a text node a line, in a view.
    struct Paragraph {
        group: i32,
        nodes: Vec<i32>,
        lines: Vec<String>,
        /// What each line drew in the last frame that had the whole paragraph.
        shown: Vec<String>,
    }

    impl Paragraph {
        fn new(ui: &mut Ui) -> Paragraph {
            let group = ui.create_node(spec::NodeType::View as u8);
            ui.set_prop(group, spec::prop::TEXT_GROUP, 1.0);
            ui.set_prop(group, spec::prop::WIDTH, 400.0);
            ui.insert_before(spec::ROOT_ID, group, 0);
            Paragraph {
                group,
                nodes: Vec::new(),
                lines: Vec::new(),
                shown: Vec::new(),
            }
        }

        fn set(&mut self, ui: &mut Ui, line: usize, top: f64, text: String) {
            if line == self.nodes.len() {
                let node = ui.create_node(spec::NodeType::Text as u8);
                let absolute = spec::PosType::Absolute as u32 as f64;
                ui.set_prop(node, spec::prop::POS_TYPE, absolute);
                ui.set_prop(node, spec::prop::INSET_L, 10.0);
                ui.set_prop(node, spec::prop::INSET_T, top);
                ui.set_prop(node, spec::prop::FONT_SLOT, 2.0);
                ui.insert_before(self.group, node, 0);
                self.nodes.push(node);
                self.lines.push(String::new());
                self.shown.push(String::new());
            }
            ui.set_text(self.nodes[line], &text);
            self.lines[line] = text;
        }
    }

    /// Paragraphs that stream in, are replaced and wait for rare characters,
    /// with every frame looked at: a paragraph is whole, or it is what it was
    /// when it was last whole.
    #[test]
    fn no_frame_shows_a_paragraph_with_a_character_missing() {
        const COMMON: [char; 5] = ['a', '中', '文', 'é', ' '];
        const LINES: usize = 3;
        let mut seed = 7u32;
        let mut random = |below: u32| {
            seed = seed.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
            (seed >> 8) % below
        };
        for _ in 0..40 {
            let mut ui = ui(true);
            let mut known = BTreeSet::new();
            let mut waiting: Vec<FontRequest> = Vec::new();
            let mut paragraphs: Vec<Paragraph> = (0..3).map(|_| Paragraph::new(&mut ui)).collect();
            let (mut held, mut kept) = (0, 0);
            for _ in 0..60 {
                for (index, paragraph) in paragraphs.iter_mut().enumerate() {
                    if random(3) == 0 {
                        continue;
                    }
                    let replace = random(8) == 0;
                    let line = if replace || paragraph.lines.is_empty() {
                        random(paragraph.lines.len().max(1) as u32) as usize
                    } else {
                        let last = paragraph.lines.len() - 1;
                        last + usize::from(last + 1 < LINES && random(4) == 0)
                    };
                    let mut text = match paragraph.lines.get(line) {
                        // A line stays inside the screen.
                        Some(text) if !replace && text.chars().count() < 20 => text.clone(),
                        _ => String::new(),
                    };
                    for _ in 0..1 + random(3) {
                        text.push(match random(9) {
                            0 => char::from_u32(0x3400 + random(200)).unwrap(),
                            other => COMMON[other as usize % COMMON.len()],
                        });
                    }
                    let top = (index * LINES + line) as f64 * 24.0;
                    paragraph.set(&mut ui, line, top, text);
                }
                let mut rows = BTreeMap::new();
                for glyph in glyphs(&mut ui) {
                    let atlas = ui.font_atlas(glyph.0).unwrap();
                    let row = (glyph.3 + atlas.baseline as i32) / 24;
                    *rows.entry(row as usize).or_insert(0) += 1;
                }
                for (index, paragraph) in paragraphs.iter_mut().enumerate() {
                    let ready = |text: &String| {
                        text.chars()
                            .all(|c| COMMON.contains(&c) || known.contains(&(c as u32)))
                    };
                    let whole = paragraph.lines.iter().all(ready);
                    for (line, text) in paragraph.lines.iter().enumerate() {
                        let shown = &mut paragraph.shown[line];
                        if whole {
                            shown.clone_from(text);
                        }
                        let expected = if text.starts_with(shown.as_str()) {
                            shown.chars().count()
                        } else {
                            0
                        };
                        let drawn = rows.get(&(index * LINES + line)).copied().unwrap_or(0);
                        assert_eq!(drawn, expected, "{text:?}, shown before: {shown:?}");
                        held += usize::from(!whole && expected == 0);
                        kept += usize::from(!whole && expected > 0);
                    }
                }
                waiting.extend(ui.take_font_requests());
                for _ in 0..random(3) {
                    if waiting.is_empty() {
                        break;
                    }
                    let request = waiting.swap_remove(random(waiting.len() as u32) as usize);
                    known.insert(request.codepoint);
                    ui.answer_font_request(request, None);
                }
            }
            assert!(held > 0 && kept > 0, "both cases were met");
        }
    }

    #[test]
    fn transformed_text_has_its_new_glyphs_in_the_first_frame() {
        let mut ui = ui(false);
        let node = text(&mut ui, "a中");
        ui.set_prop(node, spec::prop::ROTATE, 30.0);
        let words = ui.draw().words.clone();
        let mut frame = alloc::vec![0u8; spec::SCREEN_W as usize * spec::SCREEN_H as usize * 4];
        pocket_raster::render(&ui, &words, &mut frame);
        let first = frame.clone();
        let words = ui.draw().words.clone();
        pocket_raster::render(&ui, &words, &mut frame);
        assert!(first.iter().any(|&byte| byte != 0 && byte != 255));
        assert!(first == frame, "the second frame adds nothing");
    }

    #[test]
    fn a_full_face_starts_over_at_a_frames_start() {
        let mut ui = ui(false);
        text(&mut ui, "中文");
        let before = glyphs(&mut ui);
        let revision = ui.raster_revision();
        let face = spec::SYSTEM_FONT_SLOT as u8;
        let cells = ui.font_atlas_revision(face);
        assert_eq!(glyphs(&mut ui), before);
        assert_eq!(ui.raster_revision(), revision);
        assert_eq!(ui.font_atlas_revision(face), cells);
        let bitmap = &mut ui.fonts.system_mut().unwrap().faces[0].atlas.bitmap;
        bitmap.to_mut().resize(FACE_BYTES + 1, 0);
        assert_eq!(glyphs(&mut ui), before);
        assert_ne!(ui.raster_revision(), revision);
        assert_eq!((cells, ui.font_atlas_revision(face)), (3, 1 << 32 | 3));
        assert_eq!(ui.font_atlas(face).unwrap().glyph_count, 3);
        assert_eq!(ui.font_atlas(face).unwrap().glyph_rows(1)[2], 255);
    }

    #[test]
    fn a_long_text_takes_each_glyph_once() {
        let mut ui = ui(false);
        let long: String = core::iter::repeat_n("中文é", 200).collect();
        text(&mut ui, &long);
        let _ = glyphs(&mut ui);
        let face = ui.font_atlas(spec::SYSTEM_FONT_SLOT as u8).unwrap();
        assert_eq!(face.glyph_count, 4);
    }

    #[test]
    fn a_pack_that_is_cut_short_is_refused() {
        for length in [0, 15, 40, PACK.len() - 1] {
            let bytes: Rc<dyn AsRef<[u8]>> = Rc::new(&PACK[..length]);
            assert!(FontPack::parse(bytes).is_none(), "{length} bytes");
        }
        let mut ui = Ui::new();
        assert!(!ui.set_system_font(Rc::new(EXTENSION[1..].to_vec())));
    }

    #[test]
    fn resampling_keeps_flat_coverage_flat() {
        let levels = [12u8; 40 * 40];
        let record = Record {
            px: 28,
            advance: 28,
            left: -4,
            rise: 30,
            w: 40,
            h: 40,
            coded: &[],
        };
        for em in [26, 14, 28, 72] {
            let mut cells = [0u8; 24 * 24];
            let mut cell = Cell8 {
                cells: &mut cells,
                width: 24,
                height: 24,
                origin: (2, 14),
            };
            cell.resample(&record, &levels, 28, em);
            assert_eq!(cells[8 * 24 + 8], 12 * 17, "28 to {em}");
        }
    }

    #[test]
    fn a_damaged_record_decodes_to_its_size() {
        let mut levels = Vec::new();
        for coded in [&[][..], &[0; 4], &[255; 40], &[1, 2, 3, 4, 5]] {
            let record = Record {
                px: 16,
                advance: 16,
                left: 0,
                rise: 12,
                w: 255,
                h: 9,
                coded,
            };
            record.decode(&mut levels);
            assert_eq!(levels.len(), 255 * 9);
            assert!(levels.iter().all(|&level| level < 16));
        }
    }

    #[test]
    fn draw_cache_respects_pending_extension_text_groups_and_shown_prefixes() {
        let mut ui = ui(true);
        let group = ui.create_node(spec::NodeType::View as u8);
        ui.set_prop(group, spec::prop::TEXT_GROUP, 1.0);
        ui.set_prop(group, spec::prop::WIDTH, 400.0);
        ui.insert_before(spec::ROOT_ID, group, 0);

        let add_line = |ui: &mut Ui, parent: i32, top: f64, run: &str| {
            let node = ui.create_node(spec::NodeType::Text as u8);
            ui.set_prop(node, spec::prop::POS_TYPE, spec::PosType::Absolute as u8 as f64);
            ui.set_prop(node, spec::prop::INSET_L, 10.0);
            ui.set_prop(node, spec::prop::INSET_T, top);
            ui.set_prop(node, spec::prop::FONT_SLOT, 2.0);
            ui.set_text(node, run);
            ui.insert_before(parent, node, 0);
            node
        };

        let line1 = add_line(&mut ui, group, 10.0, "中文");
        let line2 = add_line(&mut ui, group, 40.0, "a中");
        let standalone = add_line(&mut ui, spec::ROOT_ID, 80.0, "a");

        // Warm DrawCache: Draw 1 settles '中'/'文' into the system face; Draw 2
        // passes the stability gate; Draw 3 caches the settled tree.
        ui.tick();
        let initial = ui.draw().words.clone();
        assert_eq!(initial, ui.draw_uncached().words);
        assert_eq!(ui.draw().words, initial);
        assert_eq!(ui.draw().words, initial);
        assert!(ui.draw_cache_info().1 > 0);

        // Grow line1 to a ready string and line2 to include a pending extension glyph ('龘').
        // Even across multiple draws while waiting, DrawCache must not cache the rolled-back
        // or prefix output, and must show the previously shown prefix (not full line1).
        ui.set_text(line1, "中文a");
        ui.set_text(line2, "a中龘");
        ui.set_text(standalone, "aก");
        ui.tick();
        for _ in 0..3 {
            let cached = ui.draw().words.clone();
            let uncached = ui.draw_uncached().words.clone();
            assert_eq!(cached, uncached, "waiting text group and standalone must match uncached");
            assert_eq!(cached, initial, "waiting pass must replay previously shown prefixes only");
        }

        // Answer the extension requests; cache must invalidate via system_epoch / raster_revision
        // and draw the complete updated lines.
        let file = FontPackFile::open(&mut read).unwrap();
        let mut record = Vec::new();
        for request in ui.take_font_requests() {
            assert_eq!(file.read_record(&mut read, request, &mut record), Ok(true));
            ui.answer_font_request(request, Some(&record));
        }
        ui.tick();
        let resolved = ui.draw().words.clone();
        assert_ne!(resolved, initial);
        assert_eq!(resolved, ui.draw_uncached().words);
        // Settled group can now cache cleanly (Draw 1 above settled '龘'/'ก').
        assert_eq!(ui.draw().words, resolved);
        assert_eq!(ui.draw().words, resolved);
        assert!(ui.draw_cache_info().1 > 0);
    }

    #[test]
    fn draw_cache_handles_unsettled_transformed_system_font_retries_and_auxiliary() {
        let mut ui = ui(false);
        let aux_root = ui.create_auxiliary_surface(160.0, 120.0);

        let first = text(&mut ui, "a中");
        ui.set_prop(first, spec::prop::ROTATE, 30.0);

        // First draw settles '中' on retry; DrawCache must not cache the unsettled attempt.
        ui.tick();
        let w1 = ui.draw().words.clone();
        assert!(!w1.is_empty());
        assert_eq!(w1, ui.draw_uncached().words);
        // Warm cache on second frame so `first` is cached with page revision 2.
        assert_eq!(ui.draw().words, w1);
        assert!(ui.draw_cache_info().1 > 0);

        // Now add a second transformed system-font text after `first` with an undecoded glyph '文'.
        // Attempt 1 settles '文' (growing system_revision), invalidating DrawCache so `first`
        // does not replay a vacated glyph-page handle on Attempt 2.
        let second = text(&mut ui, "文");
        ui.set_prop(second, spec::prop::INSET_T, 50.0);
        ui.set_prop(second, spec::prop::SCALE, 1.5);
        ui.tick();
        let w2 = ui.draw().words.clone();
        assert_eq!(w2, ui.draw_uncached().words);
        // Verify every texture handle in the DrawList resolves cleanly during rasterization.
        let mut frame = alloc::vec![0u8; spec::SCREEN_W as usize * spec::SCREEN_H as usize * 4];
        pocket_raster::render(&ui, &w2, &mut frame);
        let mut ref_frame = alloc::vec![0u8; frame.len()];
        let uncached = ui.draw_uncached().words.clone();
        pocket_raster::render(&ui, &uncached, &mut ref_frame);
        assert_eq!(frame, ref_frame);

        // Auxiliary surface transformed system-font retry with brand-new glyph 'é'.
        let aux_text = ui.create_node(spec::NodeType::Text as u8);
        ui.set_text(aux_text, "é");
        ui.set_prop(aux_text, spec::prop::POS_TYPE, spec::PosType::Absolute as u8 as f64);
        ui.set_prop(aux_text, spec::prop::INSET_L, 10.0);
        ui.set_prop(aux_text, spec::prop::INSET_T, 10.0);
        ui.set_prop(aux_text, spec::prop::FONT_SLOT, 2.0);
        ui.set_prop(aux_text, spec::prop::ROTATE, 20.0);
        ui.insert_before(aux_root, aux_text, 0);
        ui.tick();
        let aux_words = ui.draw_auxiliary().unwrap().words.clone();
        assert!(!aux_words.is_empty());
        assert_eq!(aux_words, ui.draw_auxiliary_uncached().unwrap().words);
    }
}
