//! Sphere impostors: a ball drawn per pixel from baked lookup images and an
//! orientation that rolls with the body.
//!
//! The baked images share one square canvas with the sphere centred on it:
//! the NORMAL image (rgb = n · 0.5 + 0.5 in view axes x right, y down, z
//! toward the viewer; alpha = coverage), the DIFFUSE image (rgb = diffuse
//! light for a white surface, linear, halved so 255 is 2.0) and the SPECULAR
//! image (rgb added in display space). The ALBEDO image is the surface
//! pattern as a cube map in the ball's own frame (contracts/spec/diorama.ts
//! `DIORAMA_CUBE_FACE`).
//!
//! Each tick the orientation quaternion integrates the angular velocity of
//! rolling without slipping on the floor, ω = (vy / r, −vx / r, spin) in the
//! right-handed frame x right, y down, z into the screen, so the pattern
//! turns under fixed lighting. Shading a pixel rotates its normal into the
//! ball frame, reads the pattern there, multiplies it by the diffuse light
//! and adds the specular light. No triangles are drawn: the work is one lookup chain per
//! covered pixel, about 530 pixels for a 13 px radius. At the baked size
//! without a clip only the covered texels (a list the lookup keeps) are
//! visited; the diorama shades again only when the orientation has turned
//! the surface by a quarter pixel or the other parameters changed
//! (`needs_shade`).

use alloc::vec::Vec;

use pocketjs_core::fmath::{absf, sqrtf};

use crate::compose::Rgba;

/// A unit quaternion (w, x, y, z): ball frame to view frame.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Quat {
    pub w: f32,
    pub x: f32,
    pub y: f32,
    pub z: f32,
}

impl Quat {
    pub const IDENTITY: Quat = Quat { w: 1.0, x: 0.0, y: 0.0, z: 0.0 };

    fn mul(self, o: Quat) -> Quat {
        Quat {
            w: self.w * o.w - self.x * o.x - self.y * o.y - self.z * o.z,
            x: self.w * o.x + self.x * o.w + self.y * o.z - self.z * o.y,
            y: self.w * o.y - self.x * o.z + self.y * o.w + self.z * o.x,
            z: self.w * o.z + self.x * o.y - self.y * o.x + self.z * o.w,
        }
    }

    fn normalized(self) -> Quat {
        let n = sqrtf(self.w * self.w + self.x * self.x + self.y * self.y + self.z * self.z);
        if !(n > 1.0e-9) {
            return Quat::IDENTITY;
        }
        Quat { w: self.w / n, x: self.x / n, y: self.y / n, z: self.z / n }
    }

    /// Advance by the world-frame angular velocity `omega` (rad/s) for `dt`
    /// seconds: q ← normalize(q + dt/2 · ω ⊗ q).
    pub fn integrate(self, omega: [f32; 3], dt: f32) -> Quat {
        let o = Quat { w: 0.0, x: omega[0], y: omega[1], z: omega[2] };
        let d = o.mul(self);
        let h = dt * 0.5;
        Quat { w: self.w + d.w * h, x: self.x + d.x * h, y: self.y + d.y * h, z: self.z + d.z * h }.normalized()
    }

    /// The rotation matrix, row-major.
    /// The angle (rad) between two orientations, for small angles: twice the
    /// sine of half the angle.
    pub fn turn(self, o: Quat) -> f32 {
        let d = absf(self.w * o.w + self.x * o.x + self.y * o.y + self.z * o.z).min(1.0);
        2.0 * sqrtf(1.0 - d * d)
    }

    pub fn matrix(self) -> [[f32; 3]; 3] {
        let Quat { w, x, y, z } = self;
        [
            [1.0 - 2.0 * (y * y + z * z), 2.0 * (x * y - w * z), 2.0 * (x * z + w * y)],
            [2.0 * (x * y + w * z), 1.0 - 2.0 * (x * x + z * z), 2.0 * (y * z - w * x)],
            [2.0 * (x * z - w * y), 2.0 * (y * z + w * x), 1.0 - 2.0 * (x * x + y * y)],
        ]
    }
}

/// Angular velocity of a ball of `radius` px rolling without slipping at
/// (vx, vy) px/s on a floor behind it, with `spin` rad/s about the view axis.
pub fn rolling_omega(vx: f32, vy: f32, spin: f32, radius: f32) -> [f32; 3] {
    if !(radius > 0.0) {
        return [0.0, 0.0, spin];
    }
    [vy / radius, -vx / radius, spin]
}

