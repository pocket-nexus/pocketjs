//! Original rigid meshes, in metres. The nose faces -Z, the ground is Y=0.
//! This is a host-side asset source. It has no dependency on a device or SDK.
use glam::{vec3, Mat4, Vec3};
use pocket3d_anim::{NodeTrs, Skeleton};
use pocket3d_mesh::{
    colored::{MeshAsset, Vertex},
    Skin,
};
use std::f32::consts::TAU;

#[derive(Default)]
struct Surface {
    points: Vec<Vertex>,
    triangles: Vec<u32>,
}

fn rgb(c: u32) -> Vec3 {
    vec3(
        ((c >> 16) & 255) as f32,
        ((c >> 8) & 255) as f32,
        (c & 255) as f32,
    ) / 255.
}

impl Surface {
    // Two rails in matching order. Adjacent facets share vertices. A new
    // rail pair starts a hard crease, such as a sill or a glass reveal.
    fn strip(&mut self, rows: impl IntoIterator<Item = (Vec3, Vec3, Vec3, Vec3)>) {
        let start = self.points.len();
        for (a, b, ca, cb) in rows {
            let i = self.points.len();
            for (position, c) in [(a, ca), (b, cb)] {
                self.points.push(Vertex {
                    position,
                    normal: Vec3::ZERO,
                    color: c * c,
                    joint: 0,
                });
            }
            if i > start {
                let j = i as u32;
                self.triangles.extend([j - 2, j - 1, j, j, j - 1, j + 1]);
                let n = (b - a)
                    .cross(a - self.points[i - 2].position)
                    .normalize_or_zero();
                for v in &mut self.points[i - 2..i + 2] {
                    v.normal += n;
                }
            }
        }
        for v in &mut self.points[start..] {
            v.normal = v.normal.normalize_or_zero();
        }
    }
    fn quad(&mut self, a: Vec3, b: Vec3, c: Vec3, d: Vec3, top: u32, bottom: u32) {
        self.strip([(a, d, rgb(top), rgb(bottom)), (b, c, rgb(top), rgb(bottom))]);
    }
    fn cuboid(&mut self, centre: Vec3, size: Vec3, c: u32) {
        let v = |x: f32, y: f32, z: f32| centre + size * vec3(x, y, z) * 0.5;
        let tint = rgb(c);
        self.strip(
            [(-1., -1.), (1., -1.), (1., 1.), (-1., 1.), (-1., -1.)]
                .map(|(x, z)| (v(x, 1., z), v(x, -1., z), tint, tint * 0.58)),
        );
        self.quad(
            v(-1., 1., -1.),
            v(1., 1., -1.),
            v(1., 1., 1.),
            v(-1., 1., 1.),
            c,
            c,
        );
    }
    fn finish(self, name: &str) -> MeshAsset {
        MeshAsset {
            skeleton: Skeleton {
                parents: vec![usize::MAX],
                rest: vec![NodeTrs::IDENTITY],
                order: vec![0],
            },
            names: vec![name.to_owned()],
            vertices: self.points,
            indices: self.triangles,
            clips: vec![],
            skin: Skin {
                joints: vec![0],
                inverse_bind: vec![Mat4::IDENTITY],
            },
        }
    }
}

