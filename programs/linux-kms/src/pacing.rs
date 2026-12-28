//! TickSchedule owns the application clock. Only the placement of the flip
//! wait changes: after submission or before the next scanout copy.
use pocket_linux_drm::{FlipQueue, FlipSample};
use std::{
    io,
    rc::Rc,
    time::{Duration, Instant},
};

#[derive(Clone, Copy)]
enum Pacing {
    Idle,
    Serial {
        last: FlipSample,
        late: bool,
    },
    Trial {
        baseline: FlipSample,
        work: Option<Duration>,
    },
    Overlap {
        period: Duration,
        retry: Option<Duration>,
        last_work: Option<Duration>,
    },
}

impl Pacing {
    fn presented(self, flip: FlipSample, tick: Duration, work: Duration) -> Self {
        let serial = Self::Serial {
            last: flip,
            late: false,
        };
        // After draining, this flip is the baseline. The next tick is the
        // first one that starts after a serial wait.
        let (last, late) = match self {
            Self::Serial { last, late } => (last, late),
            Self::Overlap { retry: Some(_), .. } => {
                return Self::Trial {
                    baseline: flip,
                    work: None,
                }
            }
            _ => return serial,
        };
        let count = flip.sequence.wrapping_sub(last.sequence);
        if count <= 1 {
            return serial;
        }
        let elapsed = flip.timestamp.saturating_sub(last.timestamp);
        let period = elapsed / count;
        if period.is_zero() || elapsed <= tick + period / 2 {
            return serial;
        }
        // Fractional refresh ratios can round a single interval up. Two
        // consecutive gaps over half a refresh late exceed that rounding.
        // A tick that itself overran at display cadence needs no confirmation.
        if !late && (work < tick || tick >= period + period / 2) {
            return Self::Serial {
                last: flip,
                late: true,
            };
        }
        // Bound the time a missed serial deadline can keep a steady load
        // queued. Use completed flips so the retry never wakes the guest.
        let retry = (work < tick).then(|| flip.timestamp + Duration::from_secs(1));
        Self::Overlap {
            period,
            retry,
            last_work: None,
        }
    }

    fn defer(&mut self, tick: Duration, work: Duration, previous: Option<FlipSample>) -> bool {
        // A timed trial starts after a drain. Render the following tick while
        // its result is pending so a failed trial costs only one late flip.
        if let Self::Trial {
            baseline,
            work: trial,
        } = self
        {
            let (Some(cost), Some(flip)) = (*trial, previous) else {
                *trial = Some(work);
                return true;
            };
            let serial = Self::Serial {
                last: *baseline,
                late: true,
            };
            *self = serial.presented(flip, tick, cost);
            if matches!(self, Self::Overlap { .. }) {
                return true;
            }
            // The following tick overlapped the trial. Start a fresh baseline.
            *self = Self::Idle;
            return false;
        }
        let Self::Overlap {
            period,
            retry,
            last_work,
        } = self
        else {
            return false;
        };
        let prev = last_work.replace(work);
        let Some(prev) = prev else { return true };
        // A lighter update can pay for a heavier one at lower cadences.
        // At display cadence, keep overlapping alternating expensive frames.
        let fits = if tick >= *period + *period / 2 {
            prev + work < tick * 2
        } else {
            prev.max(work) < tick
        };
        if prev.max(work) < *period / 2 {
            *retry = None;
        }
        let ready = retry.is_none_or(|time| previous.is_some_and(|flip| flip.timestamp >= time));
        !(fits && ready)
    }
}

pub(super) struct Pacer {
    queue: Rc<FlipQueue>,
    pacing: Pacing,
}

impl Pacer {
    pub(super) fn new(queue: Rc<FlipQueue>) -> Self {
        Self {
            queue,
            pacing: Pacing::Idle,
        }
    }

    pub(super) fn tick(
        &mut self,
        tick_us: u32,
        tick: impl FnOnce() -> io::Result<()>,
    ) -> io::Result<()> {
        let start = Instant::now();
        tick()?;
        let Some(submission) = self.queue.take_submission() else {
            self.drain()?;
            self.pacing = Pacing::Idle;
            return Ok(());
        };
        let interval = Duration::from_micros(tick_us.into());
        let work = start.elapsed().saturating_sub(submission.reuse_wait);
        if !self.pacing.defer(interval, work, submission.previous) {
            if let Some(flip) = self.queue.drain()? {
                self.pacing = self.pacing.presented(flip, interval, work);
            }
        }
        Ok(())
    }

