//! Gravity from the tilt input channel (`PHYSICS_INPUT.tilt`): a board held
//! in the hand is the floor of the world, and the part of gravity that lies
//! in the board's plane rolls the bodies.
//!
//! The host sends acceleration samples in g, in its sensor axes; the world
//! maps them to board axes (x right, y down, z out of the screen) with
//! `tiltAxisX/Y/Z`. At rest the sample points away from the ground. Each
//! tick the sample passes a one-pole low-pass at `tiltSmoothing`, gravity is
//! its negation, and the component of gravity in the plane normal to the
//! level pose (the sample `calibrate` captured, the screen normal by
//! default) is expressed in that plane's x and y directions. A dead zone of
//! `tiltDeadzone` g is subtracted from its length, the result is scaled by
//! `tiltGain` px/s² per g and clamped to `tiltMax`.

use pocketjs_core::fmath::{exp_neg, maxf, sqrtf};
use pocketjs_core::spec::physics as ps;

#[derive(Clone, Copy)]
pub(super) struct Tilt {
    pub(super) enabled: bool,
    gain: f32,
    deadzone: f32,
    smoothing: f32,
    max: f32,
    axes: [i32; 3],
    raw: Option<[f32; 3]>,
    smooth: Option<[f32; 3]>,
    neutral: [f32; 3],
    calibrate_pending: bool,
}

impl Default for Tilt {
    fn default() -> Self {
        Tilt {
            enabled: false,
            gain: 900.0,
            deadzone: 0.02,
            smoothing: 12.0,
            max: 2400.0,
            axes: [1, 2, 3],
            raw: None,
            smooth: None,
            neutral: [0.0, 0.0, 1.0],
            calibrate_pending: false,
        }
    }
}

fn dot(a: [f32; 3], b: [f32; 3]) -> f32 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

fn normalize(v: [f32; 3]) -> Option<[f32; 3]> {
    let len = sqrtf(dot(v, v));
    (len > 1.0e-6).then(|| [v[0] / len, v[1] / len, v[2] / len])
}

/// `v` without its components along the unit vectors in `basis`.
fn reject(mut v: [f32; 3], basis: &[[f32; 3]]) -> [f32; 3] {
    for b in basis {
        let k = dot(v, *b);
        v = [v[0] - k * b[0], v[1] - k * b[1], v[2] - k * b[2]];
    }
    v
}

impl Tilt {
    /// A world creation key, if it is one of the tilt keys.
    pub(super) fn param(&mut self, key: u32, v: f32) {
        match key {
            ps::KEY_TILT => self.enabled = v != 0.0,
            ps::KEY_TILT_GAIN => self.gain = v,
            ps::KEY_TILT_DEADZONE => self.deadzone = maxf(0.0, v),
            ps::KEY_TILT_SMOOTHING => self.smoothing = maxf(0.0, v),
            ps::KEY_TILT_MAX => self.max = maxf(0.0, v),
            ps::KEY_TILT_AXIS_X => self.axes[0] = v as i32,
            ps::KEY_TILT_AXIS_Y => self.axes[1] = v as i32,
            ps::KEY_TILT_AXIS_Z => self.axes[2] = v as i32,
            _ => {}
        }
    }

    /// The latest sample, in the host's sensor axes.
    pub(super) fn sample(&mut self, values: [f32; 3]) {
        let mut board = [0.0f32; 3];
        for (out, axis) in board.iter_mut().zip(self.axes) {
            let index = axis.unsigned_abs() as usize;
            if (1..=3).contains(&index) {
                let value = values[index - 1];
                *out = if axis < 0 { -value } else { value };
            }
        }
        self.raw = Some(board);
    }

    /// The latest sample in board axes, for nudges.
    pub(super) fn latest(&self) -> Option<[f32; 3]> {
        self.raw
    }

    /// The current pose becomes level; without a sample yet, the next one.
    pub(super) fn calibrate(&mut self) {
        match self.smooth.or(self.raw).and_then(normalize) {
            Some(n) => self.neutral = n,
            None => self.calibrate_pending = true,
        }
    }

    /// Gravity in board px/s² for a tick of `dt` seconds, or None while tilt
    /// is off or no sample has arrived.
    pub(super) fn gravity(&mut self, dt: f32) -> Option<(f32, f32)> {
        let raw = self.raw?;
        let smooth = match self.smooth {
            Some(s) if self.smoothing > 0.0 => {
                let k = 1.0 - exp_neg(self.smoothing * dt);
                [s[0] + (raw[0] - s[0]) * k, s[1] + (raw[1] - s[1]) * k, s[2] + (raw[2] - s[2]) * k]
            }
            _ => raw,
        };
        self.smooth = Some(smooth);
        if self.calibrate_pending {
            if let Some(n) = normalize(smooth) {
                self.neutral = n;
            }
            self.calibrate_pending = false;
        }
        if !self.enabled {
            return None;
        }
        let n = self.neutral;
        // The level plane's x direction: the board x axis without its normal
        // component (the board y axis when x is the normal).
        let ex = normalize(reject([1.0, 0.0, 0.0], &[n])).or_else(|| normalize(reject([0.0, 1.0, 0.0], &[n])))?;
        let ey = normalize(reject([0.0, 1.0, 0.0], &[n, ex])).unwrap_or([0.0, 1.0, 0.0]);
        let g = [-smooth[0], -smooth[1], -smooth[2]];
        let (mut tx, mut ty) = (dot(g, ex), dot(g, ey));
        let length = sqrtf(tx * tx + ty * ty);
        if length <= self.deadzone {
            return Some((0.0, 0.0));
        }
        let keep = (length - self.deadzone) / length;
        tx *= keep * self.gain;
        ty *= keep * self.gain;
        let magnitude = sqrtf(tx * tx + ty * ty);
        if magnitude > self.max && magnitude > 0.0 {
            let k = self.max / magnitude;
            tx *= k;
            ty *= k;
        }
        Some((tx, ty))
    }
}