/// A cube map of the surface pattern: six `side × side` faces.
#[derive(Clone, Debug)]
pub struct Cube {
    side: u32,
    faces: Vec<[u8; 3]>,
}

impl Cube {
    /// Read the faces from an image laid out as a 4 × 2 grid of faces.
    pub fn from_grid(image: &Rgba) -> Option<Cube> {
        let side = image.w / 4;
        if side == 0 || image.h < side * 2 {
            return None;
        }
        let mut faces = Vec::with_capacity((side * side * 6) as usize);
        for face in 0..6u32 {
            let (fx, fy) = ((face % 4) * side, (face / 4) * side);
            for y in 0..side {
                for x in 0..side {
                    let c = image.at(fx + x, fy + y);
                    faces.push([c[0], c[1], c[2]]);
                }
            }
        }
        Some(Cube { side, faces })
    }

    /// The texel the direction `d` (ball frame, view axes) points at.
    pub fn sample(&self, d: [f32; 3]) -> [u8; 3] {
        let (ax, ay, az) = (absf(d[0]), absf(d[1]), absf(d[2]));
        let (face, u, v, m) = if ax >= ay && ax >= az {
            if d[0] >= 0.0 { (0, -d[2], d[1], ax) } else { (1, d[2], d[1], ax) }
        } else if ay >= az {
            if d[1] >= 0.0 { (2, d[0], -d[2], ay) } else { (3, d[0], d[2], ay) }
        } else if d[2] >= 0.0 {
            (4, d[0], d[1], az)
        } else {
            (5, -d[0], d[1], az)
        };
        if !(m > 0.0) {
            return self.faces[0];
        }
        // One division: (u / m + 1) · s/2 = u · (s/2 / m) + s/2.
        let half = self.side as f32 * 0.5;
        let k = half / m;
        let tx = ((u * k + half) as i32).clamp(0, self.side as i32 - 1) as u32;
        let ty = ((v * k + half) as i32).clamp(0, self.side as i32 - 1) as u32;
        self.faces[((face * self.side + ty) * self.side + tx) as usize]
    }
}

/// The baked lookups of one sphere, decoded for shading.
#[derive(Clone, Debug)]
pub struct SphereLut {
    pub side: u32,
    /// Per texel: normal in the right-handed frame (x right, y down, z into
    /// the screen) and coverage 0..1.
    normal: Vec<[f32; 4]>,
    /// Light multiplier per channel (the baked value, 0..2).
    light: Vec<[f32; 3]>,
    /// Display-space additive highlight, 0..255.
    spec: Vec<[f32; 3]>,
    /// Texels with coverage above zero, in order.
    covered: Vec<u16>,
}

impl SphereLut {
    /// From the three baked images, which must be the same square size.
    pub fn new(normal: &Rgba, diffuse: &Rgba, spec: &Rgba) -> Option<SphereLut> {
        let side = normal.w;
        if side == 0 || normal.h != side || diffuse.w != side || diffuse.h != side || spec.w != side || spec.h != side {
            return None;
        }
        let n = (side * side) as usize;
        let mut lut = SphereLut { side, normal: Vec::with_capacity(n), light: Vec::with_capacity(n), spec: Vec::with_capacity(n), covered: Vec::new() };
        for i in 0..n {
            let c = normal.px[i];
            let unit = |v: u8| v as f32 / 127.5 - 1.0;
            let (x, y, z) = (unit(c[0]), unit(c[1]), unit(c[2]));
            let len = sqrtf(x * x + y * y + z * z).max(1.0e-6);
            lut.normal.push([x / len, y / len, -z / len, c[3] as f32 / 255.0]);
            let d = diffuse.px[i];
            let light = |v: u8| v as f32 * (2.0 / 255.0);
            lut.light.push([light(d[0]), light(d[1]), light(d[2])]);
            let s = spec.px[i];
            lut.spec.push([s[0] as f32, s[1] as f32, s[2] as f32]);
        }
        lut.index_coverage();
        Some(lut)
    }

