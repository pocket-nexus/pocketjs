//! The same native command producer feeds the GE and the host bounds checker.
use crate::{assets::packs, ge::Gpu, map::Map, road::Road};
use bytemuck::{Pod, Zeroable};
use glam::Vec2;
use pocket_cruise::Frame;

pub const SPLIT: i32 = 194;
pub const BAR: i32 = 242;
pub const WIDTH: i32 = 480;
pub const MAP: i32 = WIDTH - SPLIT;

#[derive(Default, Clone, Copy, Debug)]
pub struct Stats {
    pub vertices: u32,
    pub batches: u32,
    pub tiles: u32,
    pub labels: u32,
    pub triangles: u32,
    pub cars: u32,
    #[cfg(all(target_os = "psp", feature = "verify"))]
    pub road_us: u32,
    #[cfg(all(target_os = "psp", feature = "verify"))]
    pub map_us: u32,
    pub stages: [u32; 6],
}
#[repr(C)]
#[derive(Copy, Clone, Pod, Zeroable, Debug)]
pub struct Vertex {
    pub color: u32,
    pub xyz: [f32; 3],
}
#[repr(C)]
#[derive(Copy, Clone, Pod, Zeroable, Debug)]
pub struct Flat {
    pub uv: [f32; 2],
    pub color: u32,
    pub xyz: [f32; 3],
}

#[derive(Clone, Copy)]
pub enum Image<'a> {
    Solid,
    Tile(&'a [u8], &'a [u8]),
    Atlas(&'a [u8]),
    Glyphs(&'a [u8], &'a [u8]),
}

pub fn color(rgb: u32) -> u32 {
    0xff000000 | (rgb & 0xff00) | ((rgb & 255) << 16) | ((rgb >> 16) & 255)
}

impl Flat {
    pub fn new(p: Vec2, uv: [f32; 2], color: u32) -> Self {
        Self {
            xyz: [p.x, p.y, 0.],
            uv,
            color,
        }
    }
    pub fn solid(p: Vec2, rgb: u32) -> Self {
        Self::new(p, [0.; 2], color(rgb))
    }
}

pub struct Scene {
    gpu: Gpu,
    map: Map,
    road: Road,
}
impl Scene {
    pub fn new() -> Self {
        Self {
            gpu: Gpu::new(),
            map: Map::new(),
            road: Road::new(),
        }
    }
    pub fn draw(&mut self, f: &Frame<'_>) -> Stats {
        let gpu = &mut self.gpu;
        gpu.begin();
        gpu.clip(0, 0, SPLIT, BAR);
        #[cfg(all(target_os = "psp", feature = "verify"))]
        let start = pocketjs_psp::host::now_us();
        self.road.draw(f, gpu);
        #[cfg(all(target_os = "psp", feature = "verify"))]
        let mid = pocketjs_psp::host::now_us();
        gpu.clip(SPLIT, 0, WIDTH, BAR);
        self.map.draw(f, &packs()[f.city_index], gpu);
        #[cfg(all(target_os = "psp", feature = "verify"))]
        {
            gpu.stats.road_us = (mid - start) as u32;
            gpu.stats.map_us = (pocketjs_psp::host::now_us() - mid) as u32;
        }
        gpu.finish();
        gpu.stats
    }
}

pub fn circle<const N: usize>() -> [Vec2; N] {
    core::array::from_fn(|i| {
        let (s, c) = libm::sincosf(core::f32::consts::TAU * i as f32 / N as f32);
        Vec2::new(c, s)
    })
}

pub fn stamp() -> u32 {
    #[cfg(all(target_os = "psp", feature = "verify"))]
    return pocketjs_psp::host::now_us() as u32;
    #[cfg(not(all(target_os = "psp", feature = "verify")))]
    0
}
