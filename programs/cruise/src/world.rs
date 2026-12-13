//! Local road coordinates are metres to the right, up, and ahead. Each
//! renderer chooses the camera, handedness, materials and mesh detail.
use crate::{City, Frame, Point};

pub const LANE: f32 = 3.55;
pub const WHEELBASE: f32 = 2.87;

impl City<'_> {
    /// Uniform cubic B-spline with the route samples as control points. Evaluate the
    /// displacement from the chord and its derivative in metres, so a long
    /// city coordinate does not dominate the curvature calculation.
    pub(crate) fn curve(&self, at: usize, offset: f32) -> (Point, Point) {
        let whole = libm::floorf(offset);
        let i = at as i32 + whole as i32;
        let t = offset - whole;
        let u = 1. - t;
        let a = self.sample(i).point;
        let b = self.sample(i + 1).point;
        let chord = b.delta(a);
        let da = chord.delta(a.delta(self.sample(i - 1).point));
        let db = self.sample(i + 2).point.delta(b).delta(chord);
        let mut p = a.lerp(b, t);
        p.x += (da.x * u * u * u + db.x * t * t * t) / 6.;
        p.y += (da.y * u * u * u + db.y * t * t * t) / 6.;
        let tangent = Point {
            x: chord.x + (db.x * t * t - da.x * u * u) * 0.5,
            y: chord.y + (db.y * t * t - da.y * u * u) * 0.5,
        };
        (p, tangent.unit())
    }
}

/// Local ground plane. X is right, Y is ahead along the approach to the turn.
/// The tangent rotates with the road even when it runs across the entire view.
#[derive(Clone, Copy, Debug)]
pub struct Section {
    pub center: Point,
    pub tangent: Point,
}

impl Section {
    pub fn offset(self, right: f32) -> Point {
        Point {
            x: self.center.x + right * self.tangent.y,
            y: self.center.y - right * self.tangent.x,
        }
    }

    pub fn yaw(self) -> f32 {
        libm::atan2f(self.tangent.x, self.tangent.y)
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Model {
    Fastback,
    Crossover,
    Van,
}

#[derive(Clone, Copy, Debug)]
pub struct Vehicle {
    pub model: Model,
    pub lateral: f32,
    pub ahead: f32,
    pub yaw: f32,
    pub pitch: f32,
    pub roll: f32,
    /// Front axle steering relative to the body, in radians.
    pub steer: f32,
    pub wheel_angle: f32,
    pub brake: bool,
}

impl Frame<'_> {
    /// Project both components of the map displacement. Distance along
    /// the route can keep increasing while the forward depth stays constant
    /// at a right-angle turn or decreases in a hairpin.
    pub fn section(&self, metres: f32) -> Section {
        let (p, tangent) = self
            .city
            .curve(self.at, self.part + metres / self.city.step);
        let local = |v: Point| Point {
            x: self.approach.cross(v),
            y: self.approach.dot(v),
        };
        Section {
            center: local(p.delta(self.road_origin)),
            tangent: local(tangent),
        }
    }

    pub fn lanes(&self) -> (f32, f32) {
        let lanes = self.city.road[self.at].flags & 7;
        (
            if lanes >= 3 { -1.5 * LANE } else { -0.5 * LANE },
            if lanes >= 2 { 1.5 * LANE } else { 0.5 * LANE },
        )
    }

    pub fn ego(&self) -> Vehicle {
        // A bicycle model steers with local curvature. The car may already
        // be travelling straight while the view is still turning behind it.
        let half = 3. / self.city.step;
        let before = self.city.curve(self.at, self.part - half).1;
        let after = self.city.curve(self.at, self.part + half).1;
        let curvature = before.angle_to(after) / 6.;
        Vehicle {
            model: Model::Fastback,
            lateral: 0.,
            ahead: 0.,
            yaw: self.approach.angle_to(self.forward),
            pitch: if self.wait > 0. {
                0.
            } else {
                self.accel.clamp(-3., 2.) * 0.006
            },
            roll: (curvature * self.mps * self.mps * 0.013).clamp(-0.037, 0.037),
            steer: libm::atanf(WHEELBASE * curvature),
            wheel_angle: self.distance / 0.345,
            brake: self.braking(),
        }
    }

    pub fn traffic(&self, mut emit: impl FnMut(Vehicle)) {
        let distance = self.distance;
        let (left, right) = self.lanes();
        let mut add = |ahead: f32, lane: f32, model: Model, factor: f32| {
            if !(-5.0..100.0).contains(&ahead) {
                return;
            }
            if self.red && ahead >= self.to_signal - 5. && ahead < self.to_signal + 6. {
                return;
            }
            let section = self.section(ahead);
            let p = section.offset(lane);
            emit(Vehicle {
                model,
                lateral: p.x,
                ahead: p.y,
                yaw: section.yaw(),
                pitch: 0.,
                roll: 0.,
                steer: 0.,
                wheel_angle: distance * factor / 0.345,
                brake: self.braking() && ahead < 30.,
            });
        };
        let lead = 31.
            + 8. * libm::sinf(distance * 0.005)
            + if self.red {
                (180. - self.to_signal).max(0.)
            } else {
                (35. - self.mps * 3.6).max(0.)
            };
        add(lead, 0., Model::Crossover, 1.);
        if left < -LANE {
            add(
                -13. + (24. + distance * 0.145) % 102.,
                -LANE,
                Model::Crossover,
                1.145,
            );
            add(
                -13. + (75. + distance * 0.145) % 102.,
                -LANE,
                Model::Van,
                1.145,
            );
        }
        if right > LANE {
            add(
                94. - (72. + distance * 0.094) % 106.,
                LANE,
                Model::Van,
                0.906,
            );
            add(
                94. - (19. + distance * 0.094) % 106.,
                LANE,
                Model::Crossover,
                0.906,
            );
        }
    }
}
