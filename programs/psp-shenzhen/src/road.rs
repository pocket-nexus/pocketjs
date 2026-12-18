//! GE-space geometry for the cockpit. Every lane, wheel and vehicle goes
//! through the PSP projection, view and model transforms.
use crate::{
    assets::Aligned,
    ge::Gpu,
    scene::{circle, color, stamp, Flat, Image, Vertex, SPLIT},
};
use alloc::vec::Vec;
use glam::{vec2, vec3, Mat4, Vec3};
use pocket_cruise::{Frame, Model, Section, Vehicle, LANE, WHEELBASE};

struct Mesh {
    offset: usize,
    vertices: usize,
    indices: usize,
}
include!(concat!(env!("OUT_DIR"), "/vehicles.rs"));
static MODELS: Aligned<{ include_bytes!(concat!(env!("OUT_DIR"), "/vehicles.bin")).len() }> =
    Aligned(*include_bytes!(concat!(env!("OUT_DIR"), "/vehicles.bin")));

impl Mesh {
    fn draw(&self, gpu: &mut Gpu, m: Mat4, night: bool) {
        let bytes = self.vertices * core::mem::size_of::<Vertex>();
        let v = self.offset + bytes * night as usize;
        let i = self.offset + bytes * 2;
        gpu.model(
            m,
            bytemuck::cast_slice(&MODELS.0[v..v + bytes]),
            bytemuck::cast_slice(&MODELS.0[i..i + 2 * self.indices]),
        );
    }
}

fn draw_car(gpu: &mut Gpu, car: Vehicle, night: bool) {
    let m = Mat4::from_translation(vec3(car.lateral, 0., -car.ahead))
        * Mat4::from_rotation_y(-car.yaw)
        * Mat4::from_rotation_z(car.roll)
        * Mat4::from_rotation_x(car.pitch);
    gpu.stats.cars += 1;
    match car.model {
        Model::Fastback => {
            FASTBACK.draw(gpu, m, night);
            if car.brake { BRAKE } else { TAIL }.draw(gpu, m, night);
            let spin = Mat4::from_rotation_x(-car.wheel_angle);
            for x in [-0.846, 0.846] {
                for z in [-WHEELBASE * 0.5, WHEELBASE * 0.5] {
                    let axle = m * Mat4::from_translation(vec3(x, 0.345, z));
                    let steer = if z < 0. {
                        Mat4::from_rotation_y(-car.steer)
                    } else {
                        Mat4::IDENTITY
                    };
                    let side = Mat4::from_scale(vec3(x.signum(), 1., 1.));
                    WHEEL.draw(gpu, axle * steer * spin * side, night);
                }
            }
        }
        Model::Crossover => CROSSOVER.draw(gpu, m, night),
        Model::Van => VAN.draw(gpu, m, night),
    }
}

fn camera(f: &Frame<'_>) -> (Mat4, Mat4) {
    // Off-centre frustum in the full 480 × 272 viewport. Avoid changing
    // the GU viewport or offset used by PocketJS for its 2D pass.
    // Ease out of the side bias and widen the view through a junction.
    // Keep the car at the same screen height as the approach swings around.
    let cosine = f.section(12.).tangent.y.min(f.approach.dot(f.forward));
    let turn = (1. - cosine).clamp(0., 1.);
    let (angle, back, height, focal, horizon) = match f.prefs.camera {
        1 => (
            0.51 - 0.32 * turn,
            10.1 + turn,
            2.57 + 1.17 * turn,
            292. - 35. * turn,
            111. - 12. * turn,
        ),
        2 => (f.seconds * 0.16, 9.2, 2.45, 305., 105.),
        _ => (
            0.162 * (1. - turn),
            11.2 + 1.6 * turn,
            3.58 + 1.82 * turn,
            305. - 60. * turn,
            91. - 11. * turn,
        ),
    };
    let mut projection = glam::camera::rh::proj::opengl::perspective(1., 1., 0.8, 195.);
    projection.x_axis.x = focal / 240.;
    projection.y_axis.y = focal / 136.;
    projection.z_axis.x = 1. - (SPLIT as f32 * 0.5) / 240.;
    projection.z_axis.y = horizon / 136. - 1.;
    let view = Mat4::from_translation(vec3(0., -height, -back)) * Mat4::from_rotation_y(-angle);
    (projection, view)
}

