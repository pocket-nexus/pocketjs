//! The `audio.pcm` module (contracts/spec/audio.ts) on the Brick: up to
//! four guest streams, each a stereo ring at its source rate (mono doubled at
//! write), mixed to 44.1 kHz s16 stereo for the output device. The device
//! pulls `mix` on its own clock; the guest's ops and `poll` run on the main
//! thread. `poll` turns state into the contract's events by diffing, slot by
//! slot: ended, underrun, then credit when the free space changed. Same
//! scheme as platforms/psp/audio/src/streams.rs.
use pocket_spec::audio as spec;
use std::collections::VecDeque;

struct Stream {
    generation: u32,
    channels: usize,
    /// Output frames per source frame: 44100 / rate.
    factor: i32,
    ring: VecDeque<[i16; 2]>,
    playing: bool,
    volume: f32,
    /// endStream came: when the ring drains, pause and report `ended`.
    ending: bool,
    starved: bool,
    underrun_edge: bool,
    ended_edge: bool,
    /// The free space the last credit event reported.
    reported_free: usize,
    /// Linear interpolation between two source frames.
    prev: [i32; 2],
    next: [i32; 2],
    phase: i32,
}

#[derive(Default)]
pub struct Mixer {
    slots: [Option<Stream>; spec::MAX_STREAMS],
    generations: [u32; spec::MAX_STREAMS],
}

