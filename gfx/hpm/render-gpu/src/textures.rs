//! Texture registration cache and coverage/opacity classification.

use alloc::vec::Vec;

use pocket_drivers::{RenderResources, TexView};
use pocket_render::tex_cache::{CacheError, TextureCache, TextureKey};
use pocket_spec as spec;

use crate::executor::{ExecError, Executor, TextureSource};

const MEMO_ENTRIES: usize = 64;

#[derive(Clone, Copy)]
struct Registered {
    id: u32,
    /// Borrowed core storage address when `!caps.owned_textures`.
    borrowed: Option<usize>,
    opaque: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct Resolved {
    pub id: u32,
    pub borrowed: bool,
}

pub(crate) struct Textures {
    cache: TextureCache<Registered>,
    missing: Vec<TextureKey>,
    coverage: Vec<(TextureKey, bool)>,
    released: Vec<u32>,
}

impl Textures {
    pub fn new(max_textures: usize) -> Self {
        Self {
            cache: TextureCache::new(max_textures, usize::MAX),
            missing: Vec::new(),
            coverage: Vec::new(),
            released: Vec::new(),
        }
    }

    pub fn resolve<E: Executor>(
        &mut self,
        executor: &mut E,
        res: &dyn RenderResources,
        handle: i32,
        view: &TexView<'_>,
        submission: u64,
    ) -> Result<Option<Resolved>, ExecError> {
        let Some(revision) = res.texture_revision(handle) else {
            return Ok(None);
        };
        let key = TextureKey { handle, revision };
        let storage = view.pixels.as_ptr() as usize;
        if let Some(entry) = self.cache.get(key).copied() {
            if entry.borrowed.is_none_or(|address| address == storage) {
                self.cache.retain(key, submission);
                return Ok(Some(Resolved {
                    id: entry.id,
                    borrowed: entry.borrowed.is_some(),
                }));
            }
            self.cache.invalidate(key);
        }
        if self.missing.contains(&key) {
            return Ok(None);
        }
        let caps = executor.caps();
        if !caps.portable_textures || !portable_layout(view) {
            remember(&mut self.missing, key);
            return Ok(None);
        }
        let source = TextureSource {
            format: view.format,
            width: view.w,
            height: view.h,
            pixels: view.pixels,
            palette: view.palette,
        };
        let borrowed = (!caps.owned_textures).then_some(storage);
        let opaque = is_opaque_texture(view);
        let bytes = source.pixels.len() + source.palette.map_or(0, <[u8]>::len);
        let Self {
            cache, released, ..
        } = self;
        let result = cache
            .get_or_upload(
                key,
                bytes,
                Some(submission),
                || {
                    unsafe { executor.register_texture(&source) }.map(|id| Registered {
                        id,
                        borrowed,
                        opaque,
                    })
                },
                |entry: Registered| released.push(entry.id),
            )
            .map(|entry| entry.id);
        let result = match result {
            Ok(id) => Ok(Some(Resolved {
                id,
                borrowed: borrowed.is_some(),
            })),
            Err(CacheError::Upload(ExecError::Unsupported)) => {
                remember(&mut self.missing, key);
                Ok(None)
            }
            Err(CacheError::Upload(ExecError::Failed)) => Err(ExecError::Failed),
            Err(CacheError::Capacity) => Ok(None),
        };
        self.release_pending(executor);
        result
    }

    pub fn retire<E: Executor>(&mut self, executor: &mut E, submission: u64) {
        let Self {
            cache, released, ..
        } = self;
        cache.retire(submission, |entry| released.push(entry.id));
        self.release_pending(executor);
    }

    pub fn clear<E: Executor>(&mut self, executor: &mut E) {
        let Self {
            cache, released, ..
        } = self;
        cache.invalidate_all();
        cache.collect(|entry| released.push(entry.id));
        self.release_pending(executor);
        self.missing.clear();
        self.coverage.clear();
    }

