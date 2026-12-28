//! A host answers pocket.overlay in process. One reusable line buffer and
//! numeric changes keep console allocations independent of city size.
use crate::{Command, Frame, Session, Settings};
use alloc::string::String;
use core::fmt::Write;

#[derive(Default)]
pub struct Overlay {
    line: String,
    old: Option<Readings>,
}

#[derive(PartialEq)]
struct Readings {
    city: usize,
    settings: Settings,
    names: [u16; 4],
    t: [i32; 13],
}
fn quoted(out: &mut String, text: &str) {
    out.push('"');
    for c in text.chars() {
        match c {
            '"' | '\\' => {
                out.push('\\');
                out.push(c);
            }
            c if c.is_control() => out.push(' '),
            c => out.push(c),
        }
    }
    out.push('"');
}
fn round_metres(m: f32) -> i32 {
    let step = if m < 100. {
        1
    } else if m < 995. {
        10
    } else {
        100
    };
    ((m + 0.5) as i32 + step / 2) / step * step
}
impl Overlay {
    pub fn open(&mut self, service: &[u8]) -> bool {
        if service != b"pocket.overlay" {
            return false;
        }
        self.old = None;
        true
    }
    pub fn send(&self, session: &mut Session<'_>, line: &[u8]) {
        if let Some(cmd) = Command::decode(line) {
            session.command(cmd);
        }
    }
    pub fn poll(&mut self, frame: &Frame<'_>) -> Option<&str> {
        let s = frame.prefs;
        let city = frame.city;
        let sample = city.road[frame.at];
        let progress = frame.distance / city.length();
        let readings = Readings {
            city: frame.city_index,
            settings: s,
            names: [
                frame.turn.value,
                frame.stop.value,
                sample.district as u16,
                sample.name,
            ],
            t: [
                frame.speed() as i32,
                sample.limit as i32,
                82 - (progress * 52.) as i32,
                libm::ceilf(frame.wait) as i32,
                round_metres(frame.to_turn),
                round_metres(frame.to_stop),
                libm::ceilf(frame.eta / 60.).max(1.) as i32,
                ((frame.distance + 50.) / 100.) as i32,
                frame.seconds as i32 / 60,
                frame.lap as i32,
                (progress * 100.) as i32,
                frame.turn.angle as i32,
                if frame.wait > 0. {
                    0
                } else {
                    (frame.accel * 5.).clamp(-15., 15.) as i32
                },
            ],
        };
        let old = self.old.as_ref();
        if old == Some(&readings) {
            return None;
        }
        let out = &mut self.line;
        out.clear();
        out.push_str("{\"type\":\"state\",\"value\":{\"t\":[");
        for (i, x) in readings.t.iter().enumerate() {
            if i > 0 {
                out.push(',');
            }
            write!(out, "{x}").unwrap();
        }
        out.push(']');
        let changed = old.is_none_or(|v| v.city != readings.city);
        if changed {
            out.push_str(",\"city\":");
            quoted(out, city.title);
            out.push_str(",\"language\":");
            quoted(out, city.language);
            write!(
                out,
                ",\"cities\":{},\"stops\":{},\"km\":{}",
                frame.city_count,
                city.stops.len(),
                ((city.length() + 500.) / 1000.) as u32
            )
            .unwrap();
        }
        if changed || old.is_none_or(|v| v.settings != s) {
            write!(out,",\"rate\":{},\"night\":{},\"overview\":{},\"paused\":{},\"help\":{},\"english\":{},\"camera\":{},\"zoom\":{}",
                s.rate,s.night,s.overview,s.paused,s.help,s.english,s.camera,s.zoom).unwrap();
        }
        for (i, key) in ["turn", "destination", "district", "road"]
            .iter()
            .enumerate()
        {
            let id = readings.names[i];
            if changed || old.is_none_or(|v| v.settings.english != s.english || v.names[i] != id) {
                write!(out, ",\"{key}\":").unwrap();
                quoted(out, city.name(id, s.english));
            }
        }
        out.push_str("}}");
        self.old = Some(readings);
        Some(out)
    }
}