    /// A procedural lookup of a sphere of `radius` px on a `side` canvas, lit
    /// from `light` (unit, view axes), for tests and for kits without baked
    /// lookups.
    pub fn analytic(side: u32, radius: f32, light: [f32; 3]) -> SphereLut {
        let n = (side * side) as usize;
        let mut lut = SphereLut { side, normal: Vec::with_capacity(n), light: Vec::with_capacity(n), spec: Vec::with_capacity(n), covered: Vec::new() };
        let c = side as f32 * 0.5;
        for y in 0..side {
            for x in 0..side {
                let (dx, dy) = ((x as f32 + 0.5 - c) / radius, (y as f32 + 0.5 - c) / radius);
                let r2 = dx * dx + dy * dy;
                let coverage = (1.0 - (sqrtf(r2) - 1.0) * radius).clamp(0.0, 1.0);
                let z = sqrtf((1.0 - r2).max(0.0));
                let lambert = (dx * light[0] + dy * light[1] + z * light[2]).max(0.0);
                lut.normal.push([dx, dy, -z, coverage]);
                let l = sqrtf(0.25 + 0.9 * lambert);
                lut.light.push([l, l, l]);
                let h = lambert * lambert;
                let s = h * h * h * h * 180.0;
                lut.spec.push([s, s, s]);
            }
        }
        lut.index_coverage();
        lut
    }

    fn index_coverage(&mut self) {
        // A canvas larger than 256 × 256 keeps no list (shading visits
        // every texel).
        if self.normal.len() <= 1 << 16 {
            self.covered = (0..self.normal.len()).filter(|&i| self.normal[i][3] > 0.0).map(|i| i as u16).collect();
        }
    }
}

/// Per-frame shading parameters.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Shade {
    /// Size of the sphere relative to its baked size (a fall shrinks it).
    pub scale: f32,
    /// Brightness multiplier.
    pub brightness: f32,
    /// A circle (x, y, r) in canvas pixels outside which coverage is
    /// multiplied by `clip_keep` (the floor around a hole the ball sinks in).
    pub clip: Option<(f32, f32, f32)>,
    pub clip_keep: f32,
}

impl Default for Shade {
    fn default() -> Self {
        Shade { scale: 1.0, brightness: 1.0, clip: None, clip_keep: 1.0 }
    }
}

/// True when the sphere last shaded at `last` (orientation, parameters)
/// would look different at `q` with `shade`: other parameters, or a turn
/// that moves the surface of a sphere of `radius` px by a quarter pixel.
pub fn needs_shade(last: Option<(Quat, Shade)>, q: Quat, shade: Shade, radius: f32) -> bool {
    match last {
        None => true,
        Some((before, previous)) => previous != shade || before.turn(q) * radius.max(1.0) > 0.25,
    }
}

/// Shade the sphere at `orientation` into `out`, `side × side` RGBA8888
/// texels (straight alpha). Every texel is written.
pub fn shade(lut: &SphereLut, cube: &Cube, orientation: Quat, shade: Shade, out: &mut [u8]) {
    let side = lut.side;
    let m = orientation.matrix();
    if shade.scale == 1.0 && shade.clip.is_none() && !lut.covered.is_empty() {
        // At the baked size each pixel shows its own texel: visit the
        // covered ones.
        out[..(side * side * 4) as usize].fill(0);
        for &i in &lut.covered {
            let i = i as usize;
            texel(lut, cube, &m, i, lut.normal[i][3], shade.brightness, &mut out[i * 4..i * 4 + 4]);
        }
        return;
    }
    let c = side as f32 * 0.5;
    let inverse = if shade.scale > 0.01 { 1.0 / shade.scale } else { 100.0 };
    for y in 0..side {
        for x in 0..side {
            let o = ((y * side + x) * 4) as usize;
            // The baked texel this pixel shows at the current scale.
            let sx = c + (x as f32 + 0.5 - c) * inverse;
            let sy = c + (y as f32 + 0.5 - c) * inverse;
            if !(sx >= 0.0 && sy >= 0.0 && sx < side as f32 && sy < side as f32) {
                out[o..o + 4].copy_from_slice(&[0, 0, 0, 0]);
                continue;
            }
            let i = (sy as u32 * side + sx as u32) as usize;
            let mut alpha = lut.normal[i][3];
            if let Some((cx, cy, r)) = shade.clip {
                let (dx, dy) = (x as f32 + 0.5 - cx, y as f32 + 0.5 - cy);
                let edge = (r - sqrtf(dx * dx + dy * dy)).clamp(0.0, 1.0);
                alpha *= edge + (1.0 - edge) * shade.clip_keep;
            }
            if alpha <= 0.0 {
                out[o..o + 4].copy_from_slice(&[0, 0, 0, 0]);
                continue;
            }
            texel(lut, cube, &m, i, alpha, shade.brightness, &mut out[o..o + 4]);
        }
    }
}