    pub fn opaque(&self, res: &dyn RenderResources, handle: i32) -> bool {
        res.texture(handle).is_some_and(|view| {
            matches!(
                view.format,
                spec::tex_format::BGR565 | spec::tex_format::RGB565
            )
        }) || res.texture_revision(handle).is_some_and(|revision| {
            self.cache
                .get(TextureKey { handle, revision })
                .is_some_and(|entry| entry.opaque)
        })
    }

    pub fn coverage_only(&mut self, res: &dyn RenderResources, handle: i32) -> bool {
        let Some(view) = res.texture(handle) else {
            return false;
        };
        let Some(revision) = res.texture_revision(handle) else {
            return classify_coverage(&view);
        };
        let key = TextureKey { handle, revision };
        if let Some(&(_, class)) = self.coverage.iter().find(|(cached, _)| *cached == key) {
            return class;
        }
        let class = classify_coverage(&view);
        if self.coverage.len() == MEMO_ENTRIES {
            self.coverage.remove(0);
        }
        self.coverage.push((key, class));
        class
    }

    fn release_pending<E: Executor>(&mut self, executor: &mut E) {
        for id in self.released.drain(..) {
            executor.release_texture(id);
        }
    }
}

fn remember(memo: &mut Vec<TextureKey>, key: TextureKey) {
    if memo.len() == MEMO_ENTRIES {
        memo.remove(0);
    }
    memo.push(key);
}

fn portable_layout(view: &TexView<'_>) -> bool {
    match view.format {
        spec::tex_format::BGR565
        | spec::tex_format::RGB565
        | spec::tex_format::ABGR4444
        | spec::tex_format::RGBA8 => true,
        spec::tex_format::INDEXED8 => view.palette.is_some(),
        _ => false,
    }
}

fn is_opaque_texture(view: &TexView<'_>) -> bool {
    let count = view.w as usize * view.h as usize;
    match view.format {
        spec::tex_format::BGR565 | spec::tex_format::RGB565 => true,
        spec::tex_format::RGBA8 => view
            .pixels
            .get(..count * 4)
            .is_some_and(|pixels| pixels.as_chunks::<4>().0.iter().all(|p| p[3] == 255)),
        spec::tex_format::ABGR4444 => view.pixels.get(..count * 2).is_some_and(|pixels| {
            pixels
                .as_chunks::<2>()
                .0
                .iter()
                .all(|p| u16::from_le_bytes([p[0], p[1]]) >> 12 == 0xf)
        }),
        spec::tex_format::INDEXED8 => view.palette.is_some_and(|palette| {
            view.pixels
                .get(..count)
                .is_some_and(|pixels| pixels.iter().all(|&i| palette[i as usize * 4 + 3] == 255))
        }),
        _ => false,
    }
}

fn classify_coverage(view: &TexView<'_>) -> bool {
    let count = view.w as usize * view.h as usize;
    let white_or_clear =
        |r: u8, g: u8, b: u8, a: u8| (r == 255 && g == 255 && b == 255) || (!view.linear && a == 0);
    match view.format {
        spec::tex_format::RGBA8 => view.pixels.get(..count * 4).is_some_and(|pixels| {
            pixels
                .as_chunks::<4>()
                .0
                .iter()
                .all(|p| white_or_clear(p[0], p[1], p[2], p[3]))
        }),
        spec::tex_format::ABGR4444 => view.pixels.get(..count * 2).is_some_and(|pixels| {
            pixels.as_chunks::<2>().0.iter().all(|p| {
                let pixel = u16::from_le_bytes([p[0], p[1]]);
                pixel & 0x0fff == 0x0fff || (!view.linear && pixel >> 12 == 0)
            })
        }),
        spec::tex_format::INDEXED8 => {
            let Some(palette) = view.palette else {
                return false;
            };
            let entry = |index: usize| {
                let p = &palette[index * 4..index * 4 + 4];
                white_or_clear(p[0], p[1], p[2], p[3])
            };
            (0..256).all(entry)
                || view
                    .pixels
                    .get(..count)
                    .is_some_and(|pixels| pixels.iter().all(|&index| entry(index as usize)))
        }
        _ => false,
    }
}
