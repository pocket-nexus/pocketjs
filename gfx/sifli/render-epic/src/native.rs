//! The `.epic` native texture table baked by `tools/build/sifli/epic.ts`.
//!
//! Little-endian. A 16-byte header (magic `EPIC`, version 2, entry count,
//! total length, reserved) precedes 32-byte entries sorted by source digest:
//! u64 source, u32 payload offset (a multiple of 64), u32 payload length,
//! u16 width, u16 height, u8 [`NativeFormat`], u8 flags (1: every texel of
//! the portable texture is opaque), u16 strips, 8 reserved bytes. An L8
//! payload starts with its 1024-byte BGRA palette. An EZIP payload is one
//! stream: its big-endian header repeats the length (u32 at 0) and the size
//! (u16 at 8 and 10).
//!
//! The payload shows the texture cut into `strips` pieces of equal width that
//! lie one below the other, the left one first. Width and height are those of
//! the payload. EZIP decodes full rows, so a frame of a sprite atlas costs
//! less in a narrow image.
//!
//! The source digest is FNV-1a 64 over the portable texture as the core
//! holds it, a little-endian u32 in place of each byte: width and height in
//! one word, the `tex_format` code, the `INDEXED8` palette, then the decoded
//! pixels, padded with zeros to a whole word. Package textures carry no names
//! on this side of the runtime, so the digest is what pairs a native copy
//! with the texture it replaces.

use pocket_drivers::TexView;
use pocket_spec as spec;

use crate::executor::NativeFormat;

pub const MAGIC: u32 = u32::from_le_bytes(*b"EPIC");
pub const VERSION: u16 = 2;
const HEADER_BYTES: usize = 16;
const ENTRY_BYTES: usize = 32;
const PAYLOAD_ALIGN: usize = 64;
const PALETTE_BYTES: usize = 1024;
const FLAG_OPAQUE: u8 = 1;
/// The fixed part of a stream's header and the offset of one block.
const EZIP_HEADER_BYTES: usize = 24;

/// One native copy from the table.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct NativeTexture<'a> {
    pub format: NativeFormat,
    pub width: u32,
    pub height: u32,
    /// Pieces of the portable texture, one below the other in this copy.
    pub strips: u32,
    /// Every texel of the portable texture is opaque.
    pub opaque: bool,
    pub pixels: &'a [u8],
    pub palette: Option<&'a [u8]>,
}

/// A validated table. Construction checks every entry, so lookups only
/// slice.
#[derive(Clone, Copy, Debug)]
pub struct NativeTable<'a> {
    bytes: &'a [u8],
    count: usize,
}

impl<'a> NativeTable<'a> {
    /// `None` for a malformed table, or a table whose storage is not 64-byte
    /// aligned.
    pub fn parse(bytes: &'a [u8]) -> Option<Self> {
        if bytes.len() < HEADER_BYTES
            || !(bytes.as_ptr() as usize).is_multiple_of(PAYLOAD_ALIGN)
            || u32_at(bytes, 0) != MAGIC
            || u16_at(bytes, 4) != VERSION
            || u32_at(bytes, 8) as usize != bytes.len()
        {
            return None;
        }
        let count = u16_at(bytes, 6) as usize;
        let entries_end = HEADER_BYTES.checked_add(count.checked_mul(ENTRY_BYTES)?)?;
        if entries_end > bytes.len() {
            return None;
        }
        let table = Self { bytes, count };
        let mut previous = None;
        for index in 0..count {
            let source = table.source(index);
            if previous.is_some_and(|previous| previous >= source) {
                return None;
            }
            previous = Some(source);
            table.entry(index)?;
        }
        Some(table)
    }

    pub fn len(&self) -> usize {
        self.count
    }

    pub fn is_empty(&self) -> bool {
        self.count == 0
    }

