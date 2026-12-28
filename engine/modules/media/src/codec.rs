//! Byte codecs for streamed assets: the PackBits-style RLE and the QOI chunk
//! stream pinned in contracts/spec/spec.ts.
//!
//! PackBits:
//!   control byte c < 128  -> copy the next c+1 literal bytes
//!   control byte c >= 128 -> repeat the next byte (c - 126) times  [2..129]
//!
//! Encoding happens compiler-side (spec.ts packbitsEncode, qoiEncode); the core
//! only decodes, and only accepts streams that decode to EXACTLY the expected
//! pixel-stream size — anything else is a malformed asset, not a best-effort
//! partial texture.

/// Decode a PackBits-RLE stream into `dst`. Returns true only when `src` is
/// consumed completely (no overrun, no trailing bytes) AND exactly
/// `dst.len()` bytes were produced; on false, `dst` contents are unspecified.
/// Never panics on malformed input — every read/write is bounds-checked
/// before it happens.
pub fn packbits_decode(src: &[u8], dst: &mut [u8]) -> bool {
    walk_packbits(src, dst.len(), Some(dst))
}

/// Check a package stream at admission without allocating its decoded size.
pub fn packbits_valid(src: &[u8], byte_len: usize) -> bool {
    walk_packbits(src, byte_len, None)
}

fn walk_packbits(src: &[u8], byte_len: usize, mut dst: Option<&mut [u8]>) -> bool {
    let mut i = 0usize; // src cursor
    let mut o = 0usize; // dst cursor
    while i < src.len() {
        let c = src[i];
        i += 1;
        if c < 128 {
            // Literal copy: next c+1 bytes verbatim.
            let n = c as usize + 1;
            if i + n > src.len() || o + n > byte_len {
                return false;
            }
            if let Some(out) = &mut dst {
                out[o..o + n].copy_from_slice(&src[i..i + n]);
            }
            i += n;
            o += n;
        } else {
            // Run: repeat the next byte (c - 126) times [2..129].
            let n = c as usize - 126;
            if i >= src.len() || o + n > byte_len {
                return false;
            }
            let b = src[i];
            i += 1;
            if let Some(out) = &mut dst {
                out[o..o + n].fill(b);
            }
            o += n;
        }
    }
    o == byte_len
}

/// Decode a QOI chunk stream (spec.ts "QOI chunk stream") into `dst`, RGBA8
/// pixels. Returns true only when `src` is consumed completely and exactly
/// `dst.len()` bytes were produced; on false, `dst` contents are unspecified.
/// Never panics on malformed input.
pub fn qoi_decode(src: &[u8], dst: &mut [u8]) -> bool {
    let mut seen = [[0u8; 4]; 64];
    let mut pixel = [0u8, 0, 0, 255];
    let mut run = 0u8;
    let mut src = src.iter();
    let mut out = dst.chunks_exact_mut(4);
    if !out.size_hint().1.is_some_and(|n| n > 0) {
        return src.next().is_none();
    }
    for to in out.by_ref() {
        if run > 0 {
            run -= 1;
            to.copy_from_slice(&pixel);
            continue;
        }
        let Some(&op) = src.next() else {
            return false;
        };
        let [r, g, b, a] = pixel;
        match op {
            0xfe | 0xff => {
                for channel in 0..if op == 0xff { 4 } else { 3 } {
                    let Some(&value) = src.next() else {
                        return false;
                    };
                    pixel[channel] = value;
                }
            }
            0xc0.. => run = op & 63,
            0x80.. => {
                let Some(&second) = src.next() else {
                    return false;
                };
                let green = (op & 63).wrapping_sub(32);
                let around = green.wrapping_sub(8);
                pixel = [
                    r.wrapping_add(around).wrapping_add(second >> 4),
                    g.wrapping_add(green),
                    b.wrapping_add(around).wrapping_add(second & 15),
                    a,
                ];
            }
            0x40.. => {
                pixel = [
                    r.wrapping_add((op >> 4) & 3).wrapping_sub(2),
                    g.wrapping_add((op >> 2) & 3).wrapping_sub(2),
                    b.wrapping_add(op & 3).wrapping_sub(2),
                    a,
                ];
            }
            _ => pixel = seen[op as usize],
        }
        if op < 0xc0 || op >= 0xfe {
            let [r, g, b, a] = pixel.map(usize::from);
            seen[(r * 3 + g * 5 + b * 7 + a * 11) & 63] = pixel;
        }
        to.copy_from_slice(&pixel);
    }
    run == 0 && src.next().is_none() && out.into_remainder().is_empty()
}
