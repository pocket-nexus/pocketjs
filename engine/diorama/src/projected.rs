//! Projected layers: actors, sprites and particles whose positions are
//! world points seen through a baked camera (contracts/spec/diorama.ts
//! `camera` and the keys after it).
//!
//! A projected actor's point is its body's (x, y) — or its own (x, y) when
//! it follows no body — at the body's height (a ballistic body) plus
//! `altitude`. Per tick the engine:
//!
//! - projects the point through the camera to screen px and the clip w
//!   (the camera depth);
//! - picks the SIZE LEVEL whose bake depth is nearest the point's depth in
//!   ratio (frames are grouped by level, every level a full set) and scales
//!   the node by depth(level) / w about the PIN, the canvas pixel that lands
//!   on the point, so the drawn scale stays within the spacing of the levels
//!   (√2 levels: within ±19 %) and a picture is never magnified far beyond
//!   its bake; a scale within 7 % of 1 is drawn at 1, which keeps an RGB565
//!   or T8 picture on the rasterizer's unscaled paths;
//! - places the shadow layer on the ground point (x, y, 0), scaled by its
//!   own depth and by 1 + shadowGrow · height, its opacity reduced by
//!   shadowFade · height;
//! - with `depthSort`, gives the layer and its shadow the draw order
//!   z − w of the ground point, so a layer sorts against other sorted layers
//!   by how far its ground point is: a ball beyond the net sorts under the
//!   net, which is a sorted sprite at (0, 0).

use alloc::vec::Vec;

use pocketjs_core::spec::diorama as ds;
use pocketjs_core::spec::physics as ps;

use crate::camera::{Camera, Projected};

/// A drawn scale within this share of 1 is drawn at 1: the rasterizer's
/// table path draws an unscaled RGB565 or T8 picture, a scaled one takes the
/// general path.
pub const SNAP: f32 = 0.07;

/// The projection keys of a layer.
#[derive(Clone, Debug, PartialEq)]
pub struct Projection {
    /// Client id of the camera.
    pub camera: u32,
    pub altitude: f32,
    pub pin: (Option<f32>, Option<f32>),
    pub depths: Vec<f32>,
    pub depth_sort: bool,
    pub shadow_grow: f32,
    pub shadow_fade: f32,
    pub shadow_depth: Option<f32>,
}

impl Projection {
    /// The projection of a creation that names a camera, or None.
    pub fn parse(pairs: impl Iterator<Item = (u32, f64)>) -> Option<Projection> {
        let mut p = Projection { camera: 0, altitude: 0.0, pin: (None, None), depths: Vec::new(), depth_sort: false, shadow_grow: 0.0, shadow_fade: 0.0, shadow_depth: None };
        for (k, v) in pairs {
            let x = v as f32;
            match k {
                ds::KEY_CAMERA => p.camera = if (1.0..=ds::MAX_ID as f64).contains(&v) { v as u32 } else { 0 },
                ps::KEY_ALTITUDE => p.altitude = x,
                ds::KEY_PIN_X => p.pin.0 = Some(x),
                ds::KEY_PIN_Y => p.pin.1 = Some(x),
                ds::KEY_DEPTH if x > 0.0 => p.depths.push(x),
                ds::KEY_DEPTH_SORT => p.depth_sort = v != 0.0,
                ds::KEY_SHADOW_GROW => p.shadow_grow = x,
                ds::KEY_SHADOW_FADE => p.shadow_fade = x,
                ds::KEY_SHADOW_DEPTH if x > 0.0 => p.shadow_depth = Some(x),
                _ => {}
            }
        }
        (p.camera != 0).then_some(p)
    }

    /// Number of size levels (at least one).
    pub fn levels(&self) -> usize {
        self.depths.len().max(1)
    }

    /// The pin on a `w` × `h` canvas.
    pub fn pin_on(&self, w: f32, h: f32) -> (f32, f32) {
        (self.pin.0.unwrap_or(w * 0.5), self.pin.1.unwrap_or(h * 0.5))
    }

    /// The size level for a point at depth `w` and the node scale that
    /// draws it there.
    pub fn level(&self, w: f32) -> (usize, f32) {
        if self.depths.is_empty() || !(w > 0.0) {
            return (0, 1.0);
        }
        let mut best = (0usize, f32::INFINITY);
        for (i, &d) in self.depths.iter().enumerate() {
            // Distance in ratio: max(d / w, w / d).
            let ratio = if d > w { d / w } else { w / d };
            if ratio < best.1 {
                best = (i, ratio);
            }
        }
        let scale = self.depths[best.0] / w;
        (best.0, if (scale - 1.0).abs() < SNAP { 1.0 } else { scale })
    }

    /// Scale of the shadow image at ground depth `w` under a point `height`
    /// above the ground, and its opacity factor.
    pub fn shadow(&self, w: f32, height: f32) -> (f32, f32) {
        let reference = self.shadow_depth.or(self.depths.first().copied()).unwrap_or(w);
        let scale = if w > 0.0 { reference / w } else { 1.0 } * (1.0 + self.shadow_grow * height.max(0.0));
        let fade = (1.0 - self.shadow_fade * height.max(0.0)).clamp(0.0, 1.0);
        (scale, fade)
    }
}

