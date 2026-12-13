use bytemuck::{Pod, Zeroable};
use core::{mem::size_of, str};

/// Columns and rows of 1,024 metre squares in the local metric grid.
pub const COLS: usize = 128;
pub const ROWS: usize = 64;
pub const TILE_M: f32 = 1024.0;

#[repr(C)]
#[derive(Clone, Copy, Debug, Default, Pod, Zeroable)]
pub struct Point {
    pub x: f32,
    pub y: f32,
}

impl Point {
    pub fn lerp(self, to: Self, t: f32) -> Self {
        Self {
            x: self.x + (to.x - self.x) * t,
            y: self.y + (to.y - self.y) * t,
        }
    }
    pub fn delta(self, origin: Self) -> Self {
        Self {
            x: self.x - origin.x,
            y: self.y - origin.y,
        }
    }
    pub fn cross(self, rhs: Self) -> f32 {
        self.x * rhs.y - self.y * rhs.x
    }
    pub fn dot(self, rhs: Self) -> f32 {
        self.x * rhs.x + self.y * rhs.y
    }
    /// Map coordinates have Y pointing south, so positive turns go right.
    pub fn angle_to(self, rhs: Self) -> f32 {
        libm::atan2f(self.cross(rhs), self.dot(rhs))
    }
    pub fn unit(self) -> Self {
        let norm = libm::sqrtf(self.x * self.x + self.y * self.y);
        if norm < 0.01 {
            Self { x: 0., y: -1. }
        } else {
            Self {
                x: self.x / norm,
                y: self.y / norm,
            }
        }
    }
}

#[repr(C)]
#[derive(Clone, Copy, Pod, Zeroable)]
pub struct Sample {
    pub point: Point,
    pub name: u16,
    pub limit: u8,
    pub flags: u8,
    pub district: u8,
    reserved: u8,
    pub cm_s: u16,
    pub arrival: f32,
}

#[repr(C)]
#[derive(Clone, Copy, Debug, Pod, Zeroable)]
pub struct Event {
    pub at: u32,
    pub value: u16,
    pub angle: i16,
}

#[repr(C)]
#[derive(Clone, Copy, Pod, Zeroable)]
struct Tile {
    geometry: u32,
    labels: u32,
}

#[repr(C)]
#[derive(Clone, Copy, Pod, Zeroable)]
pub struct Label {
    x: u16,
    y: u16,
    pub name: u16,
    pub angle: i8,
    pub kind: u8,
}
impl Label {
    pub fn point(self) -> Point {
        Point {
            x: 2. * self.x as f32,
            y: 2. * self.y as f32,
        }
    }
}

#[repr(C)]
#[derive(Clone, Copy, Pod, Zeroable)]
struct Span {
    offset: u32,
    count: u32,
}
impl Span {
    fn read<T: Pod>(self, bytes: &[u8]) -> Option<&[T]> {
        let n = (self.count as usize).checked_mul(size_of::<T>())?;
        let data = bytes.get(self.offset as usize..)?.get(..n)?;
        bytemuck::try_cast_slice(data).ok()
    }
}

#[repr(C)]
#[derive(Clone, Copy, Pod, Zeroable)]
struct Header {
    magic: [u8; 4],
    bytes: u32,
    step: f32,
    duration: f32,
    road: Span,
    stops: Span,
    signs: Span,
    lights: Span,
    tiles: Span,
    geometry: Span,
    labels: Span,
    names: Span,
    strings: Span,
}

#[derive(Clone, Copy)]
struct Names<'a> {
    offsets: &'a [u32],
    data: &'a [u8],
}
impl<'a> Names<'a> {
    fn get(self, index: usize) -> Option<&'a str> {
        let start = *self.offsets.get(index)? as usize;
        let end = self
            .offsets
            .get(index + 1)
            .map_or(self.data.len(), |&n| n as usize);
        let bytes = self.data.get(start..end)?.strip_suffix(&[0])?;
        str::from_utf8(bytes).ok()
    }
}

/// The native map payload is opaque. A host can cook each tile into its
/// own texture format without touching the samples, names or event table.
#[derive(Clone, Copy)]
pub struct City<'a> {
    pub title: &'a str,
    pub language: &'a str,
    pub step: f32,
    pub duration: f32,
    pub road: &'a [Sample],
    pub stops: &'a [Event],
    pub signs: &'a [Event],
    pub lights: &'a [Event],
    tiles: &'a [Tile],
    geometry: &'a [u8],
    labels: &'a [Label],
    names: [Names<'a>; 2],
}

