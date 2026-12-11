//! Plate composition: kit pieces stamped into one opaque PSM_5650 texture.
//!
//! A plate is composed in three passes over its stamps, whatever order they
//! were queued in: BASE pieces are drawn over the fill, then every SHADOW
//! piece adds its alpha into a coverage mask (the darkest piece wins where
//! two overlap, so crossing shadows do not darken twice) and the mask
//! multiplies the plate once, then OVER pieces are drawn on top. A piece
//! drawn over the plate blends with straight alpha scaled by the stamp's
//! alpha.
//!
//! PSM_5650 texels are `b << 11 | g << 5 | r` (framework/compiler/pak.ts).

use alloc::vec;
use alloc::vec::Vec;

use pocketjs_core::spec::psm;

/// A decoded piece: straight-alpha RGBA texels, row-major.
#[derive(Clone, Debug, PartialEq)]
pub struct Rgba {
    pub w: u32,
    pub h: u32,
    pub px: Vec<[u8; 4]>,
}

impl Rgba {
    /// Decode a texture's bytes (`psm`, with its 1024-byte ABGR palette for
    /// PSM_T8). None for an unknown format or short data.
    pub fn decode(pixels: &[u8], w: u32, h: u32, format: u32, palette: Option<&[u8]>) -> Option<Rgba> {
        let n = w as usize * h as usize;
        let mut px = Vec::with_capacity(n);
        match format {
            psm::PSM_8888 => {
                for c in pixels.get(..n * 4)?.chunks_exact(4) {
                    px.push([c[0], c[1], c[2], c[3]]);
                }
            }
            psm::PSM_5650 => {
                for c in pixels.get(..n * 2)?.chunks_exact(2) {
                    px.push(unpack_565(u16::from_le_bytes([c[0], c[1]])));
                }
            }
            psm::PSM_4444 => {
                for c in pixels.get(..n * 2)?.chunks_exact(2) {
                    let v = u16::from_le_bytes([c[0], c[1]]);
                    let e = |s: u16| ((v >> s) & 15) as u8 * 17;
                    px.push([e(0), e(4), e(8), e(12)]);
                }
            }
            psm::PSM_T8 => {
                let palette = palette.filter(|p| p.len() >= 1024)?;
                for &i in pixels.get(..n)? {
                    let o = i as usize * 4;
                    px.push([palette[o], palette[o + 1], palette[o + 2], palette[o + 3]]);
                }
            }
            _ => return None,
        }
        Some(Rgba { w, h, px })
    }

    pub fn at(&self, x: u32, y: u32) -> [u8; 4] {
        self.px[(y * self.w + x) as usize]
    }
}

#[inline]
pub fn pack_565(r: u8, g: u8, b: u8) -> u16 {
    ((b as u16 >> 3) << 11) | ((g as u16 >> 2) << 5) | (r as u16 >> 3)
}

#[inline]
pub fn unpack_565(v: u16) -> [u8; 4] {
    let r = (v & 31) as u8;
    let g = ((v >> 5) & 63) as u8;
    let b = (v >> 11) as u8;
    [(r << 3) | (r >> 2), (g << 2) | (g >> 4), (b << 3) | (b >> 2), 255]
}

/// An opaque PSM_5650 target: `bytes` holds `w × h` little-endian texels.
pub struct Target<'a> {
    pub bytes: &'a mut [u8],
    pub w: u32,
    pub h: u32,
}

impl Target<'_> {
    #[inline]
    fn get(&self, i: usize) -> u16 {
        u16::from_le_bytes([self.bytes[i * 2], self.bytes[i * 2 + 1]])
    }

    #[inline]
    fn put(&mut self, i: usize, v: u16) {
        let b = v.to_le_bytes();
        self.bytes[i * 2] = b[0];
        self.bytes[i * 2 + 1] = b[1];
    }

    pub fn fill(&mut self, r: u8, g: u8, b: u8) {
        let v = pack_565(r, g, b);
        for i in 0..(self.w * self.h) as usize {
            self.put(i, v);
        }
    }

    /// The rows and columns of a piece placed with its top-left at (x, y)
    /// that land inside the target: (target x0, y0, piece x0, y0, w, h).
    fn clip(&self, piece: &Rgba, x: i32, y: i32) -> Option<(u32, u32, u32, u32, u32, u32)> {
        let x0 = x.max(0);
        let y0 = y.max(0);
        let x1 = (x + piece.w as i32).min(self.w as i32);
        let y1 = (y + piece.h as i32).min(self.h as i32);
        (x1 > x0 && y1 > y0).then(|| (x0 as u32, y0 as u32, (x0 - x) as u32, (y0 - y) as u32, (x1 - x0) as u32, (y1 - y0) as u32))
    }

    /// Draw `piece` over the target with straight alpha times `alpha`.
    pub fn over(&mut self, piece: &Rgba, x: i32, y: i32, alpha: f32) {
        let Some((tx, ty, px, py, w, h)) = self.clip(piece, x, y) else { return };
        let k = (alpha.clamp(0.0, 1.0) * 256.0) as u32;
        for row in 0..h {
            for col in 0..w {
                let s = piece.at(px + col, py + row);
                let a = (s[3] as u32 * k) >> 8;
                if a == 0 {
                    continue;
                }
                let i = ((ty + row) * self.w + tx + col) as usize;
                if a >= 255 {
                    self.put(i, pack_565(s[0], s[1], s[2]));
                    continue;
                }
                let d = unpack_565(self.get(i));
                let mix = |s: u8, d: u8| ((s as u32 * a + d as u32 * (255 - a) + 127) / 255) as u8;
                self.put(i, pack_565(mix(s[0], d[0]), mix(s[1], d[1]), mix(s[2], d[2])));
            }
        }
    }

    /// Multiply the target by `1 - mask / 255`.
    pub fn shade(&mut self, mask: &[u8]) {
        for (i, &m) in mask.iter().enumerate().take((self.w * self.h) as usize) {
            if m == 0 {
                continue;
            }
            let d = unpack_565(self.get(i));
            let keep = 255 - m as u32;
            let f = |c: u8| ((c as u32 * keep + 127) / 255) as u8;
            self.put(i, pack_565(f(d[0]), f(d[1]), f(d[2])));
        }
    }
}

