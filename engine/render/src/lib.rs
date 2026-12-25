//! Decode the closed DrawList operation set without copying its words.
//!
//! Scissor records contain absolute logical coordinates, already intersected
//! with ancestor clips by the producer. Each operation carries the current
//! clip intersected with the caller's viewport. The decoder and producer use
//! the same DrawList version; unknown operations cannot be skipped because
//! operation headers do not carry a length.
//!
//! [`Operation::record`] decodes a record's fields. The `record` module holds
//! the field types and the gradient corner mapping. The `batch` module builds
//! driver-defined vertices and merges adjacent draw ranges with equal keys.
//! The `build` module walks a DrawList into a vertex stream and batches under
//! a driver's [`Backend`] policies.
//!
//! `tex_cache` retains device textures until the submissions that read them
//! retire; `glyph_pages` expands font coverage into pages and masks; `damage`
//! compares DrawLists for one persistent target and plans the regions to
//! repaint.

#![no_std]

extern crate alloc;

use pocket_drivers::DamageRect;
use pocket_spec::draw_op;

pub mod batch;
pub mod build;
pub mod damage;
pub mod glyph_pages;
pub mod record;
pub mod tex_cache;

pub use batch::{append_batch, quad, triangle, Batch, Vertex};
pub use build::{build, Backend, Fill, GlyphCell, Source, TextQuad};
pub use pocket_spec::DRAW_LIST_VERSION;
pub use record::{gradient_corners, record, Corners, Record, TextRun};
pub const MAX_CLIP_DEPTH: usize = 32;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum DecodeError {
    UnknownOperation,
    Truncated,
    ClipOverflow,
    ClipUnderflow,
    UnbalancedClip,
}

/// A borrowed record from the original DrawList, including its opcode word.
/// Coordinates in `clip` are logical pixels; the consumer applies its scale.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Operation<'a> {
    pub opcode: u32,
    pub words: &'a [u32],
    pub clip: DamageRect,
}

/// Number of words in the complete operation at `at`.
pub fn word_len(words: &[u32], at: usize) -> Result<usize, DecodeError> {
    let words = words.get(at..).ok_or(DecodeError::Truncated)?;
    let opcode = *words.first().ok_or(DecodeError::Truncated)?;
    let len = match opcode {
        draw_op::RECT => 4,
        draw_op::GRAD_RECT => 6,
        draw_op::GLYPH_RUN => {
            let count = (words.get(1).ok_or(DecodeError::Truncated)? >> 16) as usize;
            3 + count * 2
        }
        draw_op::TEX_QUAD => 9,
        draw_op::SCISSOR => 3,
        draw_op::SCISSOR_POP => 1,
        draw_op::TRI => 7,
        draw_op::TEX_TRI => 12,
        draw_op::TEXT_RUN | draw_op::TEXT_RUN_XF => {
            let bytes = *words.get(7).ok_or(DecodeError::Truncated)? as usize;
            let header = if opcode == draw_op::TEXT_RUN {
                8usize
            } else {
                12
            };
            header
                .checked_add(bytes.div_ceil(4))
                .ok_or(DecodeError::Truncated)?
        }
        _ => return Err(DecodeError::UnknownOperation),
    };
    if len > words.len() {
        Err(DecodeError::Truncated)
    } else {
        Ok(len)
    }
}

/// The two signed 16-bit coordinates of an XY word.
#[inline]
pub fn xy(word: u32) -> (i32, i32) {
    (word as u16 as i16 as i32, (word >> 16) as u16 as i16 as i32)
}

/// The two unsigned 16-bit extents of a WH word.
#[inline]
pub fn wh(word: u32) -> (i32, i32) {
    ((word & 0xffff) as i32, (word >> 16) as i32)
}

/// Signed XY and unsigned width/height packed into two DrawList words.
pub fn logical_rect(xy_word: u32, wh_word: u32) -> DamageRect {
    let (x, y) = xy(xy_word);
    let (width, height) = wh(wh_word);
    DamageRect::new(x, y, x + width, y + height)
}

/// Allocation-free iterator. An error is yielded once and ends iteration.
/// Reaching the end with an outstanding scissor yields `UnbalancedClip`.
#[derive(Clone)]
pub struct DrawOps<'a> {
    words: &'a [u32],
    at: usize,
    viewport: DamageRect,
    clip: DamageRect,
    /// Offsets of the open SCISSOR records, outermost first.
    stack: [usize; MAX_CLIP_DEPTH],
    depth: usize,
    finished: bool,
}

impl<'a> DrawOps<'a> {
    pub fn new(words: &'a [u32], viewport: DamageRect) -> Self {
        Self {
            words,
            at: 0,
            viewport,
            clip: viewport,
            stack: [0; MAX_CLIP_DEPTH],
            depth: 0,
            finished: false,
        }
    }

    /// The offset of the next record, or the record which failed to decode.
    pub fn position(&self) -> usize {
        self.at
    }

    #[inline(always)]
    pub(crate) fn current_clip(&self) -> DamageRect {
        self.clip
    }

    #[inline(always)]
    pub(crate) fn set_position(&mut self, at: usize) {
        self.at = at;
    }

