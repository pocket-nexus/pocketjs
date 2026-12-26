//! Execute the native PSP command producer with a strict host sink.
use crate::{
    assets::packs,
    scene::{Flat, Image, Scene, Stats, Vertex},
};
use glam::Mat4;
use pocket_cruise::{Command, Overlay, Session};
use std::collections::HashSet;

#[derive(Default)]
pub struct Gpu {
    pub stats: Stats,
    streams: HashSet<usize>,
    in_world: bool,
    z: bool,
}
fn aligned(bytes: &[u8], len: usize) {
    assert_eq!(bytes.len(), len);
    assert_eq!(bytes.as_ptr().align_offset(16), 0);
}
impl Gpu {
    pub fn new() -> Self {
        Self::default()
    }
    pub fn begin(&mut self) {
        self.stats = Stats::default();
    }
    pub fn clip(&self, x: i32, y: i32, r: i32, b: i32) {
        assert!(x >= 0 && y >= 0 && r <= 480 && b <= 272 && x < r && y < b);
    }
    pub fn begin_world(&mut self, p: Mat4, v: Mat4) {
        assert!(!self.in_world && p.is_finite() && v.is_finite() && p.z_axis.w == -1.);
        self.in_world = true;
    }
    fn budget(&mut self, n: usize) {
        self.stats.batches += 1;
        self.stats.vertices += n as u32;
        assert!(self.stats.vertices <= 24576 && self.stats.batches <= 512);
    }
    pub fn terrain(&mut self, v: &[Vertex]) {
        assert!(self.in_world && !self.z && v.len().is_multiple_of(3) && !v.is_empty());
        self.budget(v.len());
        self.stats.triangles += v.len() as u32 / 3;
        assert!(v.iter().all(|p| p.xyz.iter().all(|x| x.is_finite())));
    }
    pub fn ribbon(&mut self, v: &[Flat], indices: &[u16]) {
        assert!(
            !self.in_world
                && !indices.is_empty()
                && indices.len().is_multiple_of(3)
                && indices.len() < 65536
        );
        self.budget(v.len());
        assert!(v.iter().all(|p| p.xyz.iter().all(|x| x.abs() < 2048.)));
        assert!(indices.iter().all(|&i| (i as usize) < v.len()));
    }
    pub fn depth(&mut self) {
        self.z = true;
    }
    pub fn model(&mut self, m: Mat4, v: &'static [Vertex], ids: &'static [u16]) {
        self.budget(v.len());
        self.stats.triangles += ids.len() as u32 / 3;
        assert!(m.is_finite() && self.in_world && self.z);
        if self.streams.insert(v.as_ptr() as usize) {
            assert_eq!(v.as_ptr().align_offset(16), 0);
            assert_eq!(ids.as_ptr().align_offset(16), 0);
            assert!(
                !ids.is_empty()
                    && ids.len().is_multiple_of(3)
                    && ids.iter().all(|&i| (i as usize) < v.len())
            );
            assert!(v
                .iter()
                .all(|p| p.xyz.iter().all(|x| x.is_finite() && x.abs() < 5.)));
        }
    }
    pub fn end_world(&mut self) {
        assert!(self.z);
        self.in_world = false;
        self.z = false;
    }
    pub fn flat(&mut self, image: Image<'_>, vertices: &[Flat], rectangles: bool) {
        if vertices.is_empty() {
            return;
        }
        assert!(
            !self.in_world
                && vertices
                    .len()
                    .is_multiple_of(if rectangles { 2 } else { 3 })
        );
        self.budget(vertices.len());
        let (w, h) = match image {
            Image::Solid => (0., 0.),
            Image::Tile(t, p) => {
                aligned(t, 65536);
                aligned(p, 1024);
                (256., 256.)
            }
            Image::Atlas(t) => {
                aligned(t, 262144);
                (512., 256.)
            }
            Image::Glyphs(t, p) => {
                aligned(t, 262144);
                aligned(p, 1024);
                (512., 512.)
            }
        };
        assert!(vertices
            .iter()
            .all(|v| v.xyz.iter().all(|x| x.abs() < 2048.)
                && (0.0..=w).contains(&v.uv[0])
                && (0.0..=h).contains(&v.uv[1])));
    }
    pub fn finish(&self) {
        assert!(!self.in_world && self.stats.triangles > 0 && self.stats.cars > 0);
    }
}
pub fn run() {
    let cities: Vec<_> = packs().iter().map(|p| p.open()).collect();
    assert!(!cities.is_empty(), "Run make assets before the host sweep");
    let full = std::env::args().any(|a| a == "--sweep");
    let mut game = Session::new(&cities);
    let mut scene = Scene::new();
    let mut channel = Overlay::default();
    assert!(channel.open(b"pocket.overlay"));
    for (id, city) in cities.iter().enumerate() {
        let mut peak = Stats::default();
        let mut frames = 0;
        let mut loads = 0;
        for i in (0..city.road.len()).step_by(if full { 1 } else { 47 }) {
            game.seek(i);
            assert_eq!(game.frame().city_index, id);
            game.command(Command::Theme);
            game.command(Command::Camera);
            for _ in 0..2 {
                game.command(Command::Language);
                for view in 0..4 {
                    let f = game.frame();
                    assert_eq!(f.prefs.overview, view == 3);
                    let cur = scene.draw(&f);
                    frames += 1;
                    loads += cur.tiles;
                    peak.labels = peak.labels.max(cur.labels);
                    peak.cars = peak.cars.max(cur.cars);
                    peak.tiles = peak.tiles.max(cur.tiles);
                    peak.triangles = peak.triangles.max(cur.triangles);
                    peak.vertices = peak.vertices.max(cur.vertices);
                    peak.batches = peak.batches.max(cur.batches);
                    assert!(channel.poll(&f).is_some());
                    game.command(if view < 2 {
                        Command::Zoom
                    } else {
                        Command::Overview
                    });
                }
                game.command(Command::Zoom);
            }
        }
        println!(
            "{}: {frames} frames, {loads} tile replacements, peaks {peak:?}",
            city.title
        );
        game.command(Command::CityNext);
    }
    assert_eq!(game.frame().city_index, 0);
    scene.draw(&game.frame());
}