/// The floor a mirror ball reflects: a PSM_5650 image (a plate: little-endian
/// `b << 11 | g << 5 | r`) and where the impostor canvas sits on it.
#[derive(Clone, Copy, Debug)]
pub struct Floor<'a> {
    pub pixels: &'a [u8],
    pub w: u32,
    pub h: u32,
    /// Floor pixel under the canvas's top-left corner.
    pub x: f32,
    pub y: f32,
    /// Sphere radius in canvas pixels (its centre is the canvas centre).
    pub radius: f32,
    /// Share of the reflection where the surface faces the viewer, and at
    /// the rim.
    pub reflectivity: f32,
    pub edge: f32,
}

impl Floor<'_> {
    fn at(&self, x: f32, y: f32) -> [f32; 3] {
        let xi = (x as i32).clamp(0, self.w as i32 - 1) as usize;
        let yi = (y as i32).clamp(0, self.h as i32 - 1) as usize;
        let o = (yi * self.w as usize + xi) * 2;
        if o + 1 >= self.pixels.len() {
            return [0.0; 3];
        }
        let v = u16::from_le_bytes([self.pixels[o], self.pixels[o + 1]]);
        let b = ((v >> 11) & 31) as f32 * (255.0 / 31.0);
        let g = ((v >> 5) & 63) as f32 * (255.0 / 63.0);
        let r = (v & 31) as f32 * (255.0 / 31.0);
        [r, g, b]
    }
}

/// Shade a mirror ball (steel): the surface pattern rolls with `orientation`
/// as in [`shade`] and is lit by the diffuse lookup, and over it each pixel
/// mirrors the floor where its reflected view ray lands. The view looks
/// straight down, so the ray of a normal n (z toward the viewer) is
/// r = (2·nz·nx, 2·nz·ny, 2·nz² − 1): where r points down it leaves the
/// surface point at height radius·(1 + nz) and meets the floor at
/// radius·(nx, ny) + t·(rx, ry) from the centre, t = height / −rz (at most
/// eight radii), and the floor's colour mixes in at reflectivity + (edge −
/// reflectivity)·(1 − nz)³. Where r points up the surface keeps its own
/// shading. The reflection follows the normal, not the ball's turn; the
/// specular lookup adds the highlights of the lights last.
pub fn shade_mirror(lut: &SphereLut, cube: &Cube, orientation: Quat, shade: Shade, floor: &Floor<'_>, out: &mut [u8]) {
    let side = lut.side;
    let m = orientation.matrix();
    let c = side as f32 * 0.5;
    let inverse = if shade.scale > 0.01 { 1.0 / shade.scale } else { 100.0 };
    let radius = floor.radius * shade.scale;
    for y in 0..side {
        for x in 0..side {
            let o = ((y * side + x) * 4) as usize;
            let sx = c + (x as f32 + 0.5 - c) * inverse;
            let sy = c + (y as f32 + 0.5 - c) * inverse;
            if !(sx >= 0.0 && sy >= 0.0 && sx < side as f32 && sy < side as f32) {
                out[o..o + 4].copy_from_slice(&[0, 0, 0, 0]);
                continue;
            }
            let i = (sy as u32 * side + sx as u32) as usize;
            let [nx, ny, nz, coverage] = lut.normal[i];
            let mut alpha = coverage;
            if let Some((cx, cy, r)) = shade.clip {
                let (dx, dy) = (x as f32 + 0.5 - cx, y as f32 + 0.5 - cy);
                let edge = (r - sqrtf(dx * dx + dy * dy)).clamp(0.0, 1.0);
                alpha *= edge + (1.0 - edge) * shade.clip_keep;
            }
            if alpha <= 0.0 {
                out[o..o + 4].copy_from_slice(&[0, 0, 0, 0]);
                continue;
            }
            let bx = m[0][0] * nx + m[1][0] * ny + m[2][0] * nz;
            let by = m[0][1] * nx + m[1][1] * ny + m[2][1] * nz;
            let bz = m[0][2] * nx + m[1][2] * ny + m[2][2] * nz;
            let albedo = cube.sample([bx, by, -bz]);
            let light = lut.light[i];
            let spec = lut.spec[i];
            let mut colour = [albedo[0] as f32 * light[0], albedo[1] as f32 * light[1], albedo[2] as f32 * light[2]];
            // nz toward the viewer.
            let up = (-nz).max(0.0);
            let rz = 2.0 * up * up - 1.0;
            if rz < -0.02 {
                let (rx, ry) = (2.0 * up * nx, 2.0 * up * ny);
                let height = radius * (1.0 + up);
                let t = (height / -rz).min(radius * 8.0);
                let fx = floor.x + c + nx * radius + t * rx;
                let fy = floor.y + c + ny * radius + t * ry;
                let seen = floor.at(fx, fy);
                let grazing = 1.0 - up;
                let k = (floor.reflectivity + (floor.edge - floor.reflectivity) * grazing * grazing * grazing).clamp(0.0, 1.0);
                for ch in 0..3 {
                    colour[ch] = colour[ch] * (1.0 - k) + seen[ch] * k;
                }
            }
            let channel = |k: usize| ((colour[k] + spec[k]) * shade.brightness).clamp(0.0, 255.0) as u8;
            out[o] = channel(0);
            out[o + 1] = channel(1);
            out[o + 2] = channel(2);
            out[o + 3] = (alpha * 255.0 + 0.5) as u8;
        }
    }
}