/// Node props that draw a `w` × `h` canvas with its pin on `point`, scaled
/// by `scale` about the pin: (translateX, translateY, originX, originY).
/// Translation is rounded to whole pixels, so a 1:1 picture samples its
/// texels without a phase.
pub fn place(point: Projected, pin: (f32, f32), w: f32, h: f32) -> (f32, f32, f32, f32) {
    let origin_x = if w > 0.0 { pin.0 / w - 0.5 } else { 0.0 };
    let origin_y = if h > 0.0 { pin.1 / h - 0.5 } else { 0.0 };
    (round(point.x - pin.0), round(point.y - pin.1), origin_x, origin_y)
}

fn round(x: f32) -> f32 {
    if x >= 0.0 {
        (x + 0.5) as i32 as f32
    } else {
        -((-x + 0.5) as i32 as f32)
    }
}

/// Pixels of a parked picture kept inside the viewport: a clipped image
/// narrower than half a pixel draws nothing and leaves the draw list too.
pub const ON_SCREEN: f32 = 2.0;

/// `point` moved so that a `w` × `h` canvas pinned on it and scaled by
/// `scale` keeps ON_SCREEN pixels inside a `vw` × `vh` viewport. A fully
/// clipped picture leaves the draw list, and a presenter that diffs draw
/// lists repaints the whole screen when their length changes; parked at the
/// edge, the picture shows two pixels of its canvas border, which a cropped
/// sprite keeps transparent.
pub fn keep_on_screen(point: Projected, pin: (f32, f32), w: f32, h: f32, scale: f32, vw: f32, vh: f32) -> Projected {
    let mut p = point;
    let (left, right) = (p.x - pin.0 * scale, p.x + (w - pin.0) * scale);
    if right < ON_SCREEN {
        p.x += ON_SCREEN - right;
    } else if left > vw - ON_SCREEN {
        p.x -= left - (vw - ON_SCREEN);
    }
    let (top, bottom) = (p.y - pin.1 * scale, p.y + (h - pin.1) * scale);
    if bottom < ON_SCREEN {
        p.y += ON_SCREEN - bottom;
    } else if top > vh - ON_SCREEN {
        p.y -= top - (vh - ON_SCREEN);
    }
    p
}

/// The camera depth of the ground point under (x, y), or None behind the
/// camera.
pub fn ground_depth(camera: &Camera, x: f32, y: f32) -> Option<f32> {
    camera.project(x, y, 0.0).map(|p| p.w)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn projection(keys: &[(u32, f64)]) -> Projection {
        Projection::parse(keys.iter().copied()).expect("a camera")
    }

    #[test]
    fn the_nearest_level_in_ratio_is_drawn_at_its_depth_over_the_point_depth() {
        let p = projection(&[(ds::KEY_CAMERA, 3.0), (ds::KEY_DEPTH, 10.0), (ds::KEY_DEPTH, 14.0), (ds::KEY_DEPTH, 19.5)]);
        assert_eq!(p.level(9.0), (0, 10.0 / 9.0));
        assert_eq!(p.level(10.6), (0, 1.0), "within 7 % of the bake: drawn 1:1");
        assert_eq!(p.level(11.8).0, 0, "11.8 is 1.18 from 10 and 1.186 from 14");
        assert_eq!(p.level(12.0).0, 1);
        let (level, scale) = p.level(40.0);
        assert_eq!(level, 2);
        assert!((scale - 19.5 / 40.0).abs() < 1.0e-6);
        assert!(Projection::parse([(ds::KEY_DEPTH, 3.0)].into_iter()).is_none(), "no camera, no projection");
    }

    #[test]
    fn a_shadow_grows_and_fades_with_height() {
        let p = projection(&[(ds::KEY_CAMERA, 1.0), (ds::KEY_SHADOW_DEPTH, 20.0), (ds::KEY_SHADOW_GROW, 0.5), (ds::KEY_SHADOW_FADE, 0.25)]);
        assert_eq!(p.shadow(20.0, 0.0), (1.0, 1.0));
        assert_eq!(p.shadow(10.0, 2.0), (4.0, 0.5));
        assert_eq!(p.shadow(20.0, 8.0).1, 0.0);
    }

    #[test]
    fn a_picture_off_the_screen_parks_one_pixel_inside_it() {
        let below = Projected { x: 100.0, y: 600.0, w: 9.0 };
        let p = keep_on_screen(below, (16.0, 16.0), 32.0, 32.0, 1.0, 466.0, 466.0);
        assert_eq!((p.x, p.y), (100.0, 480.0), "top edge at 464");
        let left = Projected { x: -50.0, y: 100.0, w: 9.0 };
        assert_eq!(keep_on_screen(left, (16.0, 16.0), 32.0, 32.0, 0.5, 466.0, 466.0).x, -6.0, "right edge at 2");
        let inside = Projected { x: 200.0, y: 200.0, w: 9.0 };
        assert_eq!(keep_on_screen(inside, (16.0, 16.0), 32.0, 32.0, 1.0, 466.0, 466.0), inside);
    }

    #[test]
    fn placement_puts_the_pin_on_the_point_and_scales_about_it() {
        let point = Projected { x: 100.4, y: 50.6, w: 12.0 };
        let (tx, ty, ox, oy) = place(point, (16.0, 24.0), 32.0, 32.0);
        assert_eq!((tx, ty), (84.0, 27.0));
        assert_eq!((ox, oy), (0.0, 0.25));
    }
}