    /// This state over `words`, whose records before the current position are
    /// the ones already read.
    pub(crate) fn rebind_words<'b>(&self, words: &'b [u32]) -> DrawOps<'b> {
        DrawOps {
            words,
            at: self.at,
            viewport: self.viewport,
            clip: self.clip,
            stack: self.stack,
            depth: self.depth,
            finished: self.finished,
        }
    }

    /// The clip a SCISSOR record at `at` sets.
    #[inline]
    fn scissor(&self, at: usize) -> DamageRect {
        self.viewport
            .intersect(logical_rect(self.words[at + 1], self.words[at + 2]))
    }

    #[inline]
    fn push_clip(&mut self) -> Result<(), DecodeError> {
        if self.depth == MAX_CLIP_DEPTH {
            return Err(DecodeError::ClipOverflow);
        }
        self.stack[self.depth] = self.at;
        self.depth += 1;
        self.clip = self.scissor(self.at);
        Ok(())
    }

    #[inline]
    fn pop_clip(&mut self) -> Result<(), DecodeError> {
        if self.depth == 0 {
            return Err(DecodeError::ClipUnderflow);
        }
        self.depth -= 1;
        self.clip = match self.depth {
            0 => self.viewport,
            open => self.scissor(self.stack[open - 1]),
        };
        Ok(())
    }

    pub(crate) fn same_clip_state(&self, other: &DrawOps<'_>) -> bool {
        self.depth == other.depth
            && self.clip == other.clip
            && self.stack[..self.depth.saturating_sub(1)]
                .iter()
                .zip(&other.stack)
                .all(|(&at, &other_at)| self.scissor(at) == other.scissor(other_at))
    }

    /// Advance across complete operations ending at or before `limit`, updating
    /// the scissor stack and skipping 4-word `RECT` runs without constructing
    /// `Operation` records.
    pub(crate) fn advance_to(&mut self, limit: usize) -> Result<(), DecodeError> {
        let words = self.words;
        let bound = limit.min(words.len());
        while self.at < bound {
            while self.at + 4 <= bound && words[self.at] == draw_op::RECT {
                self.at += 4;
            }
            if self.at >= bound {
                break;
            }
            let len = word_len(words, self.at)?;
            if self.at + len > limit {
                break;
            }
            match words[self.at] {
                draw_op::SCISSOR => {
                    self.push_clip().inspect_err(|_| self.finished = true)?;
                }
                draw_op::SCISSOR_POP => {
                    self.pop_clip().inspect_err(|_| self.finished = true)?;
                }
                _ => {}
            }
            self.at += len;
        }
        Ok(())
    }

    /// Follow `other` to `new_at` across records both lists share, from a
    /// position where both had the same clip state.
    pub(crate) fn sync_state_from(&mut self, other: &DrawOps<'_>, new_at: usize) {
        // Scopes opened among the shared records sit at the same distance
        // from the end of the run in both lists; older scopes stay open.
        let run = new_at - self.at;
        for (at, &other_at) in self.stack.iter_mut().zip(&other.stack[..other.depth]) {
            let to_end = other.at - other_at;
            if to_end <= run {
                *at = new_at - to_end;
            }
        }
        self.at = new_at;
        self.clip = other.clip;
        self.depth = other.depth;
        self.finished = other.finished;
    }

    pub(crate) fn validate_rest(&mut self) -> Result<(), DecodeError> {
        if self.finished {
            return Ok(());
        }
        let mut at = self.at;
        let mut depth = self.depth;
        let words = self.words;
        while at < words.len() {
            while at + 4 <= words.len() && words[at] == draw_op::RECT {
                at += 4;
            }
            if at >= words.len() {
                break;
            }
            let len = word_len(words, at)?;
            match words[at] {
                draw_op::SCISSOR => {
                    if depth == MAX_CLIP_DEPTH {
                        self.finished = true;
                        return Err(DecodeError::ClipOverflow);
                    }
                    depth += 1;
                }
                draw_op::SCISSOR_POP => {
                    if depth == 0 {
                        self.finished = true;
                        return Err(DecodeError::ClipUnderflow);
                    }
                    depth -= 1;
                }
                _ => {}
            }
            at += len;
        }
        self.at = at;
        self.depth = depth;
        self.finished = true;
        if depth == 0 {
            Ok(())
        } else {
            Err(DecodeError::UnbalancedClip)
        }
    }

    /// Skip up to `count` operations of a list that decodes.
    pub(crate) fn skip_ops(&mut self, count: usize) {
        for _ in 0..count {
            if !matches!(self.step(), Some(Ok(_))) {
                break;
            }
        }
    }

    #[inline(always)]
    fn decode(&mut self) -> Result<Operation<'a>, DecodeError> {
        let len = word_len(self.words, self.at)?;
        let words = &self.words[self.at..self.at + len];
        let opcode = words[0];
        match opcode {
            draw_op::SCISSOR => self.push_clip()?,
            draw_op::SCISSOR_POP => self.pop_clip()?,
            _ => {}
        }
        self.at += len;
        Ok(Operation {
            opcode,
            words,
            clip: self.clip,
        })
    }
}

impl<'a> DrawOps<'a> {
    /// [`next`](Iterator::next), inlined where a loop decodes many operations.
    #[inline(always)]
    pub(crate) fn step(&mut self) -> Option<Result<Operation<'a>, DecodeError>> {
        if self.finished {
            return None;
        }
        if self.at == self.words.len() {
            self.finished = true;
            return if self.depth == 0 {
                None
            } else {
                Some(Err(DecodeError::UnbalancedClip))
            };
        }
        let result = self.decode();
        if result.is_err() {
            self.finished = true;
        }
        Some(result)
    }
}

impl<'a> Iterator for DrawOps<'a> {
    type Item = Result<Operation<'a>, DecodeError>;

    fn next(&mut self) -> Option<Self::Item> {
        self.step()
    }
}

impl core::iter::FusedIterator for DrawOps<'_> {}

pub fn validate(words: &[u32], viewport: DamageRect) -> Result<(), DecodeError> {
    DrawOps::new(words, viewport).validate_rest()
}
