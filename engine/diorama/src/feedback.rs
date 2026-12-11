//! Feedback rules: an event of a given type, optionally from one object,
//! produces a motor pulse, a tone, a jolt of its actors and a particle burst whose
//! sizes follow the event speed.
//!
//! The speed maps to t = (speed − speedMin) / (speedMax − speedMin), clamped
//! to [0, 1]; an event slower than speedMin does nothing. Each output
//! interpolates from its speedMin value to its speedMax value at t. A rule
//! fires at most once per `cooldown` seconds.

/// One rule, as the creation keys set it.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Rule {
    pub event: u32,
    /// Client id the event's first object must have; 0 = any.
    pub object: u32,
    pub speed_min: f32,
    pub speed_max: f32,
    pub vibrate_ms: (f32, f32),
    pub vibrate_strength: (f32, f32),
    pub tone: (f32, f32),
    pub tone_seconds: f32,
    pub shake: f32,
    /// Particles client id; 0 = none.
    pub burst: u32,
    pub burst_count: f32,
    pub cooldown: f32,
    /// Lamp client id to flash; 0 = none.
    pub flash: u32,
    pub flash_level: f32,
}

impl Rule {
    pub fn new(event: u32) -> Rule {
        Rule {
            event,
            object: 0,
            speed_min: 0.0,
            speed_max: 1000.0,
            vibrate_ms: (0.0, f32::NAN),
            vibrate_strength: (50.0, f32::NAN),
            tone: (0.0, f32::NAN),
            tone_seconds: 0.03,
            shake: 0.0,
            burst: 0,
            burst_count: 8.0,
            cooldown: 0.06,
            flash: 0,
            flash_level: 1.0,
        }
    }
}

/// What one firing produces.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Output {
    /// (ms, strength 0..100)
    pub vibrate: Option<(f32, f32)>,
    /// (MIDI note, seconds)
    pub tone: Option<(f32, f32)>,
    /// Jolt amplitude of the event's actors, px.
    pub shake: f32,
    /// (particles client id, count)
    pub burst: Option<(u32, u32)>,
    /// (lamp client id, level)
    pub flash: Option<(u32, f32)>,
}

/// Nearest integer of a value at or above zero (core has no `f32::round`).
fn round(x: f32) -> f32 {
    ((x.max(0.0)) + 0.5) as u32 as f32
}

fn lerp(range: (f32, f32), t: f32) -> f32 {
    let end = if range.1.is_nan() { range.0 } else { range.1 };
    range.0 + (end - range.0) * t
}

/// The outputs of `rule` for an event at `speed`, or None below speedMin.
pub fn evaluate(rule: &Rule, speed: f32) -> Option<Output> {
    if speed < rule.speed_min {
        return None;
    }
    let span = rule.speed_max - rule.speed_min;
    let t = if span > 0.0 { ((speed - rule.speed_min) / span).clamp(0.0, 1.0) } else { 1.0 };
    let mut out = Output::default();
    if rule.vibrate_ms.0 > 0.0 || rule.vibrate_ms.1 > 0.0 {
        out.vibrate = Some((round(lerp(rule.vibrate_ms, t)), round(lerp(rule.vibrate_strength, t)).clamp(0.0, 100.0)));
    }
    if rule.tone.0 > 0.0 {
        out.tone = Some((round(lerp(rule.tone, t)), rule.tone_seconds));
    }
    out.shake = rule.shake * t;
    if rule.burst != 0 {
        out.burst = Some((rule.burst, round(rule.burst_count * t.max(0.25)) as u32));
    }
    if rule.flash != 0 {
        out.flash = Some((rule.flash, rule.flash_level));
    }
    Some(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn outputs_follow_the_event_speed() {
        let mut rule = Rule::new(2);
        rule.speed_min = 100.0;
        rule.speed_max = 500.0;
        rule.vibrate_ms = (10.0, 30.0);
        rule.vibrate_strength = (30.0, 90.0);
        rule.tone = (84.0, 96.0);
        rule.shake = 4.0;
        assert_eq!(evaluate(&rule, 99.0), None);
        let low = evaluate(&rule, 100.0).unwrap();
        assert_eq!(low.vibrate, Some((10.0, 30.0)));
        assert_eq!(low.tone, Some((84.0, 0.03)));
        assert_eq!(low.shake, 0.0);
        let high = evaluate(&rule, 900.0).unwrap();
        assert_eq!(high.vibrate, Some((30.0, 90.0)));
        assert_eq!(high.tone, Some((96.0, 0.03)));
        assert_eq!(high.shake, 4.0);
        let mid = evaluate(&rule, 300.0).unwrap();
        assert_eq!(mid.vibrate, Some((20.0, 60.0)));
    }

    #[test]
    fn unset_maxima_keep_the_minimum_and_bursts_scale_with_speed() {
        let mut rule = Rule::new(3);
        rule.vibrate_ms = (40.0, f32::NAN);
        rule.burst = 5;
        rule.burst_count = 20.0;
        let out = evaluate(&rule, 1000.0).unwrap();
        assert_eq!(out.vibrate, Some((40.0, 50.0)));
        assert_eq!(out.tone, None);
        assert_eq!(out.burst, Some((5, 20)));
        assert_eq!(evaluate(&rule, 0.0).unwrap().burst, Some((5, 5)), "a quarter of the count at least");
    }
}