/// One shaded texel from lookup texel `i`.
#[inline(always)]
fn texel(lut: &SphereLut, cube: &Cube, m: &[[f32; 3]; 3], i: usize, alpha: f32, brightness: f32, out: &mut [u8]) {
    let [nx, ny, nz, _] = lut.normal[i];
    // Into the ball frame (the transpose of ball → view), then back to view
    // axes (z toward the viewer) for the cube.
    let bx = m[0][0] * nx + m[1][0] * ny + m[2][0] * nz;
    let by = m[0][1] * nx + m[1][1] * ny + m[2][1] * nz;
    let bz = m[0][2] * nx + m[1][2] * ny + m[2][2] * nz;
    let albedo = cube.sample([bx, by, -bz]);
    let light = lut.light[i];
    let spec = lut.spec[i];
    let channel = |k: usize| ((albedo[k] as f32 * light[k] + spec[k]) * brightness).clamp(0.0, 255.0) as u8;
    out[0] = channel(0);
    out[1] = channel(1);
    out[2] = channel(2);
    out[3] = (alpha * 255.0 + 0.5) as u8;
}

#[cfg(test)]
mod tests {
    use super::*;
    use alloc::vec;

    /// A cube whose faces are solid colours, so a sample names its face.
    fn face_cube() -> Cube {
        let colours = [[255, 0, 0], [0, 255, 0], [0, 0, 255], [255, 255, 0], [255, 0, 255], [0, 255, 255]];
        let side = 4u32;
        let mut px = vec![[0u8; 4]; (side * 4 * side * 2) as usize];
        for (face, c) in colours.iter().enumerate() {
            let (fx, fy) = ((face as u32 % 4) * side, (face as u32 / 4) * side);
            for y in 0..side {
                for x in 0..side {
                    px[((fy + y) * side * 4 + fx + x) as usize] = [c[0], c[1], c[2], 255];
                }
            }
        }
        Cube::from_grid(&Rgba { w: side * 4, h: side * 2, px }).unwrap()
    }

    #[test]
    fn cube_faces_follow_the_major_axis() {
        let cube = face_cube();
        assert_eq!(cube.sample([1.0, 0.1, 0.2]), [255, 0, 0]);
        assert_eq!(cube.sample([-1.0, 0.1, 0.2]), [0, 255, 0]);
        assert_eq!(cube.sample([0.0, 1.0, 0.2]), [0, 0, 255]);
        assert_eq!(cube.sample([0.0, -1.0, 0.2]), [255, 255, 0]);
        assert_eq!(cube.sample([0.1, 0.2, 1.0]), [255, 0, 255]);
        assert_eq!(cube.sample([0.1, 0.2, -1.0]), [0, 255, 255]);
    }