    pub(super) fn drain(&self) -> io::Result<()> {
        self.queue.drain().map(|_| ())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn flip(sequence: u32, us: u64) -> FlipSample {
        FlipSample {
            sequence,
            timestamp: Duration::from_micros(us),
        }
    }

    const TICK: Duration = Duration::from_micros(16_666);
    const LIGHT: Duration = Duration::from_millis(10);
    const HEAVY: Duration = Duration::from_millis(24);

    #[test]
    fn regular_cadences_do_not_queue_even_across_sequence_wrap() {
        for (fps, refresh_millihz) in [
            (60, 60_000),
            (60, 60_280),
            (60, 75_000),
            (60, 90_000),
            (60, 120_000),
            (30, 60_000),
            (50, 60_000),
        ] {
            let tick = Duration::from_micros(1_000_000 / fps);
            let mut pacing = Pacing::Idle;
            for i in 0..600u64 {
                let seq = (i * refresh_millihz).div_ceil(fps * 1000);
                let sample = flip(
                    (seq as u32).wrapping_sub(10),
                    seq * 1_000_000_000 / refresh_millihz,
                );
                pacing = pacing.presented(sample, tick, LIGHT);
                assert!(
                    matches!(pacing, Pacing::Serial { .. }),
                    "{fps}/{refresh_millihz} frame {i}"
                );
            }
        }
    }

    #[test]
    fn isolated_miss_does_not_queue_a_steady_load() {
        for (tick, work, gap) in [
            (TICK, Duration::from_millis(2), 1),
            (TICK, LIGHT, 1),
            (TICK * 2, HEAVY, 2),
        ] {
            let mut pacing = Pacing::Idle;
            for seq in [0, gap, 2 * gap + 1, 3 * gap + 1, 4 * gap + 1] {
                pacing = pacing.presented(flip(seq, u64::from(seq) * 16_666), tick, work);
                assert!(matches!(pacing, Pacing::Serial { .. }));
            }
        }
    }

    #[test]
    fn sustained_misses_retry_without_a_load_drop() {
        let mut pacing = Pacing::Idle;
        for seq in [u32::MAX - 2, u32::MAX, 1] {
            let delta = seq.wrapping_sub(u32::MAX - 2);
            pacing = pacing.presented(flip(seq, u64::from(delta) * 16_666), TICK, LIGHT);
        }
        assert!(pacing.defer(TICK, LIGHT, None));
        assert!(pacing.defer(TICK, LIGHT, Some(flip(3, 99_996))));
        assert!(!pacing.defer(TICK, LIGHT, Some(flip(62, 1_083_330))));
        let mut trial = pacing.presented(flip(63, 1_099_996), TICK, LIGHT);
        assert!(trial.defer(TICK, LIGHT, None));
        let mut failed = trial;
        assert!(failed.defer(TICK, LIGHT, Some(flip(65, 1_133_328))));
        assert!(matches!(failed, Pacing::Overlap { .. }));
        assert!(!trial.defer(TICK, LIGHT, Some(flip(64, 1_116_662))));
        let resumed = trial.presented(flip(65, 1_133_328), TICK, LIGHT);
        assert!(matches!(resumed, Pacing::Serial { late: false, .. }));
    }

    #[test]
    fn alternating_heavy_frames_keep_overlap_until_two_light_updates() {
        let first = Pacing::Idle.presented(flip(1, 0), TICK, HEAVY);
        let mut pacing = first.presented(flip(3, 33_176), TICK, HEAVY);
        assert!(pacing.defer(TICK, LIGHT, None));
        for work in [HEAVY, LIGHT, HEAVY, LIGHT] {
            assert!(pacing.defer(TICK, work, Some(flip(5, 66_352))));
        }
        assert!(!pacing.defer(TICK, LIGHT, Some(flip(6, 82_940))));
    }

    #[test]
    fn lower_cadence_can_recover_on_alternating_updates() {
        let tick = TICK * 2;
        let full = Duration::from_millis(38);
        let mut pacing = Pacing::Idle;
        for seq in [0, 3, 6] {
            pacing = pacing.presented(flip(seq, u64::from(seq) * 16_666), tick, full);
        }
        assert!(pacing.defer(tick, full, None));
        assert!(pacing.defer(tick, full, Some(flip(9, 149_994))));
        assert!(!pacing.defer(tick, LIGHT, Some(flip(12, 199_992))));
    }
}
