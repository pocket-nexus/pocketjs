//! Integer clock and controls shared by the handheld and host replay.
use crate::{City, Event, Point};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Command {
    Rate,
    Overview,
    Theme,
    Zoom,
    Previous,
    Next,
    Pause,
    Help,
    Language,
    Camera,
    CityBack,
    CityNext,
}
impl Command {
    /// Single JSON string sent by connectOverlay. Unknown messages, including
    /// overlay control registration, never change the trip.
    pub fn decode(line: &[u8]) -> Option<Self> {
        Some(match line {
            b"\"rate\"" => Self::Rate,
            b"\"map\"" => Self::Overview,
            b"\"theme\"" => Self::Theme,
            b"\"zoom\"" => Self::Zoom,
            b"\"previous\"" => Self::Previous,
            b"\"next\"" => Self::Next,
            b"\"pause\"" => Self::Pause,
            b"\"help\"" => Self::Help,
            b"\"language\"" => Self::Language,
            b"\"camera\"" => Self::Camera,
            b"\"cityBack\"" => Self::CityBack,
            b"\"cityNext\"" => Self::CityNext,
            _ => return None,
        })
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Settings {
    pub night: bool,
    pub overview: bool,
    pub paused: bool,
    pub help: bool,
    pub english: bool,
    pub camera: u8,
    pub zoom: u8,
    pub rate: u8,
}
impl Default for Settings {
    fn default() -> Self {
        Self {
            night: false,
            overview: false,
            paused: false,
            help: false,
            english: false,
            camera: 0,
            zoom: 0,
            rate: 1,
        }
    }
}

pub struct Session<'a> {
    cities: &'a [City<'a>],
    selected: usize,
    prefs: Settings,
    lap: u32,
    clock_us: u64,
    duration_us: u64,
    at: usize,
}

#[derive(Clone, Copy)]
pub struct Frame<'a> {
    pub city: &'a City<'a>,
    pub city_index: usize,
    pub city_count: usize,
    pub prefs: Settings,
    pub lap: u32,
    pub at: usize,
    pub part: f32,
    pub seconds: f32,
    pub distance: f32,
    pub position: Point,
    /// Vehicle centre and heading on the smooth road in map coordinates.
    pub road_origin: Point,
    pub forward: Point,
    /// Reference direction on the way into the bend, in map coordinates.
    pub approach: Point,
    pub mps: f32,
    pub accel: f32,
    pub leg: usize,
    pub stop: Event,
    pub turn: Event,
    pub to_stop: f32,
    pub to_turn: f32,
    pub to_signal: f32,
    pub eta: f32,
    pub red: bool,
    pub wait: f32,
}