    #[test]
    fn rolling_right_turns_the_top_of_the_ball_to_the_right() {
        // A ball rolling right at v = r · π/2 per second turns 90° in one
        // second: the point facing the viewer ends up facing right.
        let r = 10.0;
        let omega = rolling_omega(r * core::f32::consts::FRAC_PI_2, 0.0, 0.0, r);
        let mut q = Quat::IDENTITY;
        for _ in 0..240 {
            q = q.integrate(omega, 1.0 / 240.0);
        }
        let m = q.matrix();
        // The ball's own -z (toward the viewer in the right-handed frame).
        let front = [-m[0][2], -m[1][2], -m[2][2]];
        assert!(front[0] > 0.99, "{front:?}");
    }

    #[test]
    fn integration_keeps_the_quaternion_unit() {
        let mut q = Quat::IDENTITY;
        for i in 0..1000 {
            q = q.integrate([3.0, -2.0, (i % 7) as f32], 1.0 / 60.0);
        }
        let n = q.w * q.w + q.x * q.x + q.y * q.y + q.z * q.z;
        assert!((n - 1.0).abs() < 1.0e-4);
    }

    #[test]
    fn shading_reads_the_face_toward_the_viewer_and_rolls_it_away() {
        let cube = face_cube();
        let lut = SphereLut::analytic(16, 7.0, [0.0, 0.0, 1.0]);
        let mut out = vec![0u8; 16 * 16 * 4];
        shade(&lut, &cube, Quat::IDENTITY, Shade::default(), &mut out);
        let centre = (8 * 16 + 8) * 4;
        // +Z of the cube (magenta) faces the viewer at rest.
        let magenta = |c: &[u8]| c[0] as i32 > c[1] as i32 + 50 && c[2] as i32 > c[1] as i32 + 50;
        let green = |c: &[u8]| c[1] as i32 > c[0] as i32 + 50 && c[1] as i32 > c[2] as i32 + 50;
        assert!(magenta(&out[centre..centre + 4]), "{:?}", &out[centre..centre + 4]);
        assert_eq!(out[3], 0, "the corner is outside the sphere");
        // After a quarter turn rolling right, the face that was on the left
        // (-X, green) faces the viewer.
        let mut q = Quat::IDENTITY;
        let omega = rolling_omega(7.0 * core::f32::consts::FRAC_PI_2, 0.0, 0.0, 7.0);
        for _ in 0..240 {
            q = q.integrate(omega, 1.0 / 240.0);
        }
        shade(&lut, &cube, q, Shade::default(), &mut out);
        assert!(green(&out[centre..centre + 4]), "{:?}", &out[centre..centre + 4]);
    }

    #[test]
    fn the_covered_list_shades_like_the_full_canvas() {
        let cube = face_cube();
        let lut = SphereLut::analytic(16, 7.0, [0.3, -0.4, 0.86]);
        let q = Quat::IDENTITY.integrate([1.3, -0.7, 0.4], 0.5);
        let mut fast = vec![7u8; 16 * 16 * 4];
        shade(&lut, &cube, q, Shade::default(), &mut fast);
        // A clip far outside the canvas changes nothing but takes the
        // per-pixel path.
        let mut full = vec![9u8; 16 * 16 * 4];
        shade(&lut, &cube, q, Shade { clip: Some((8.0, 8.0, 100.0)), ..Shade::default() }, &mut full);
        assert_eq!(fast, full);
    }

    #[test]
    fn shading_is_skipped_until_the_surface_moves_a_quarter_pixel() {
        let q = Quat::IDENTITY;
        let plain = Shade::default();
        assert!(needs_shade(None, q, plain, 13.0));
        assert!(!needs_shade(Some((q, plain)), q, plain, 13.0));
        // 0.01 rad on a 13 px ball moves its surface 0.13 px.
        let small = q.integrate([0.01, 0.0, 0.0], 1.0);
        assert!(!needs_shade(Some((q, plain)), small, plain, 13.0));
        let large = q.integrate([0.03, 0.0, 0.0], 1.0);
        assert!(needs_shade(Some((q, plain)), large, plain, 13.0));
        let darker = Shade { brightness: 0.9, ..plain };
        assert!(needs_shade(Some((q, plain)), q, darker, 13.0));
    }