/// The wide rear haunch and the taper of the daylight opening are two
/// separate curves. The roof is inset from the shoulder even at the B pillar.
pub fn fastback() -> MeshAsset {
    let mut m = Surface::default();
    // z, half beam, shoulder, crown, glazing half width
    let sections: [(f32, f32, f32, f32, f32); 19] = [
        (-2.35, 0.64, 0.57, 0.60, 0.53),
        (-2.27, 0.82, 0.66, 0.69, 0.68),
        (-2.03, 0.929, 0.757, 0.773, 0.78),
        (-1.715, 0.961, 0.815, 0.838, 0.82),
        (-1.46, 0.966, 0.855, 0.87, 0.84),
        (-1.19, 0.959, 0.882, 0.903, 0.837),
        (-0.98, 0.947, 0.9, 0.965, 0.815),
        (-0.61, 0.933, 0.92, 1.246, 0.752),
        (-0.30, 0.93, 0.93, 1.405, 0.716),
        (-0.12, 0.929, 0.934, 1.461, 0.707),
        (0.22, 0.931, 0.94, 1.486, 0.702),
        (0.54, 0.936, 0.946, 1.478, 0.705),
        (0.84, 0.956, 0.96, 1.43, 0.715),
        (1.08, 0.974, 0.975, 1.361, 0.72),
        (1.375, 0.983, 0.983, 1.241, 0.724),
        (1.69, 0.977, 0.988, 1.105, 0.72),
        (1.936, 0.948, 0.979, 1.021, 0.753),
        (2.181, 0.875, 0.949, 0.995, 0.76),
        (2.303, 0.754, 0.92, 0.966, 0.667),
    ];
    for side in [-1., 1.] {
        let shell = |&(z, w, h, roof, glass): &(f32, f32, f32, f32, f32)| {
            let arch = (0.155 - (z.abs() - 1.435).powi(2)).max(0.).sqrt();
            let bottom = if arch > 0. { 0.34 + arch } else { 0.165 };
            let floor = |y: f32| bottom.max(y);
            let px = |x, y| vec3(side * w * x, y, z);
            [
                px(0.925, bottom),
                px(0.985, floor(0.24)),
                px(0.987, floor(0.38)),
                px(1., floor(h - 0.17)),
                px(0.994, h - 0.07),
                px(0.97, h - 0.012),
                px(0.926, h + 0.01),
                px(0.903, h + 0.017),
                vec3(side * glass, roof - 0.024, z),
                vec3(side * glass * 0.916, roof - 0.012, z),
                vec3(side * glass * 0.52, roof + 0.014, z),
                vec3(0., roof + 0.021, z),
            ]
        };
        let colors = [
            0x192333, 0x4f6174, 0x8096aa, 0xccdae5, 0x99aabb, 0xf8fcff, 0xf3f7ff, 0xafc0cf,
            0xeff6ff, 0xe4ecf5, 0xf8fcff, 0xf2f7fc,
        ];
        for i in 0..11 {
            let body = |j: usize| {
                let v = shell(&sections[j]);
                let falloff = if side < 0. { 1. } else { 0.941 };
                (
                    v[i],
                    v[i + 1],
                    rgb(colors[i]) * falloff,
                    rgb(colors[i + 1]) * falloff,
                )
            };
            if i < 7 {
                m.strip((0..sections.len()).map(body));
                continue;
            }
            m.strip((0..=6).map(body));
            m.strip((16..sections.len()).map(body));
            if i == 8 {
                m.strip((6..=16).map(body));
            } else if i == 7 {
                // Black pillars, fine reveal and two panes of smoked glass.
                m.strip((6..=16).map(|j| {
                    let (a, b, _, _) = body(j);
                    (a, b, rgb(0x0b111a), rgb(0x192a3f))
                }));
                for (from, to) in [(6, 10), (10, 15)] {
                    m.strip((from..=to).map(|j| {
                        let (mut a, mut b, _, _) = body(j);
                        let shift = if j == from {
                            0.038
                        } else if j == to {
                            -0.038
                        } else {
                            0.
                        };
                        a.z += shift;
                        b.z += shift;
                        let d = vec3(0.014 * side, 0.008, 0.);
                        (
                            a.lerp(b, 0.08) + d,
                            a.lerp(b, 0.92) + d,
                            rgb(0x26374c),
                            rgb(0x556d83),
                        )
                    }));
                }
            } else {
                let glass = [
                    0x4e687e, 0x879db4, 0x506379, 0x1b2736, 0x1d2d40, 0x2d4259, 0x536c84, 0x354a60,
                    0x24364b, 0x131e30, 0x0f1929,
                ];
                m.strip((6..=16).map(|j| {
                    let (a, b, _, _) = body(j);
                    let c = rgb(glass[j - 6]);
                    (a, b, c * if i == 9 { 0.66 } else { 0.96 }, c)
                }));
            }
        }
        // Rocker, flush handles, front mirror arm and cap.
        m.cuboid(
            vec3(side * 0.916, 0.192, 0.),
            vec3(0.055, 0.075, 2.13),
            0x425161,
        );
        for z in [-0.04, 0.92] {
            m.cuboid(
                vec3(side * if z > 0. { 0.963 } else { 0.93 }, 0.831, z),
                vec3(0.012, 0.027, 0.172),
                0x667c91,
            );
        }
        m.cuboid(
            vec3(side * 0.947, 0.964, -0.81),
            vec3(0.188, 0.054, 0.087),
            0x111b27,
        );
        m.cuboid(
            vec3(side * 1.048, 1.007, -0.804),
            vec3(0.186, 0.094, 0.175),
            0xc2d3df,
        );
        m.cuboid(
            vec3(side * 1.051, 1.001, -0.709),
            vec3(0.16, 0.069, 0.012),
            0x405468,
        );
    }
    // The curved tail is built from stacked surfaces. Separate red lenses
    // let the renderer illuminate the brake strip without copying the body.
    let rear = |u: f32, y: f32, z: f32| {
        let bend = u.abs().powi(4);
        vec3(
            0.945 * u * (if y < 0.31 { 0.93 } else { 1. }),
            y - 0.023 * bend,
            z - 0.314 * bend,
        )
    };
    let layers = [
        (0.155, 2.164, 0x07111a),
        (0.242, 2.281, 0x1a2636),
        (0.306, 2.339, 0x394554),
        (0.34, 2.353, 0x698299),
        (0.496, 2.366, 0xb6c8da),
        (0.641, 2.353, 0xe4eef7),
        (0.742, 2.323, 0xf8fcff),
        (0.76, 2.333, 0x303743),
        (0.853, 2.334, 0x131d2b),
        (0.87, 2.335, 0xb5c3d3),
        (0.941, 2.32, 0xeaf0f9),
        (0.982, 2.299, 0xfaffff),
    ];
    for pair in layers.windows(2) {
        let [(y1, z1, a), (y2, z2, b)] = [pair[0], pair[1]];
        m.strip((-9..=9).map(|i| {
            let u = i as f32 / 9.;
            (rear(u, y1, z1), rear(u, y2, z2), rgb(a), rgb(b))
        }));
    }
    m.cuboid(vec3(0., 0.473, 2.368), vec3(0.524, 0.162, 0.029), 0x202c3d);
    m.cuboid(vec3(0., 0.473, 2.387), vec3(0.47, 0.118, 0.012), 0xc4d6df);
    for x in -3..=3 {
        m.cuboid(
            vec3(x as f32 * 0.052, 0.47, 2.398),
            vec3(0.03, 0.065, 0.008),
            0x2e4457,
        );
    }
    for x in [-0.63, -0.39, 0., 0.39, 0.63] {
        m.cuboid(
            vec3(x, 0.213, 2.273 - x.abs() * 0.047),
            vec3(0.036, 0.114, 0.113),
            0x101623,
        );
    }
    for side in [-1., 1.] {
        m.quad(
            vec3(side * 0.929, 0.86, 2.02),
            vec3(side * 0.809, 0.868, 2.21),
            vec3(side * 0.804, 0.548, 2.19),
            vec3(side * 0.941, 0.562, 2.01),
            0xb8ccde,
            0xa7bdcf,
        );
        m.cuboid(
            vec3(side * 0.71, 0.389, 2.267),
            vec3(0.18, 0.039, 0.042),
            0xcd2030,
        );
        let a = |x, y, z| vec3(side * x, y, z);
        // Front intake, lower splitter and swept running light.
        m.quad(
            a(0., 0.64, -2.362),
            a(0.88, 0.698, -2.216),
            a(0.86, 0.18, -2.18),
            a(0., 0.151, -2.316),
            0xe1ebf5,
            0x637487,
        );
        m.quad(
            a(0., 0.348, -2.365),
            a(0.69, 0.309, -2.254),
            a(0.75, 0.175, -2.23),
            a(0., 0.169, -2.343),
            0x0d1725,
            0x232e3b,
        );
        // A dark recess follows the leading edge of each fender. Its
        // lower lip and outer vent remain legible at the PSP's pixel size.
        m.strip(
            [
                (0.27, 0.602, -2.375, 0.064),
                (0.56, 0.633, -2.371, 0.116),
                (0.766, 0.689, -2.313, 0.123),
                (0.885, 0.719, -2.196, 0.051),
            ]
            .map(|(x, y, z, h)| {
                (
                    a(x, y, z),
                    a(x, y - h, z - 0.003),
                    rgb(0x0c1b2c),
                    rgb(0x425267),
                )
            }),
        );
        m.quad(
            a(0.76, 0.488, -2.305),
            a(0.862, 0.535, -2.225),
            a(0.843, 0.228, -2.201),
            a(0.789, 0.219, -2.274),
            0x26384c,
            0x121b26,
        );
        m.quad(
            a(0., 0.201, -2.364),
            a(0.76, 0.202, -2.311),
            a(0.821, 0.149, -2.264),
            a(0., 0.135, -2.348),
            0x4c6278,
            0x151f2d,
        );
        m.quad(
            a(0., 0.135, -2.15),
            a(0.82, 0.135, -2.12),
            a(0.82, 0.135, 2.07),
            a(0., 0.135, 2.17),
            0x152334,
            0x101924,
        );
        for u in [0.30, 0.40, 0.50] {
            m.cuboid(
                vec3(side * u, 0.858, 2.347 - 0.314 * u.powi(4)),
                vec3(0.05, 0.014, 0.014),
                0xb6c6da,
            );
        }
    }
    m.cuboid(vec3(0., 0.912, 2.328), vec3(1.484, 0.019, 0.024), 0x596e83);
    m.cuboid(vec3(0., 0.407, -2.372), vec3(0.508, 0.142, 0.028), 0x1e2b3a);
    m.cuboid(vec3(0., 0.409, -2.389), vec3(0.448, 0.102, 0.01), 0xe6edf6);
    m.finish("Horizon fastback")
}