pub struct Road {
    vertices: Vec<Vertex>,
    sky: [Vec<Flat>; 2],
    ring: [glam::Vec2; 20],
}
fn sky(night: bool) -> Vec<Flat> {
    let mut vertices = Vec::with_capacity(600);
    let mut block = |x: f32, y: f32, w: f32, h: f32, a, b| {
        let tl = Flat::solid(vec2(x, y), a);
        let bl = Flat::solid(vec2(x, y + h), b);
        let br = Flat::solid(vec2(x + w, y + h), b);
        let tr = Flat::solid(vec2(x + w, y), a);
        vertices.extend_from_slice(&[tl, bl, br, tl, br, tr]);
    };
    let [top, low, base, far, near] = if night {
        [0x111722, 0x202c40, 0x273244, 0x273449, 0x303e52]
    } else {
        [0xfafbfc, 0xf5f9ff, 0xd3dce7, 0xe9eff6, 0xdfe7ef]
    };
    block(0., 0., 194., 100., top, low);
    block(0., 100., 194., 142., near, base);
    let mut seed = 4771u32;
    for (layer, shade) in [far, near].into_iter().enumerate() {
        let mut x = 0.;
        while x < 194. {
            seed = seed.wrapping_mul(1664525).wrapping_add(1013904223);
            let w = (3 + (seed >> 21) % 9) as f32;
            let h = (4 + (seed >> 14) % 13) as f32 / (1 + layer) as f32;
            block(x, 102. - h, w, h, shade, shade);
            if night && seed & 1 == 0 {
                block(x + 1., 104. - h, w - 2., 0.72, 0x657895, 0x556987);
            }
            x += w + 1.5;
        }
    }
    block(32., 82., 7., 18., far, near);
    block(34., 76., 3., 10., far, far);
    block(35., 70., 1., 8., far, far);
    vertices
}

fn vertex(p: Vec3, c: u32) -> Vertex {
    Vertex {
        xyz: p.to_array(),
        color: c,
    }
}