    #[test]
    fn a_fall_shrinks_darkens_and_clips_the_sphere() {
        let cube = face_cube();
        let lut = SphereLut::analytic(16, 7.0, [0.0, 0.0, 1.0]);
        let mut full = vec![0u8; 16 * 16 * 4];
        shade(&lut, &cube, Quat::IDENTITY, Shade::default(), &mut full);
        let mut small = vec![0u8; 16 * 16 * 4];
        shade(&lut, &cube, Quat::IDENTITY, Shade { scale: 0.5, brightness: 0.5, clip: Some((4.0, 8.0, 3.0)), clip_keep: 0.0 }, &mut small);
        let covered = |px: &[u8]| px.chunks(4).filter(|c| c[3] > 0).count();
        assert!(covered(&small) * 3 < covered(&full));
        let centre = (8 * 16 + 8) * 4;
        assert_eq!(small[centre + 3], 0, "the centre is outside the clip circle");
        let inside = (8 * 16 + 5) * 4;
        assert!(small[inside + 3] > 0 && small[inside] < full[centre], "darker inside the clip");
    }

    /// A uniform floor image of one RGB565 colour.
    fn floor_image(w: u32, h: u32, colour: u16) -> Vec<u8> {
        let mut px = Vec::with_capacity((w * h * 2) as usize);
        for _ in 0..w * h {
            px.extend_from_slice(&colour.to_le_bytes());
        }
        px
    }

    #[test]
    fn a_mirror_ball_shows_the_floor_at_its_rim_and_not_at_its_centre() {
        let grey = Cube::from_grid(&Rgba { w: 16, h: 8, px: vec![[128, 128, 128, 255]; 128] }).unwrap();
        let lut = SphereLut::analytic(32, 12.0, [0.0, 0.0, 1.0]);
        // A pure red floor.
        let red = floor_image(64, 64, 0x001f);
        let floor = Floor { pixels: &red, w: 64, h: 64, x: 16.0, y: 16.0, radius: 12.0, reflectivity: 0.3, edge: 0.95 };
        let mut out = vec![0u8; 32 * 32 * 4];
        shade_mirror(&lut, &grey, Quat::IDENTITY, Shade::default(), &floor, &mut out);
        let px = |x: usize, y: usize| &out[(y * 32 + x) * 4..(y * 32 + x) * 4 + 4];
        let centre = px(16, 16);
        assert!((centre[0] as i32 - centre[1] as i32).abs() < 12, "the centre mirrors the room, not the floor: {centre:?}");
        let rim = px(16 + 10, 16);
        assert!(rim[0] as i32 > rim[1] as i32 + 80, "the rim mirrors the red floor: {rim:?}");
        // The reflection does not turn with the ball.
        let mut q = Quat::IDENTITY;
        for _ in 0..30 {
            q = q.integrate([4.0, -3.0, 1.0], 1.0 / 60.0);
        }
        let mut turned = vec![0u8; 32 * 32 * 4];
        shade_mirror(&lut, &grey, q, Shade::default(), &floor, &mut turned);
        assert_eq!(&turned[(16 * 32 + 26) * 4..(16 * 32 + 26) * 4 + 4], rim, "a uniform pattern: same pixels after a turn");
    }

    #[test]
    fn a_mirror_ball_mirrors_what_lies_beside_it() {
        // Blue floor on the left half, green on the right: the ball's left rim
        // shows blue and its right rim green.
        let mut img = Vec::new();
        for _y in 0..64u32 {
            for x in 0..64u32 {
                let colour: u16 = if x < 32 { 0xf800 } else { 0x07e0 };
                img.extend_from_slice(&colour.to_le_bytes());
            }
        }
        let grey = Cube::from_grid(&Rgba { w: 16, h: 8, px: vec![[60, 60, 60, 255]; 128] }).unwrap();
        let lut = SphereLut::analytic(32, 12.0, [0.0, 0.0, 1.0]);
        let floor = Floor { pixels: &img, w: 64, h: 64, x: 16.0, y: 16.0, radius: 12.0, reflectivity: 0.3, edge: 0.95 };
        let mut out = vec![0u8; 32 * 32 * 4];
        shade_mirror(&lut, &grey, Quat::IDENTITY, Shade::default(), &floor, &mut out);
        let left = &out[(16 * 32 + 6) * 4..(16 * 32 + 6) * 4 + 4];
        let right = &out[(16 * 32 + 26) * 4..(16 * 32 + 26) * 4 + 4];
        assert!(left[2] as i32 > left[1] as i32 + 60, "{left:?}");
        assert!(right[1] as i32 > right[2] as i32 + 60, "{right:?}");
    }
}
