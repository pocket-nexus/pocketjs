//! Texture registration and coverage classification, cached by texture
//! revision.
//!
//! A texture reaches hardware through a registration: its native copy from
//! the `.epic` table, matched by source digest, or its portable bytes when
//! the executor reads them. Native copies belong to the program and outlive
//! the renderer. Portable registrations read the core's storage, so a frame
//! that uses one completes before `render` returns, and a moved storage
//! address registers again.

use alloc::vec::Vec;

use pocket_drivers::{RenderResources, TexView};
use pocket_render::tex_cache::{CacheError, TextureCache, TextureKey};
use pocket_spec as spec;

use crate::executor::{ExecError, Executor, NativeFormat, TextureFormat, TextureSource};
use crate::mask::pack_alpha;
use crate::native::{source_digest, NativeTable};

/// Textures without a hardware source, and coverage classes, remembered.
const MEMO_ENTRIES: usize = 64;

/// Texels per axis of the largest coverage texture with a packed copy, and
/// the bytes all copies may take. The core keeps textures in PSRAM, four
/// bytes to a coverage value.
const PACKED_EXTENT: u32 = 64;
const PACKED_BYTES: usize = 16 * 1024;

#[derive(Clone, Copy)]
struct Registered {
    id: u32,
    /// The core storage a portable registration reads.
    portable: Option<usize>,
    /// Every texel of the core's texture is opaque, whatever the native copy
    /// holds: the CPU may draw either.
    opaque: bool,
    mirror_y: bool,
    strip_width: u32,
}

/// A texture commands may reference.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct Resolved {
    pub id: u32,
    pub portable: bool,
    /// Blits may mirror it vertically.
    pub mirror_y: bool,
    /// The width of the registered copy, which holds the texture cut into
    /// pieces this wide, one below the other.
    pub strip_width: u32,
}

/// Whether a texture carries only coverage.
struct CoverageClass {
    key: TextureKey,
    only: bool,
    /// The alpha of every texel, empty without a copy.
    packed: Vec<u8>,
    /// The submission that last read the copy.
    used: u64,
}

pub(crate) struct Textures {
    native: Option<NativeTable<'static>>,
    cache: TextureCache<Registered>,
    missing: Vec<TextureKey>,
    coverage: Vec<CoverageClass>,
    released: Vec<u32>,
}

impl Textures {
    pub fn new(native: Option<NativeTable<'static>>, max_textures: usize) -> Self {
        Self {
            native,
            cache: TextureCache::new(max_textures, usize::MAX),
            missing: Vec::new(),
            coverage: Vec::new(),
            released: Vec::new(),
        }
    }