impl<'a> City<'a> {
    /// SZC1 is a little-endian format. Both slices must start on word
    /// boundaries. Validate the directories once, before handing out views.
    pub fn open(
        title: &'a str,
        language: &'a str,
        data: &'a [u8],
        english: &'a [u8],
    ) -> Option<Self> {
        if cfg!(target_endian = "big") {
            return None;
        }
        let h: &Header = bytemuck::try_from_bytes(data.get(..size_of::<Header>())?).ok()?;
        if h.magic != *b"SZC1"
            || h.bytes as usize != data.len()
            || !(5.0..=7.0).contains(&h.step)
            || !h.duration.is_finite()
            || h.duration < 1.
            || h.road.count < 512
            || h.names.count == 0
            || h.names.count > 65535
            || h.tiles.count != (COLS * ROWS + 1) as u32
        {
            return None;
        }
        let local = Names {
            offsets: h.names.read(data)?,
            data: h.strings.read(data)?,
        };
        let translated = Names {
            offsets: Span {
                offset: 0,
                count: h.names.count,
            }
            .read(english)?,
            data: english,
        };
        let city = Self {
            title,
            language,
            step: h.step,
            duration: h.duration,
            road: h.road.read(data)?,
            stops: h.stops.read(data)?,
            signs: h.signs.read(data)?,
            lights: h.lights.read(data)?,
            tiles: h.tiles.read(data)?,
            geometry: h.geometry.read(data)?,
            labels: h.labels.read(data)?,
            names: [local, translated],
        };
        if !city.valid() {
            return None;
        }
        Some(city)
    }

    fn valid(&self) -> bool {
        let n = self.names[0].offsets.len();
        let id = |id: u16| (id as usize) < n;
        let mut previous = -1.;
        for s in self.road {
            if !id(s.name)
                || !id(s.district.into())
                || !(s.arrival > previous && s.arrival < self.duration)
                || !(0.0..COLS as f32 * TILE_M).contains(&s.point.x)
                || !(0.0..ROWS as f32 * TILE_M).contains(&s.point.y)
                || s.flags & 7 == 0
            {
                return false;
            }
            previous = s.arrival;
        }
        let event_list = |table: &[Event]| {
            !table.is_empty()
                && table.windows(2).all(|w| w[0].at < w[1].at)
                && (table[table.len() - 1].at as usize) < self.road.len()
        };
        self.names[0].offsets[0] == 0
            && self.names[1].offsets[0] as usize == n * 4
            && self.tiles[0].geometry == 0
            && self.tiles[0].labels == 0
            && self.road[0].arrival == 0.
            && self.stops.len() >= 2
            && self.stops[0].at == 0
            && event_list(self.stops)
            && event_list(self.signs)
            && event_list(self.lights)
            && self
                .lights
                .iter()
                .all(|e| e.at > 0 && (e.value == 0 || self.road[e.at as usize - 1].cm_s == 0))
            && self.stops.iter().chain(self.signs).all(|e| id(e.value))
            && self.labels.iter().all(|p| id(p.name))
            && self
                .tiles
                .windows(2)
                .all(|w| w[0].geometry <= w[1].geometry && w[0].labels <= w[1].labels)
            && self.tiles[COLS * ROWS].geometry as usize == self.geometry.len()
            && self.tiles[COLS * ROWS].labels as usize == self.labels.len()
            && (0..n).all(|i| {
                self.names.iter().all(|table| {
                    table
                        .get(i)
                        .is_some_and(|s| !s.is_empty() && !s.contains('\0'))
                })
            })
    }

    pub fn length(&self) -> f32 {
        self.road.len() as f32 * self.step
    }
    pub fn name(&self, id: u16, english: bool) -> &'a str {
        self.names[english as usize].get(id as usize).unwrap_or("")
    }
    pub fn tile(&self, id: usize) -> (&'a [u8], &'a [Label]) {
        if id >= COLS * ROWS {
            return (&[], &[]);
        }
        let (a, b) = (self.tiles[id], self.tiles[id + 1]);
        (
            &self.geometry[a.geometry as usize..b.geometry as usize],
            &self.labels[a.labels as usize..b.labels as usize],
        )
    }
    pub fn sample(&self, index: i32) -> Sample {
        self.road[index.rem_euclid(self.road.len() as i32) as usize]
    }
    pub fn next(events: &[Event], at: usize) -> usize {
        let idx = events.partition_point(|e| e.at as usize <= at);
        if idx == events.len() { 0 } else { idx }
    }
}