pub fn lights(braking: bool) -> MeshAsset {
    let mut m = Surface::default();
    for side in [-1., 1.] {
        m.strip((0..=15).map(|i| {
            let u = i as f32 / 15.;
            let end = u.powi(4);
            let x = side * u * 0.919;
            let z = 2.355 - 0.286 * end;
            let top = 0.822 + 0.024 * end;
            let width = if u > 0.63 { 0.084 } else { 0.04 };
            (
                vec3(x, top, z),
                vec3(x, top - width, z),
                rgb(if braking { 0xffd3a1 } else { 0xff5965 }),
                rgb(if braking { 0xff1004 } else { 0xc80322 }),
            )
        }));
    }
    for sign in [-1., 1.] {
        let a = |x: f32, y, z| vec3(sign * x, y, z);
        // Running lights keep their emitted color in the night material.
        m.strip(
            [
                (0.313, 0.591, -2.385),
                (0.546, 0.619, -2.379),
                (0.765, 0.67, -2.329),
                (0.879, 0.711, -2.215),
            ]
            .map(|(x, y, z)| {
                (
                    a(x, y, z),
                    a(x, y - 0.038, z - 0.001),
                    rgb(0xffffff),
                    rgb(0xbce7ff),
                )
            }),
        );
        m.quad(
            a(0.898, 0.842, 2.115),
            a(0.957, 0.867, 1.941),
            a(0.96, 0.835, 1.941),
            a(0.91, 0.771, 2.102),
            if braking { 0xff7754 } else { 0xff4151 },
            0xbe1023,
        );
    }
    if braking {
        m.cuboid(vec3(0., 1.048, 1.944), vec3(0.861, 0.041, 0.032), 0xff2518);
    }
    m.finish("Continuous brake lamp")
}