    /// The registration commands of `submission` use for `handle`,
    /// registering it on first use. `Ok(None)` keeps the texture on the CPU.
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
            if entry.portable.is_none_or(|address| address == storage) {
                self.cache.retain(key, submission);
                return Ok(Some(Resolved {
                    id: entry.id,
                    portable: entry.portable.is_some(),
                    mirror_y: entry.mirror_y,
                    strip_width: entry.strip_width,
                }));
            }
            self.cache.invalidate(key);
        }
        if self.missing.contains(&key) {
            return Ok(None);
        }
        let native = self
            .native
            .as_ref()
            .and_then(|table| source_digest(view).and_then(|digest| table.find(digest)));
        let source = match native {
            Some(native) => TextureSource {
                format: TextureFormat::Native(native.format),
                width: native.width,
                height: native.height,
                pixels: native.pixels,
                palette: native.palette,
            },
            None if executor.caps().portable_textures && portable_layout(view) => TextureSource {
                format: TextureFormat::Portable(view.format),
                width: view.w,
                height: view.h,
                pixels: view.pixels,
                palette: view.palette,
            },
            None => {
                remember(&mut self.missing, key);
                return Ok(None);
            }
        };
        let portable = native.is_none().then_some(storage);
        let mirror_y = native.is_none_or(|native| native.format != NativeFormat::Ezip);
        let strip_width = source.width;
        let bytes = source.pixels.len() + source.palette.map_or(0, <[u8]>::len);
        let Self {
            cache, released, ..
        } = self;
        let result = cache
            .get_or_upload(
                key,
                bytes,
                Some(submission),
                // SAFETY: native copies outlive the renderer; a frame that
                // references a portable registration completes before
                // `render` returns, while the core storage is borrowed.
                || {
                    unsafe { executor.register_texture(&source) }.map(|id| Registered {
                        id,
                        portable,
                        opaque: native
                            .map_or_else(|| every_texel_opaque(view), |native| native.opaque),
                        mirror_y,
                        strip_width,
                    })
                },
                |entry: Registered| released.push(entry.id),
            )
            .map(|entry| entry.id);
        let result = match result {
            Ok(id) => Ok(Some(Resolved {
                id,
                portable: portable.is_some(),
                mirror_y,
                strip_width,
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

    /// Drop the references of a submission whose commands completed.
    pub fn retire<E: Executor>(&mut self, executor: &mut E, submission: u64) {
        let Self {
            cache, released, ..
        } = self;
        cache.retire(submission, |entry| released.push(entry.id));
        self.release_pending(executor);
    }

    /// Release every registration. Call only with no submission in flight.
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

    /// Whether every texel of `handle` is opaque. A texture whose format has
    /// alpha is known to be from its registration on.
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

    /// True when every texel is white RGB or, under nearest sampling, fully
    /// transparent: the texture carries only coverage and blends as an A8
    /// mask tinted by the modulate color.
    pub fn coverage_only(&mut self, res: &dyn RenderResources, handle: i32) -> bool {
        let Some(view) = res.texture(handle) else {
            return false;
        };
        let Some(revision) = res.texture_revision(handle) else {
            return classify(&view);
        };
        let key = TextureKey { handle, revision };
        if let Some(class) = self.coverage.iter().find(|class| class.key == key) {
            return class.only;
        }
        let only = classify(&view);
        // A handle keeps one revision: an older one is gone from the core.
        self.coverage.retain(|class| class.key.handle != handle);
        if self.coverage.len() == MEMO_ENTRIES {
            self.coverage.remove(0);
        }
        self.coverage.push(CoverageClass {
            key,
            only,
            packed: Vec::new(),
            used: 0,
        });
        only
    }

    /// Keep a packed copy of a coverage texture's alpha for
    /// [`Self::packed`], valid until the next texture is classified. `None`
    /// for a large texture and while the copies of this submission fill the
    /// budget.
    pub fn pack(
        &mut self,
        res: &dyn RenderResources,
        handle: i32,
        view: &TexView<'_>,
        submission: u64,
    ) -> Option<usize> {
        if view.w > PACKED_EXTENT || view.h > PACKED_EXTENT {
            return None;
        }
        let revision = res.texture_revision(handle)?;
        let key = TextureKey { handle, revision };
        let index = self.coverage.iter().position(|class| class.key == key)?;
        if self.coverage[index].packed.is_empty() {
            let bytes = (view.w * view.h) as usize;
            let mut total: usize = self.coverage.iter().map(|class| class.packed.len()).sum();
            for class in &mut self.coverage {
                if total + bytes <= PACKED_BYTES {
                    break;
                }
                if class.used != submission {
                    total -= class.packed.len();
                    class.packed = Vec::new();
                }
            }
            let packed = &mut self.coverage[index].packed;
            if total + bytes > PACKED_BYTES || packed.try_reserve_exact(bytes).is_err() {
                return None;
            }
            pack_alpha(view, packed);
        }
        self.coverage[index].used = submission;
        Some(index)
    }

    /// The alpha of every texel, one byte each.
    pub fn packed(&self, copy: usize) -> &[u8] {
        &self.coverage[copy].packed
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

/// Whether the CPU draws every texel of `view` opaque.
fn every_texel_opaque(view: &TexView<'_>) -> bool {
    let count = view.w as usize * view.h as usize;
    let opaque = |texels: &[u8]| texels.as_chunks::<4>().0.iter().all(|t| t[3] == 255);
    match view.format {
        spec::tex_format::BGR565 | spec::tex_format::RGB565 => true,
        spec::tex_format::RGBA8 => view.pixels.get(..count * 4).is_some_and(opaque),
        spec::tex_format::ABGR4444 => view
            .pixels
            .get(..count * 2)
            .is_some_and(|pixels| pixels.as_chunks::<2>().0.iter().all(|t| t[1] >> 4 == 15)),
        spec::tex_format::INDEXED8 => view
            .palette
            .is_some_and(|palette| palette.get(..1024).is_some_and(opaque)),
        _ => false,
    }
}

fn classify(view: &TexView<'_>) -> bool {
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
            // A palette of white entries makes every pixel white without a
            // pixel scan.
            (0..256).all(entry)
                || view
                    .pixels
                    .get(..count)
                    .is_some_and(|pixels| pixels.iter().all(|&index| entry(index as usize)))
        }
        _ => false,
    }
}