fn ground(section: Section, offset: f32) -> Vec3 {
    let p = section.offset(offset);
    vec3(p.x, 0., -p.y)
}
impl Road {
    pub fn new() -> Self {
        Self {
            ring: circle(),
            vertices: Vec::with_capacity(4096),
            sky: [sky(false), sky(true)],
        }
    }
    fn surface(&mut self, a: Vec3, b: Vec3, c: Vec3, d: Vec3, front: u32, back: u32) {
        let [a, b, c, d] = [
            vertex(a, front),
            vertex(b, front),
            vertex(c, back),
            vertex(d, back),
        ];
        self.vertices.extend_from_slice(&[a, b, c, a, c, d]);
    }
    fn band(&mut self, a: Section, b: Section, l: f32, r: f32, ink: u32) {
        self.surface(
            ground(a, l),
            ground(a, r),
            ground(b, r),
            ground(b, l),
            ink,
            ink,
        );
    }
    fn shadow(&mut self, car: Vehicle) {
        let at = |x, z| vec3(car.lateral + x, 0.014, z - car.ahead);
        let (s, c) = libm::sincosf(car.yaw);
        let curve = |v: glam::Vec2| {
            let (x, z) = (v.y, v.x);
            vec3(c * x * 1.37 - s * z * 3.18, 0., s * x * 1.37 + c * z * 3.18)
        };
        let origin = at(0., 0.);
        let mut a = curve(self.ring[0]);
        let step = if car.model == Model::Fastback { 1 } else { 2 };
        for i in (step..=20).step_by(step) {
            let b = curve(self.ring[i % 20]);
            self.surface(
                origin + a * 0.72,
                origin + b * 0.72,
                origin + b,
                origin + a,
                0x7733200e,
                0x0033200e,
            );
            self.vertices.extend([
                vertex(origin, 0xbc231507),
                vertex(origin + a * 0.72, 0x7733200e),
                vertex(origin + b * 0.72, 0x7733200e),
            ]);
            a = b;
        }
    }
    fn road(&mut self, f: &Frame<'_>) {
        let (left, right) = f.lanes();
        let night = f.prefs.night;
        let line = color(if night { 0x9badc1 } else { 0xffffff });
        let asphalt = color(if night { 0x252e3d } else { 0xd6dee7 });
        let edge = color(if night { 0x596776 } else { 0xb9c6d3 });
        let accent = color(if night { 0x4aa7ff } else { 0x0a75ff });
        let path = color(if night { 0x224f85 } else { 0x8cbafe });
        let bridge = f.city.road[f.at].flags & 24 != 0;
        // Subdivide curved spans, keeping the broad straight strips cheap
        // to upload. Split at zero so the guidance always starts at the car.
        let start = if f.prefs.camera == 2 { -144 } else { -36 };
        let mut strip = |a: Section, b: Section, guide: bool| {
            self.band(a, b, left - 0.50, right + 0.50, edge);
            self.band(a, b, left - 0.416, right + 0.416, asphalt);
            self.band(a, b, left - 0.07, left + 0.07, line);
            self.band(a, b, right - 0.07, right + 0.07, line);
            if guide {
                self.band(a, b, -1.07, 1.07, accent);
                self.band(a, b, -0.958, 0.958, path);
            }
            if bridge {
                for x in [left - 0.48, right + 0.48] {
                    let start = ground(a, x);
                    let end = ground(b, x);
                    self.surface(
                        start,
                        end,
                        end + Vec3::Y * 0.46,
                        start + Vec3::Y * 0.46,
                        edge,
                        line,
                    );
                }
            }
        };
        let mut near = start;
        let mut a = f.section(near as f32);
        for far in (start + 12..=-12)
            .step_by(12)
            .chain((-6..=24).step_by(6))
            .chain((36..=72).step_by(12))
            .chain([90, 108, 126, 150])
        {
            let b = f.section(far as f32);
            let alignment = a.tangent.dot(b.tangent);
            let side = a.tangent.cross(b.center.delta(a.center));
            if alignment < 0.995 || side.abs() > 0.45 {
                let step = if (-24..=36).contains(&far) { 2 } else { 6 };
                for i in (near + step..far).step_by(step as usize) {
                    let mid = f.section(i as f32);
                    strip(a, mid, far > 0);
                    a = mid;
                }
            }
            strip(a, b, far > 0);
            near = far;
            a = b;
        }
        if right > LANE {
            for i in -1..12 {
                let z = 11. * i as f32 - f.distance % 11.;
                let a = f.section(z);
                let b = f.section(z + 4.7);
                for offset in [-LANE * 0.5, LANE * 0.5] {
                    if offset > left && offset < right {
                        self.band(a, b, offset - 0.078, offset + 0.078, line);
                    }
                }
            }
        }
        let z = f.to_signal;
        if z < 92. {
            if z > 3. {
                self.band(f.section(z - 3.), f.section(z - 2.66), left, right, line);
            }
            let a = f.section(z - 1.34);
            let b = f.section(z + 1.34);
            let mut x = left;
            while x < right {
                self.band(
                    a,
                    b,
                    x,
                    x + 0.38,
                    if night { 0xff908375 } else { 0xfffcf9f5 },
                );
                x += 0.79;
            }
            let signal = f.section(z);
            let x = right + 0.45;
            let mut lamp = |half, y, h, c| {
                let l = ground(signal, x - half) + Vec3::Y * y;
                let r = ground(signal, x + half) + Vec3::Y * y;
                self.surface(l, r, r + Vec3::Y * h, l + Vec3::Y * h, color(c), color(c))
            };
            lamp(0.06, 0., 3.95, 0x526373);
            lamp(0.295, 3.75, 1.62, 0x18212f);
            for i in 0..3 {
                let c = match (i, f.red) {
                    (2, true) => 0xff2d35,
                    (0, false) => 0x08e99a,
                    _ => 0x404750,
                };
                lamp(0.18, 3.888 + 0.49 * i as f32, 0.36, c);
            }
        }
    }
    pub fn draw(&mut self, f: &Frame<'_>, gpu: &mut Gpu) {
        let night = f.prefs.night;
        gpu.flat(Image::Solid, &self.sky[night as usize], false);
        let (p, v) = camera(f);
        gpu.begin_world(p, v);
        self.vertices.clear();
        let start = stamp();
        self.road(f);
        let hero = f.ego();
        let mut traffic = [hero; 5];
        let mut n = 0;
        f.traffic(|car| {
            // An inner lane can pass between the lens and the fastback.
            // Cull the vehicle and its shadow together in camera coordinates.
            let offset = v.transform_vector3(vec3(car.lateral, 0., -car.ahead));
            if (offset.z > -1. && offset.x.abs() < 5.) || (f.prefs.camera == 2 && car.ahead < 7.) {
                return;
            }
            traffic[n] = car;
            n += 1;
            self.shadow(car);
        });
        self.shadow(hero);
        let ready = stamp();
        gpu.terrain(&self.vertices);
        gpu.stats.stages[0] = ready.wrapping_sub(start);
        gpu.stats.stages[1] = stamp().wrapping_sub(ready);
        gpu.depth();
        for car in &traffic[..n] {
            draw_car(gpu, *car, night);
        }
        draw_car(gpu, hero, night);
        gpu.end_world();
    }
}
