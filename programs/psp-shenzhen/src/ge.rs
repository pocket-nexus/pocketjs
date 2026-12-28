//! Borrow the GU list between its clear and the first PocketJS draw. Static
//! indexed models are read in place. The GE pool owns dynamic primitives
//! through list retirement, including frames with a guest garbage collection.
use crate::scene::{Flat, Image, Stats, Vertex};
use glam::Mat4;
use pocket_psp_ge::FramePool;
use pocketjs_psp::{host, psp::sys};
use sys::{
    ClearBuffer, ClutPixelFormat, DepthFunc, GuPrimitive, GuState, MatrixMode, MipmapLevel,
    TextureColorComponent, TextureEffect, TextureFilter, TexturePixelFormat, VertexType,
};

const MAP_VERTEX: VertexType = VertexType::from_bits_truncate(
    VertexType::TEXTURE_32BITF.bits()
        | VertexType::COLOR_8888.bits()
        | VertexType::VERTEX_32BITF.bits()
        | VertexType::TRANSFORM_2D.bits(),
);
const WORLD_VERTEX: VertexType = VertexType::from_bits_truncate(
    VertexType::COLOR_8888.bits()
        | VertexType::VERTEX_32BITF.bits()
        | VertexType::TRANSFORM_3D.bits(),
);

unsafe fn set_matrix(mode: MatrixMode, matrix: Mat4) {
    let values: sys::ScePspFMatrix4 = core::mem::transmute(matrix.to_cols_array());
    sys::sceGuSetMatrix(mode, &values);
}