/// The shadow coverage mask of a plate: one byte per texel.
pub fn shadow_mask(w: u32, h: u32) -> Vec<u8> {
    vec![0; (w * h) as usize]
}

/// Add a shadow piece's alpha (times `alpha`) into `mask`, keeping the
/// largest coverage of each texel.
pub fn add_shadow(mask: &mut [u8], w: u32, h: u32, piece: &Rgba, x: i32, y: i32, alpha: f32) {
    let k = (alpha.clamp(0.0, 1.0) * 256.0) as u32;
    for row in 0..piece.h as i32 {
        let ty = y + row;
        if ty < 0 || ty >= h as i32 {
            continue;
        }
        for col in 0..piece.w as i32 {
            let tx = x + col;
            if tx < 0 || tx >= w as i32 {
                continue;
            }
            let a = ((piece.at(col as u32, row as u32)[3] as u32 * k) >> 8).min(255) as u8;
            let i = (ty as u32 * w + tx as u32) as usize;
            if a > mask[i] {
                mask[i] = a;
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn piece(w: u32, h: u32, c: [u8; 4]) -> Rgba {
        Rgba { w, h, px: vec![c; (w * h) as usize] }
    }

    fn texel(t: &Target<'_>, x: u32, y: u32) -> [u8; 4] {
        unpack_565(t.get((y * t.w + x) as usize))
    }

    #[test]
    fn rgb565_round_trips_the_pak_layout() {
        // pak.ts: (b >> 3) << 11 | (g >> 2) << 5 | r >> 3.
        assert_eq!(pack_565(255, 0, 0), 31);
        assert_eq!(pack_565(0, 255, 0), 63 << 5);
        assert_eq!(pack_565(0, 0, 255), 31 << 11);
        assert_eq!(unpack_565(pack_565(200, 100, 40)), [206, 101, 41, 255]);
    }

    #[test]
    fn decode_reads_every_texture_format() {
        let rgba = Rgba::decode(&[1, 2, 3, 4], 1, 1, psm::PSM_8888, None).unwrap();
        assert_eq!(rgba.px, vec![[1, 2, 3, 4]]);
        let v = pack_565(255, 0, 255).to_le_bytes();
        assert_eq!(Rgba::decode(&v, 1, 1, psm::PSM_5650, None).unwrap().px, vec![[255, 0, 255, 255]]);
        let v = ((15u16 << 12) | (8 << 4)).to_le_bytes();
        assert_eq!(Rgba::decode(&v, 1, 1, psm::PSM_4444, None).unwrap().px, vec![[0, 136, 0, 255]]);
        let mut palette = vec![0u8; 1024];
        palette[4..8].copy_from_slice(&[9, 8, 7, 6]);
        assert_eq!(Rgba::decode(&[1], 1, 1, psm::PSM_T8, Some(&palette)).unwrap().px, vec![[9, 8, 7, 6]]);
        assert!(Rgba::decode(&[1], 1, 1, psm::PSM_T8, None).is_none());
    }

    #[test]
    fn over_blends_with_straight_alpha_and_clips_at_the_edges() {
        let mut bytes = vec![0u8; 4 * 4 * 2];
        let mut t = Target { bytes: &mut bytes, w: 4, h: 4 };
        t.fill(0, 0, 0);
        t.over(&piece(2, 2, [255, 255, 255, 255]), -1, -1, 1.0);
        assert_eq!(texel(&t, 0, 0), [255, 255, 255, 255]);
        assert_eq!(texel(&t, 1, 0), [0, 0, 0, 255], "only one texel of the piece is inside");
        t.over(&piece(1, 1, [255, 0, 0, 128]), 2, 2, 1.0);
        let c = texel(&t, 2, 2);
        assert!((c[0] as i32 - 132).abs() <= 4, "{c:?}");
        t.over(&piece(1, 1, [255, 0, 0, 255]), 3, 3, 0.5);
        assert!((texel(&t, 3, 3)[0] as i32 - 128).abs() <= 8, "stamp alpha halves an opaque piece");
    }

    #[test]
    fn crossing_shadows_take_the_darkest_coverage_once() {
        let (w, h) = (4, 1);
        let mut mask = shadow_mask(w, h);
        add_shadow(&mut mask, w, h, &piece(3, 1, [0, 0, 0, 100]), 0, 0, 1.0);
        add_shadow(&mut mask, w, h, &piece(3, 1, [0, 0, 0, 160]), 1, 0, 1.0);
        assert_eq!(mask, vec![100, 160, 160, 160]);
        let mut bytes = vec![0u8; 8];
        let mut t = Target { bytes: &mut bytes, w, h };
        t.fill(200, 200, 200);
        t.shade(&mask);
        assert_eq!(texel(&t, 0, 0)[1], 121, "200 · (1 - 100/255) = 121.6, 6-bit green");
        assert!(texel(&t, 2, 0)[1] < texel(&t, 0, 0)[1]);
    }
}