    /// The native copy of the texture whose source digest is `source`.
    pub fn find(&self, source: u64) -> Option<NativeTexture<'a>> {
        let (mut low, mut high) = (0, self.count);
        while low < high {
            let middle = (low + high) / 2;
            match self.source(middle).cmp(&source) {
                core::cmp::Ordering::Less => low = middle + 1,
                core::cmp::Ordering::Greater => high = middle,
                core::cmp::Ordering::Equal => return self.entry(middle),
            }
        }
        None
    }

    fn source(&self, index: usize) -> u64 {
        u64_at(self.bytes, HEADER_BYTES + index * ENTRY_BYTES)
    }

    fn entry(&self, index: usize) -> Option<NativeTexture<'a>> {
        let at = HEADER_BYTES + index * ENTRY_BYTES;
        let offset = u32_at(self.bytes, at + 8) as usize;
        let length = u32_at(self.bytes, at + 12) as usize;
        let width = u16_at(self.bytes, at + 16) as u32;
        let height = u16_at(self.bytes, at + 18) as u32;
        let strips = u16_at(self.bytes, at + 22) as u32;
        let format = match self.bytes[at + 20] {
            0 => NativeFormat::Rgb565,
            1 => NativeFormat::Bgra8888,
            2 => NativeFormat::L8,
            3 => NativeFormat::Rgb888,
            4 => NativeFormat::Ezip,
            _ => return None,
        };
        let payload = self.bytes.get(offset..offset.checked_add(length)?)?;
        let texels = (width as usize).checked_mul(height as usize)?;
        if width == 0
            || height == 0
            || strips == 0
            || !height.is_multiple_of(strips)
            || !offset.is_multiple_of(PAYLOAD_ALIGN)
        {
            return None;
        }
        let (palette, pixels) = match format {
            NativeFormat::L8 => {
                let (palette, pixels) = payload.split_at_checked(PALETTE_BYTES)?;
                (Some(palette), pixels)
            }
            _ => (None, payload),
        };
        let bytes_per_texel = match format {
            NativeFormat::Rgb565 => 2,
            NativeFormat::Bgra8888 => 4,
            NativeFormat::Rgb888 => 3,
            NativeFormat::L8 => 1,
            NativeFormat::Ezip => 0,
        };
        let complete = if format == NativeFormat::Ezip {
            pixels.len() >= EZIP_HEADER_BYTES
                && pixels[..4] == (length as u32).to_be_bytes()
                && pixels[8..10] == (width as u16).to_be_bytes()
                && pixels[10..12] == (height as u16).to_be_bytes()
        } else {
            pixels.len() == texels.checked_mul(bytes_per_texel)?
        };
        if !complete {
            return None;
        }
        Some(NativeTexture {
            format,
            width,
            height,
            strips,
            opaque: self.bytes[at + 21] & FLAG_OPAQUE != 0,
            pixels,
            palette,
        })
    }
}

/// FNV-1a 64 of a portable texture, as the baker computes it. `None` for a
/// layout the baker does not convert.
pub fn source_digest(view: &TexView<'_>) -> Option<u64> {
    let bytes_per_texel = match view.format {
        spec::tex_format::BGR565 | spec::tex_format::RGB565 | spec::tex_format::ABGR4444 => 2,
        spec::tex_format::RGBA8 => 4,
        spec::tex_format::INDEXED8 => 1,
        _ => return None,
    };
    let length = (view.w as usize)
        .checked_mul(view.h as usize)?
        .checked_mul(bytes_per_texel)?;
    let mut hash = Fnv::new();
    hash.word(view.w | view.h << 16);
    hash.word(view.format);
    if view.format == spec::tex_format::INDEXED8 {
        hash.write(view.palette?.get(..PALETTE_BYTES)?);
    }
    hash.write(view.pixels.get(..length)?);
    Some(hash.finish())
}

struct Fnv(u64);

impl Fnv {
    const fn new() -> Self {
        Self(0xcbf2_9ce4_8422_2325)
    }
    fn word(&mut self, word: u32) {
        self.0 = (self.0 ^ word as u64).wrapping_mul(0x0100_0000_01b3);
    }
    fn write(&mut self, bytes: &[u8]) {
        let (words, rest) = bytes.as_chunks::<4>();
        for word in words {
            self.word(u32::from_le_bytes(*word));
        }
        if !rest.is_empty() {
            let mut last = [0; 4];
            last[..rest.len()].copy_from_slice(rest);
            self.word(u32::from_le_bytes(last));
        }
    }
    const fn finish(&self) -> u64 {
        self.0
    }
}

fn u16_at(bytes: &[u8], at: usize) -> u16 {
    u16::from_le_bytes([bytes[at], bytes[at + 1]])
}

fn u32_at(bytes: &[u8], at: usize) -> u32 {
    u32::from_le_bytes(bytes[at..at + 4].try_into().unwrap())
}

fn u64_at(bytes: &[u8], at: usize) -> u64 {
    u64::from_le_bytes(bytes[at..at + 8].try_into().unwrap())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn source_digest_distinguishes_rgb565_from_bgr565() {
        let pixels = [0x00, 0xf8, 0x1f, 0x00];
        let rgb = source_digest(&TexView {
            pixels: &pixels,
            w: 2,
            h: 1,
            format: spec::tex_format::RGB565,
            palette: None,
            linear: false,
        });
        let bgr = source_digest(&TexView {
            pixels: &pixels,
            w: 2,
            h: 1,
            format: spec::tex_format::BGR565,
            palette: None,
            linear: false,
        });
        assert!(rgb.is_some());
        assert!(bgr.is_some());
        assert_ne!(rgb, bgr);
    }
}
