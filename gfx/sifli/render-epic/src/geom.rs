//! Integer geometry shared by the planner, the emitter, and executors.
//!
//! Logical coordinates are DrawList viewport pixels ([`Clip`], half-open,
//! signed). Physical coordinates are target pixels after the integer render
//! scale ([`Rect`], unsigned).

pub use pocket_drivers::DamageRect as Clip;
pub use pocket_render::{logical_rect, wh, xy};

/// Physical target rectangle using half-open bounds.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Rect {
    pub x: u32,
    pub y: u32,
    pub w: u32,
    pub h: u32,
}

impl Rect {
    #[inline]
    pub const fn area(self) -> u32 {
        self.w.saturating_mul(self.h)
    }

    #[inline]
    pub const fn is_empty(self) -> bool {
        self.w == 0 || self.h == 0
    }

    /// Whether every pixel of `other` lies in this rectangle.
    #[inline]
    pub const fn contains(self, other: Rect) -> bool {
        self.x <= other.x
            && self.y <= other.y
            && self.x + self.w >= other.x + other.w
            && self.y + self.h >= other.y + other.h
    }

    /// Whether two non-empty rectangles share a pixel.
    #[inline]
    pub const fn touches(self, other: Rect) -> bool {
        self.x < other.x + other.w
            && other.x < self.x + self.w
            && self.y < other.y + other.h
            && other.y < self.y + self.h
    }

    /// Smallest rectangle that holds two non-empty ones.
    pub fn union(self, other: Rect) -> Rect {
        let x = self.x.min(other.x);
        let y = self.y.min(other.y);
        Rect {
            x,
            y,
            w: (self.x + self.w).max(other.x + other.w) - x,
            h: (self.y + self.h).max(other.y + other.h) - y,
        }
    }

    /// What is left of this rectangle when `other`, which touches but does
    /// not contain it, cuts off a side; otherwise all of it.
    pub fn without(self, other: Rect) -> Rect {
        let (right, bottom) = (self.x + self.w, self.y + self.h);
        let (other_right, other_bottom) = (other.x + other.w, other.y + other.h);
        let mut rest = self;
        if other.x <= self.x && other_right >= right {
            if other.y <= self.y {
                rest.y = other_bottom;
                rest.h = bottom - other_bottom;
            } else if other_bottom >= bottom {
                rest.h = other.y - self.y;
            }
        } else if other.y <= self.y && other_bottom >= bottom {
            if other.x <= self.x {
                rest.x = other_right;
                rest.w = right - other_right;
            } else if other_right >= right {
                rest.w = other.x - self.x;
            }
        }
        rest
    }

    /// What is left without `hole`, which lies inside: the rows above and
    /// below it in full, then the columns beside it. Parts may be empty.
    pub const fn subtract(self, hole: Rect) -> [Rect; 4] {
        let (right, bottom) = (self.x + self.w, self.y + self.h);
        let (hole_right, hole_bottom) = (hole.x + hole.w, hole.y + hole.h);
        [
            Rect {
                h: hole.y - self.y,
                ..self
            },
            Rect {
                y: hole_bottom,
                h: bottom - hole_bottom,
                ..self
            },
            Rect {
                w: hole.x - self.x,
                y: hole.y,
                h: hole.h,
                ..self
            },
            Rect {
                x: hole_right,
                w: right - hole_right,
                y: hole.y,
                h: hole.h,
            },
        ]
    }

    /// Intersection of two physical rectangles (empty when disjoint).
    pub fn intersect(self, other: Rect) -> Rect {
        let x0 = self.x.max(other.x);
        let y0 = self.y.max(other.y);
        let x1 = (self.x + self.w).min(other.x + other.w);
        let y1 = (self.y + self.h).min(other.y + other.h);
        if x1 <= x0 || y1 <= y0 {
            return Rect::default();
        }
        Rect {
            x: x0,
            y: y0,
            w: x1 - x0,
            h: y1 - y0,
        }
    }
}

/// Physical rectangle that may begin left of or above the target and reach
/// past it. It places an image or a gradient; a [`Rect`] beside it names the
/// pixels to draw.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Frame {
    pub x: i32,
    pub y: i32,
    pub w: u32,
    pub h: u32,
}

impl From<Rect> for Frame {
    fn from(rect: Rect) -> Self {
        Self {
            x: rect.x as i32,
            y: rect.y as i32,
            w: rect.w,
            h: rect.h,
        }
    }
}

/// One physical target coordinate used by texture transforms. Signed so a
/// quad may extend beyond the target before clipping.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Point {
    pub x: i32,
    pub y: i32,
}

/// Four destination points ordered TL, BL, BR, TR. They map to the four
/// edges of a source rectangle, so mirroring is expressed by point order.
pub type Quad = [Point; 4];

/// Physical rectangle covering `clip` at `scale`.
#[inline]
pub fn physical_rect(clip: Clip, scale: u32) -> Rect {
    if clip.is_empty() {
        return Rect::default();
    }
    Rect {
        x: clip.x0 as u32 * scale,
        y: clip.y0 as u32 * scale,
        w: (clip.x1 - clip.x0) as u32 * scale,
        h: (clip.y1 - clip.y0) as u32 * scale,
    }
}

/// Smallest logical rectangle whose physical pixels at `scale` cover the
/// physical rectangle `rect`.
pub fn covering_clip(rect: Rect, scale: u32) -> Clip {
    if rect.is_empty() {
        return Clip::empty();
    }
    Clip::new(
        (rect.x / scale) as i32,
        (rect.y / scale) as i32,
        (rect.x + rect.w).div_ceil(scale) as i32,
        (rect.y + rect.h).div_ceil(scale) as i32,
    )
}

/// Bounding box of four logical points.
pub fn point_bounds(points: [Point; 4]) -> Clip {
    let mut x0 = points[0].x;
    let mut y0 = points[0].y;
    let mut x1 = points[0].x;
    let mut y1 = points[0].y;
    for point in &points[1..] {
        x0 = x0.min(point.x);
        y0 = y0.min(point.y);
        x1 = x1.max(point.x);
        y1 = y1.max(point.y);
    }
    Clip { x0, y0, x1, y1 }
}

/// Pack logical coordinates into an XY word.
#[inline]
pub fn pack_xy(x: i32, y: i32) -> u32 {
    x as i16 as u16 as u32 | ((y as i16 as u16 as u32) << 16)
}

/// Pack a logical size into a WH word.
#[inline]
pub fn pack_wh(w: i32, h: i32) -> u32 {
    w as u16 as u32 | ((h as u16 as u32) << 16)
}

/// Split a packed ABGR color into `(r, g, b, a)` channels.
#[inline]
pub fn channels(color: u32) -> (u32, u32, u32, u32) {
    (
        color & 0xff,
        (color >> 8) & 0xff,
        (color >> 16) & 0xff,
        color >> 24,
    )
}
