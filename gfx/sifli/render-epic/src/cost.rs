//! What commands cost, in cycles of a 240 MHz SF32LB5x with the target in
//! PSRAM. The emitter compares these sums to choose between drawing blank
//! pixels and issuing another command.

use crate::geom::Rect;

/// Programming a command, its interrupt and the CPU work around it.
pub(crate) const COMMAND: u32 = 1000;

/// One row of a coverage blend `width` pixels wide. Over a known color the
/// engine leaves the target unread.
pub(crate) const fn blend_row(width: u32, known: bool) -> u32 {
    if known {
        30 + width * 24 / 10
    } else {
        110 + width * 57 / 10
    }
}

/// One coverage blend over `area`.
pub(crate) const fn blend(area: Rect, known: bool) -> u32 {
    COMMAND + area.h * blend_row(area.w, known)
}

/// One solid fill of `area`.
pub(crate) const fn fill(area: Rect, opaque: bool) -> u32 {
    COMMAND
        + area.h
            * if opaque {
                25 + area.w * 23 / 10
            } else {
                110 + area.w * 56 / 10
            }
}

/// One gradient over `area`.
pub(crate) const fn gradient(area: Rect, opaque: bool) -> u32 {
    COMMAND
        + area.h
            * if opaque {
                60 + area.w * 32 / 10
            } else {
                110 + area.w * 66 / 10
            }
}

/// One image blended over `area`, with the CPU's part: clearing its pixels.
pub(crate) const fn image(area: Rect) -> u32 {
    COMMAND + area.h * (110 + area.w * 7)
}

/// A CPU batch over `pixels`: set up the rasterizer, copy the pixels out of
/// the target and back, and wait in between.
pub(crate) const fn batch(pixels: u32) -> u32 {
    6000 + pixels.saturating_mul(8)
}