pub struct Gpu {
    pool: FramePool,
    pub stats: Stats,
}
impl Gpu {
    pub fn new() -> Self {
        Self {
            pool: FramePool::default(),
            stats: Stats::default(),
        }
    }
    pub fn begin(&mut self) {
        // Program::underlay runs after the host retired the previous list.
        unsafe {
            self.pool.reset();
        }
        self.stats = Stats::default();
    }
    pub fn clip(&self, x: i32, y: i32, right: i32, bottom: i32) {
        unsafe {
            sys::sceGuScissor(x, y, right, bottom);
        }
    }
    fn budget(&mut self, count: usize) {
        self.stats.vertices += count as u32;
        self.stats.batches += 1;
        if self.stats.batches > 512 || self.stats.vertices > 24_576 {
            unsafe {
                host::halt("Cruise: geometry budget");
            }
        }
    }
    pub fn begin_world(&self, projection: Mat4, view: Mat4) {
        unsafe {
            sys::sceGuDisable(GuState::Texture2D);
            sys::sceGuEnable(GuState::ClipPlanes);
            sys::sceGuDepthRange(65535, 0);
            sys::sceGuDepthFunc(DepthFunc::GreaterOrEqual);
            sys::sceGuDepthMask(0);
            sys::sceGuClearDepth(0);
            sys::sceGuClear(ClearBuffer::DEPTH_BUFFER_BIT);
            set_matrix(MatrixMode::Projection, projection);
            set_matrix(MatrixMode::View, view);
            set_matrix(MatrixMode::Model, Mat4::IDENTITY);
        }
    }
    pub fn terrain(&mut self, vertices: &[Vertex]) {
        self.budget(vertices.len());
        self.stats.triangles += vertices.len() as u32 / 3;
        let ptr = self.pool.upload(bytemuck::cast_slice(vertices));
        unsafe {
            sys::sceGuDrawArray(
                GuPrimitive::Triangles,
                WORLD_VERTEX,
                vertices.len() as i32,
                core::ptr::null(),
                ptr.cast(),
            );
        }
    }
    pub fn ribbon(&mut self, vertices: &[Flat], indices: &[u16]) {
        self.budget(vertices.len());
        let ptr = self.pool.upload(bytemuck::cast_slice(vertices));
        let index = self.pool.upload(bytemuck::cast_slice(indices));
        unsafe {
            sys::sceGuEnable(GuState::Blend);
            sys::sceGuDisable(GuState::Texture2D);
            sys::sceGuDrawArray(
                GuPrimitive::Triangles,
                MAP_VERTEX | VertexType::INDEX_16BIT,
                indices.len() as i32,
                index.cast(),
                ptr.cast(),
            );
        }
    }
    pub fn depth(&self) {
        unsafe {
            sys::sceGuDisable(GuState::Blend);
            sys::sceGuEnable(GuState::DepthTest);
        }
    }
    pub fn model(&mut self, matrix: Mat4, vertices: &'static [Vertex], indices: &'static [u16]) {
        self.budget(vertices.len());
        self.stats.triangles += indices.len() as u32 / 3;
        unsafe {
            set_matrix(MatrixMode::Model, matrix);
            sys::sceGuDrawArray(
                GuPrimitive::Triangles,
                WORLD_VERTEX | VertexType::INDEX_16BIT,
                indices.len() as i32,
                indices.as_ptr().cast(),
                vertices.as_ptr().cast(),
            );
        }
    }
    pub fn end_world(&self) {
        unsafe {
            sys::sceGuDisable(GuState::DepthTest);
            sys::sceGuDisable(GuState::ClipPlanes);
            sys::sceGuEnable(GuState::Blend);
        }
    }
    pub fn flat(&mut self, image: Image<'_>, vertices: &[Flat], rectangles: bool) {
        if vertices.is_empty() {
            return;
        }
        self.budget(vertices.len());
        let ptr = self.pool.upload(bytemuck::cast_slice(vertices));
        unsafe {
            let image = match image {
                Image::Solid => None,
                Image::Atlas(data) => {
                    Some((data, 512, 256, TexturePixelFormat::Psm5650, None, true))
                }
                Image::Tile(data, p) => {
                    Some((data, 256, 256, TexturePixelFormat::PsmT8, Some(p), true))
                }
                Image::Glyphs(data, p) => {
                    Some((data, 512, 512, TexturePixelFormat::PsmT8, Some(p), false))
                }
            };
            if let Some((data, w, h, format, palette, opaque)) = image {
                sys::sceGuEnable(GuState::Texture2D);
                if let Some(p) = palette {
                    sys::sceGuClutMode(ClutPixelFormat::Psm8888, 0, 255, 0);
                    sys::sceGuClutLoad(32, p.as_ptr().cast());
                }
                sys::sceGuTexMode(format, 0, 0, 1);
                sys::sceGuTexImage(MipmapLevel::None, w, h, w, data.as_ptr().cast());
                sys::sceGuTexFlush();
                if opaque {
                    sys::sceGuDisable(GuState::Blend);
                    sys::sceGuTexFunc(TextureEffect::Replace, TextureColorComponent::Rgba);
                    sys::sceGuTexFilter(TextureFilter::Linear, TextureFilter::Linear);
                } else {
                    sys::sceGuEnable(GuState::Blend);
                    sys::sceGuTexFunc(TextureEffect::Modulate, TextureColorComponent::Rgba);
                    sys::sceGuTexFilter(TextureFilter::Nearest, TextureFilter::Nearest);
                }
            } else {
                sys::sceGuEnable(GuState::Blend);
                sys::sceGuDisable(GuState::Texture2D);
            }
            sys::sceGuDrawArray(
                if rectangles {
                    GuPrimitive::Sprites
                } else {
                    GuPrimitive::Triangles
                },
                MAP_VERTEX,
                vertices.len() as i32,
                core::ptr::null(),
                ptr.cast(),
            );
        }
    }
    pub fn finish(&self) {
        let end = unsafe { sys::sceGuGetMemory(0) } as usize;
        if end.wrapping_sub(host::list_ptr() as usize) & 0x1fff_ffff >= 512 * 1024 {
            unsafe {
                host::halt("Cruise: GU list budget");
            }
        }
    }
}