impl<'a> Session<'a> {
    pub fn new(cities: &'a [City<'a>]) -> Self {
        assert!(!cities.is_empty());
        let mut s = Self {
            cities,
            selected: 0,
            prefs: Settings::default(),
            lap: 1,
            clock_us: 0,
            duration_us: 0,
            at: 0,
        };
        s.select(0);
        s
    }
    fn select(&mut self, index: usize) {
        self.selected = index;
        self.at = 0;
        self.clock_us = 0;
        self.duration_us = (self.cities[index].duration * 1_000_000.0) as u64;
        self.lap = 1;
    }
    pub fn settings(&self) -> Settings {
        self.prefs
    }
    pub fn playing(&self) -> bool {
        !self.prefs.help && !self.prefs.paused
    }
    pub fn command(&mut self, cmd: Command) {
        use Command::*;
        if self.prefs.help && cmd != Help {
            return;
        }
        let p = &mut self.prefs;
        match cmd {
            Help => p.help = !p.help,
            Rate => {
                p.rate = match p.rate {
                    1 => 4,
                    4 => 12,
                    _ => 1,
                }
            }
            Overview => p.overview = !p.overview,
            Zoom if p.overview => p.overview = false,
            Zoom => p.zoom = (p.zoom + 1) % 3,
            Theme => p.night = !p.night,
            Camera => p.camera = (p.camera + 1) % 3,
            Language => p.english = !p.english,
            Pause => p.paused = !p.paused,
            CityNext | CityBack if self.cities.len() > 1 => {
                let n = self.cities.len();
                let step = if cmd == CityNext { 1 } else { n - 1 };
                self.select((self.selected + step) % n);
            }
            CityBack | CityNext => (),
            Previous | Next => {
                let city = &self.cities[self.selected];
                let n = city.stops.len();
                let next = City::next(city.stops, self.at);
                let idx = if cmd == Next {
                    if next == 0 {
                        self.lap = self.lap.saturating_add(1);
                    }
                    next
                } else {
                    let origin = (next + n - 1) % n;
                    let start = city.road[city.stops[origin].at as usize].arrival;
                    // Leave a short window for repeated presses at a stop.
                    if self.clock_us > (start * 1_000_000.) as u64 + 2_000_000 {
                        origin
                    } else {
                        if origin == 0 {
                            self.lap = self.lap.saturating_sub(1).max(1);
                        }
                        (origin + n - 1) % n
                    }
                };
                self.seek(city.stops[idx].at as usize);
            }
        }
    }

    pub fn seek(&mut self, at: usize) {
        let city = &self.cities[self.selected];
        self.at = at % city.road.len();
        self.clock_us = (city.road[self.at].arrival * 1_000_000.) as u64;
    }
    pub fn advance(&mut self, elapsed_us: u32) {
        if !self.playing() {
            return;
        }
        self.clock_us += u64::from(elapsed_us) * u64::from(self.prefs.rate);
        if self.clock_us >= self.duration_us {
            self.lap = self
                .lap
                .saturating_add((self.clock_us / self.duration_us) as u32);
            self.clock_us %= self.duration_us;
            self.at = 0;
        }
        // Avoid converting the whole lap to an f32 accumulator. Long trips
        // retain microsecond precision even near the last station.
        let road = self.cities[self.selected].road;
        if elapsed_us > 500_000 {
            self.at = road
                .partition_point(|s| (s.arrival * 1_000_000.) as u64 <= self.clock_us)
                .saturating_sub(1);
        } else {
            while self.at + 1 < road.len()
                && (road[self.at + 1].arrival * 1_000_000.) as u64 <= self.clock_us
            {
                self.at += 1;
            }
        }
    }

    pub fn frame(&self) -> Frame<'a> {
        let city = &self.cities[self.selected];
        let at = self.at;
        let current = city.road[at];
        let next = city.sample(at as i32 + 1);
        let stop_index = City::next(city.stops, at);
        let stop = city.stops[stop_index];
        let turn = city.signs[City::next(city.signs, at)];
        let signal = city.lights[City::next(city.lights, at)];
        let elapsed = (self
            .clock_us
            .saturating_sub((current.arrival * 1_000_000.) as u64) as f32)
            * 0.000001;
        let at_light = at + 1 == signal.at as usize;
        let hold = if at_light { signal.value as f32 } else { 0. };
        let wait = (hold - elapsed).max(0.);
        let t = (elapsed - hold).max(0.);
        let v0 = current.cm_s as f32 * 0.01;
        let v1 = next.cm_s as f32 * 0.01;
        let accel = (v1 * v1 - v0 * v0) / (2. * city.step);
        let mps = (v0 + accel * t).max(0.);
        let part = ((v0 + mps) * 0.5 * t / city.step).clamp(0., 1.);
        let seconds = self.clock_us as f32 * 0.000001;
        let distance = (at as f32 + part) * city.step;
        let remaining = |e: Event| {
            let ahead = if e.at as usize > at {
                e.at as usize - at
            } else {
                e.at as usize + city.road.len() - at
            };
            (ahead as f32 - part) * city.step
        };
        // Both the car and the camera sample the route by distance. Pausing,
        // seeking or changing the playback rate preserves the same view.
        let (road_origin, forward) = city.curve(at, part);
        let approach = city.curve(at, part - 18. / city.step).1;
        Frame {
            city,
            city_index: self.selected,
            city_count: self.cities.len(),
            prefs: self.prefs,
            lap: self.lap,
            at,
            part,
            seconds,
            distance,
            position: current.point.lerp(next.point, part),
            road_origin,
            forward,
            approach,
            mps,
            accel,
            leg: if stop_index == 0 {
                city.stops.len() - 1
            } else {
                stop_index - 1
            },
            stop,
            turn,
            to_stop: remaining(stop),
            to_turn: remaining(turn),
            to_signal: remaining(signal),
            eta: city.road[stop.at as usize].arrival - seconds
                + if stop_index == 0 { city.duration } else { 0. },
            red: signal.value > 0 && (!at_light || wait > 0.),
            wait,
        }
    }
}
impl Frame<'_> {
    pub fn point(&self, metres: f32) -> Point {
        let t = self.part + metres / self.city.step;
        let offset = libm::floorf(t);
        let i = self.at as i32 + offset as i32;
        self.city
            .sample(i)
            .point
            .lerp(self.city.sample(i + 1).point, t - offset)
    }
    pub fn direction(&self, centre: f32, radius: f32) -> Point {
        self.point(centre + radius)
            .delta(self.point(centre - radius))
            .unit()
    }
    pub fn speed(&self) -> u32 {
        (self.mps * 3.6 + 0.5) as u32
    }
    pub fn braking(&self) -> bool {
        self.wait > 0. || self.accel < -0.35
    }
}