/// The outer rim faces +X. The renderer mirrors the left pair at the
/// hub, so each axle needs one alloy face and a plain inner sidewall.
pub fn wheel() -> MeshAsset {
    let mut m = Surface::default();
    let ring = [
        (-0.113, 0., 0x0b131e),
        (-0.113, 0.31, 0x141e2a),
        (-0.084, 0.345, 0x121a23),
        (0.087, 0.345, 0x121a23),
        (0.122, 0.307, 0x2e3947),
        (0.123, 0.255, 0x0a0f17),
        (0.124, 0.247, 0xbcc7ce),
        (0.125, 0.226, 0x465767),
        (0.124, 0., 0x0a1019),
    ];
    for pair in ring.windows(2) {
        m.strip((0..=20).map(|i| {
            let (sin, cos) = (TAU * i as f32 / 20.).sin_cos();
            let point = |(x, r, _)| vec3(x, r * cos, r * sin);
            (
                point(pair[0]),
                point(pair[1]),
                rgb(pair[0].2),
                rgb(pair[1].2),
            )
        }));
    }
    for i in 0..8 {
        let at = |r: f32, off: f32| {
            let (s, c) = (TAU * i as f32 / 8. + off).sin_cos();
            vec3(0.127, r * c, r * s)
        };
        m.quad(
            at(0.023, 0.),
            at(0.223, 0.133),
            at(0.238, 0.344),
            at(0.043, 0.58),
            0x74849b,
            0xdde8ee,
        );
    }
    m.cuboid(vec3(0.13, 0., 0.), vec3(0.014, 0.076, 0.076), 0x8a98a7);
    m.finish("Turbine wheel")
}

