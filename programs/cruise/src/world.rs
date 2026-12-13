//! Local road coordinates are metres to the right, up, and ahead. Each
//! renderer chooses the camera, handedness, materials and mesh detail.
use crate::Frame;

pub const LANE: f32 = 3.55;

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
    pub wheel_angle: f32,
    pub brake: bool,
}

impl Frame<'_> {
    /// A compressed view of an upcoming bend keeps a hairpin within the
    /// instrument panel while preserving lane width in metres.
    pub fn centre(&self, ahead: f32) -> f32 {
        let raw = self.forward.cross(self.point(ahead).delta(self.position)) * 1.25;
        let max = 2.0 + ahead.abs() * 0.24;
        raw / libm::sqrtf(1. + raw * raw / (max * max))
    }

    pub fn lanes(&self) -> (f32, f32) {
        let lanes = self.city.road[self.at].flags & 7;
        (
            if lanes >= 3 { -1.5 * LANE } else { -0.5 * LANE },
            if lanes >= 2 { 1.5 * LANE } else { 0.5 * LANE },
        )
    }

    pub fn ego(&self) -> Vehicle {
        let bend = self
            .forward
            .cross(self.direction(5., 9.))
            .clamp(-0.45, 0.45);
        Vehicle {
            model: Model::Fastback,
            lateral: 0.,
            ahead: 0.,
            yaw: bend * 0.68,
            pitch: if self.wait > 0. {
                0.
            } else {
                self.accel.clamp(-3., 2.) * 0.006
            },
            roll: (bend * self.mps * 0.018).clamp(-0.037, 0.037),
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
            let yaw =
                ((self.centre(ahead + 1.) - self.centre(ahead - 1.)) * 0.5).clamp(-0.50, 0.50);
            emit(Vehicle {
                model,
                lateral: self.centre(ahead) + lane,
                ahead,
                yaw,
                pitch: 0.,
                roll: 0.,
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