impl Mixer {
    pub fn new() -> Self {
        Self::default()
    }
    fn stream(&mut self, handle: i32) -> Option<&mut Stream> {
        let slot = (handle & 7) as usize;
        let stream = self.slots.get_mut(slot)?.as_mut()?;
        (handle >= 0 && stream.generation == (handle >> 3) as u32).then_some(stream)
    }
    /// A handle, or -1 for a rate outside `RATES`, a channel count outside
    /// 1..=2, or four live streams.
    pub fn create_stream(&mut self, rate: u32, channels: u32) -> i32 {
        let factor = match rate {
            44100 => 1,
            22050 => 2,
            11025 => 4,
            _ => return -1,
        };
        if !(1..=spec::MAX_CHANNELS).contains(&channels) {
            return -1;
        }
        let Some(slot) = self.slots.iter().position(Option::is_none) else {
            return -1;
        };
        let generation = (self.generations[slot] + 1) & 0x0fff_ffff;
        self.generations[slot] = generation;
        self.slots[slot] = Some(Stream {
            generation,
            channels: channels as usize,
            factor,
            ring: VecDeque::with_capacity(spec::RING_FRAMES),
            playing: false,
            volume: 1.0,
            ending: false,
            starved: false,
            underrun_edge: false,
            ended_edge: false,
            reported_free: spec::RING_FRAMES,
            prev: [0; 2],
            next: [0; 2],
            phase: 0,
        });
        (generation << 3 | slot as u32) as i32
    }
    pub fn destroy_stream(&mut self, handle: i32) {
        if self.stream(handle).is_some() {
            self.slots[(handle & 7) as usize] = None;
        }
    }
    /// Copies interleaved s16 LE frames into the ring; returns the frames
    /// accepted (at most the free space; 0 for an unknown handle).
    pub fn write_pcm_le(&mut self, handle: i32, bytes: &[u8]) -> i32 {
        let Some(s) = self.stream(handle) else {
            return 0;
        };
        let sample = |i: usize| i16::from_le_bytes([bytes[i * 2], bytes[i * 2 + 1]]);
        let frames = (bytes.len() / 2 / s.channels).min(spec::RING_FRAMES - s.ring.len());
        for f in 0..frames {
            let left = sample(f * s.channels);
            let right = sample(f * s.channels + s.channels - 1);
            s.ring.push_back([left, right]);
        }
        frames as i32
    }
    pub fn play(&mut self, handle: i32) {
        if let Some(s) = self.stream(handle) {
            s.playing = true;
        }
    }
    pub fn pause(&mut self, handle: i32) {
        if let Some(s) = self.stream(handle) {
            s.playing = false;
        }
    }
    pub fn stop(&mut self, handle: i32) {
        if let Some(s) = self.stream(handle) {
            s.playing = false;
            s.ending = false;
            s.starved = false;
            s.ring.clear();
            (s.prev, s.next, s.phase) = ([0; 2], [0; 2], 0);
        }
    }
    pub fn set_volume(&mut self, handle: i32, volume: f64) {
        if let Some(s) = self.stream(handle) {
            s.volume = if volume.is_nan() {
                0.0
            } else {
                volume.clamp(0.0, 1.0) as f32
            };
        }
    }
    pub fn end_stream(&mut self, handle: i32) {
        if let Some(s) = self.stream(handle) {
            s.ending = true;
        }
    }
    /// One queued event as JSON, or None when nothing changed.
    pub fn poll(&mut self) -> Option<String> {
        for (slot, s) in self.slots.iter_mut().enumerate() {
            let Some(s) = s else { continue };
            let h = s.generation << 3 | slot as u32;
            if std::mem::take(&mut s.ended_edge) {
                return Some(format!(r#"{{"t":"ended","h":{h}}}"#));
            }
            if std::mem::take(&mut s.underrun_edge) {
                return Some(format!(r#"{{"t":"underrun","h":{h}}}"#));
            }
            let free = spec::RING_FRAMES - s.ring.len();
            if free != s.reported_free {
                s.reported_free = free;
                return Some(format!(r#"{{"t":"credit","h":{h},"free":{free}}}"#));
            }
        }
        None
    }
    /// Fills `out` (interleaved stereo at 44.1 kHz) with the playing streams.
    pub fn mix(&mut self, out: &mut [i16]) {
        for frame in out.as_chunks_mut::<2>().0 {
            let mut sum = [0i32; 2];
            for s in self.slots.iter_mut().flatten().filter(|s| s.playing) {
                if s.phase == 0 {
                    s.prev = s.next;
                    match s.ring.pop_front() {
                        Some([l, r]) => {
                            s.next = [l as i32, r as i32];
                            s.starved = false;
                        }
                        None if s.ending => {
                            (s.playing, s.ending, s.ended_edge) = (false, false, true);
                            (s.prev, s.next) = ([0; 2], [0; 2]);
                            continue;
                        }
                        None => {
                            s.underrun_edge |= !s.starved;
                            s.starved = true;
                            s.next = [0; 2];
                        }
                    }
                }
                for (c, total) in sum.iter_mut().enumerate() {
                    let v = s.prev[c] + (s.next[c] - s.prev[c]) * s.phase / s.factor;
                    *total += (v as f32 * s.volume) as i32;
                }
                s.phase = (s.phase + 1) % s.factor;
            }
            for (o, v) in frame.iter_mut().zip(sum) {
                *o = v.clamp(i16::MIN as i32, i16::MAX as i32) as i16;
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn pcm(samples: &[i16]) -> Vec<u8> {
        samples.iter().flat_map(|s| s.to_le_bytes()).collect()
    }
    fn credit(h: i32, free: usize) -> Option<String> {
        Some(format!(r#"{{"t":"credit","h":{h},"free":{free}}}"#))
    }
    #[test]
    fn create_stream_accepts_contract_formats_only() {
        let mut m = Mixer::new();
        assert!(m.create_stream(22050, 1) >= 0);
        assert_eq!(m.create_stream(48000, 2), -1);
        assert_eq!(m.create_stream(44100, 3), -1);
        assert_eq!(m.create_stream(44100, 0), -1);
        for _ in 0..3 {
            assert!(m.create_stream(11025, 2) >= 0);
        }
        assert_eq!(m.create_stream(44100, 2), -1, "a fifth live stream");
    }
    #[test]
    fn write_accepts_up_to_ring_space_and_credit_reports_it() {
        let mut m = Mixer::new();
        let h = m.create_stream(22050, 1);
        assert_eq!(m.write_pcm_le(h, &pcm(&[1; 20000])), 16384);
        assert_eq!(m.poll(), credit(h, 0));
        assert_eq!(m.poll(), None);
    }
    #[test]
    fn upsampled_stream_consumes_half_rate_and_scales_volume() {
        let mut m = Mixer::new();
        let h = m.create_stream(22050, 1);
        m.write_pcm_le(h, &pcm(&[10000; 1024]));
        m.set_volume(h, 0.5);
        m.play(h);
        let mut out = vec![1i16; 2048];
        m.mix(&mut out);
        // the first two output frames ramp in from silence (linear interpolation)
        assert!(out[4..].iter().all(|&s| s == 5000), "{:?}", &out[..8]);
        assert_eq!(m.poll(), credit(h, 16384 - 512));
    }
    #[test]
    fn underrun_is_reported_once_per_starved_episode() {
        let mut m = Mixer::new();
        let h = m.create_stream(44100, 2);
        m.play(h);
        let mut out = vec![0i16; 256];
        m.mix(&mut out);
        m.mix(&mut out);
        let underrun = Some(format!(r#"{{"t":"underrun","h":{h}}}"#));
        assert_eq!(m.poll(), underrun);
        assert_eq!(m.poll(), None);
        m.write_pcm_le(h, &pcm(&[1; 64]));
        m.mix(&mut out);
        assert_eq!(m.poll(), underrun);
    }
    #[test]
    fn ended_after_end_stream_and_drain_auto_pauses() {
        let mut m = Mixer::new();
        let h = m.create_stream(44100, 1);
        m.write_pcm_le(h, &pcm(&[1000; 100]));
        m.play(h);
        m.end_stream(h);
        let mut out = vec![0i16; 2048];
        m.mix(&mut out);
        assert_eq!(m.poll(), Some(format!(r#"{{"t":"ended","h":{h}}}"#)));
        m.write_pcm_le(h, &pcm(&[1000; 100]));
        m.mix(&mut out);
        assert!(out.iter().all(|&s| s == 0), "paused after ended");
    }
    #[test]
    fn stale_handle_is_ignored_after_destroy() {
        let mut m = Mixer::new();
        let h1 = m.create_stream(44100, 1);
        m.destroy_stream(h1);
        let h2 = m.create_stream(44100, 1);
        assert_ne!(h1, h2);
        assert_eq!(m.write_pcm_le(h1, &pcm(&[1; 10])), 0);
        assert_eq!(m.write_pcm_le(h2, &pcm(&[1; 10])), 10);
    }
}