/// Traffic uses fewer stations and fixed wheels. The silhouettes and lamp
/// placements remain distinct at the size of a vehicle in the next lane.
pub fn traffic(van: bool) -> MeshAsset {
    let mut m = Surface::default();
    let (half, h, len, paint) = if van {
        (0.928, 2.06, 2.373, 0xabb9cb)
    } else {
        (0.947, 1.68, 2.21, 0x59748c)
    };
    let paint = rgb(paint);
    for side in [-1., 1.] {
        let stations = [
            (-len, 0.84, 0.84),
            (-len * 0.72, 1., 0.96),
            (-len * 0.35, 0.983, h - 0.069),
            (if van { len * 0.90 } else { len * 0.62 }, 1., h),
            (len * 0.97, 0.956, if van { h - 0.05 } else { 1.14 }),
            (len, 0.9, 0.932),
        ];
        for k in 0..5 {
            m.strip(stations.map(|(z, w, top)| {
                let beam = side * half * w;
                let belt = if top < 1. { top - 0.091 } else { 1.0 };
                let pts = [
                    vec3(beam * 0.91, 0.19, z),
                    vec3(beam, 0.36, z),
                    vec3(beam, belt, z),
                    vec3(beam * 0.82, top - 0.04, z),
                    vec3(beam * 0.75, top, z),
                    vec3(0., top + 0.013, z),
                ];
                let tones = [
                    rgb(0x1c2634),
                    paint * 0.62,
                    paint,
                    paint * 1.03,
                    paint * 1.15,
                    paint * 1.26,
                ];
                let (a, b) = if k == 2 {
                    (rgb(0x162335), rgb(0x526479))
                } else {
                    (tones[k], tones[k + 1])
                };
                (pts[k], pts[k + 1], a.min(Vec3::ONE), b.min(Vec3::ONE))
            }));
        }
        let p = |x, y, z| vec3(side * x, y, z);
        for z in [-1.42, 1.42] {
            m.cuboid(p(0.803, 0.27, z), vec3(0.224, 0.54, 0.594), 0x1d2430);
        }
        for sign in [-1., 1.] {
            let z = sign * len;
            m.quad(
                p(0., 0.96, z),
                p(0.898, 0.94, z),
                p(0.878, 0.19, z),
                p(0., 0.19, z),
                0xb0c2d5,
                0x344457,
            );
            m.cuboid(
                p(0.696, 0.78, z),
                vec3(0.406, 0.108, 0.052),
                if sign > 0. { 0xee2334 } else { 0xf2f7fa },
            );
        }
        if van {
            m.quad(
                p(0., 1.99, len - 0.04),
                p(0.78, 1.95, len - 0.05),
                p(0.795, 1.01, len),
                p(0., 1., len),
                0x526273,
                0x172537,
            );
        } else {
            m.quad(
                p(0., 1.69, 1.39),
                p(0.763, 1.67, 1.39),
                p(0.78, 1.03, len),
                p(0., 1.05, len),
                0x526273,
                0x172537,
            );
        }
    }
    m.cuboid(vec3(0., 0.52, len), vec3(0.431, 0.114, 0.082), 0x334565);
    m.finish(if van { "Van" } else { "Crossover" })
}
