use alloc::vec::Vec;
use pocket_drivers::FontView;

/// Validated font storage plus the width the GPU needs. FontView itself keeps
/// its original field set so external struct literals remain valid.
#[derive(Clone, Copy)]
pub struct GlyphSource<'a> {
    pub(crate) font: FontView<'a>,
    pub(crate) slot: u8,
    pub(crate) texture_width: u32,
    pub(crate) stride: usize,
    pub(crate) height: u32,
}
impl<'a> GlyphSource<'a> {
    pub fn new(font: FontView<'a>, slot: u8, texture_width: u32) -> Option<Self> {
        let width = font.cell_w.checked_mul(font.raster_density as u32)?;
        let height = font.cell_h.checked_mul(font.raster_density as u32)?;
        if width == 0 || height == 0 || texture_width == 0 || texture_width > width {
            return None;
        }
        let stride = usize::try_from(width).ok()?;
        let bytes = stride
            .checked_mul(height as usize)?
            .checked_mul(font.glyph_count as usize)?;
        if font.bitmap.len() < bytes {
            return None;
        }
        Some(Self {
            font,
            slot,
            texture_width,
            stride,
            height,
        })
    }
    pub fn from_font(font: FontView<'a>, slot: u8) -> Option<Self> {
        let width = font.cell_w.checked_mul(font.raster_density as u32)?;
        Self::new(font, slot, width)
    }
    pub fn font(&self) -> FontView<'a> {
        self.font
    }
    pub fn slot(&self) -> u8 {
        self.slot
    }
    pub fn texture_width(&self) -> u32 {
        self.texture_width
    }
    pub fn glyph_rows(&self, gid: u16) -> Option<&'a [u8]> {
        if gid >= self.font.glyph_count {
            return None;
        }
        let len = self.stride.checked_mul(self.height as usize)?;
        let start = len.checked_mul(gid as usize)?;
        self.font.bitmap.get(start..start.checked_add(len)?)
    }
}

/// One guarded A8 page. Each cell has a transparent one-texel border so linear
/// sampling cannot bleed a neighboring glyph. The layout preserves the core's
/// existing transformed-text page and guarded-white-patch byte representation.
#[derive(Clone, Copy, Debug)]
pub struct GlyphPageLayout {
    page: u32,
    first: u32,
    count: u32,
    /// Cells before the first glyph's: 1 on a growing page, whose first cell
    /// is opaque, and 0 on every other page.
    reserved: u32,
    columns: u32,
    stride_x: u32,
    stride_y: u32,
    width: u32,
    height: u32,
}
impl GlyphPageLayout {
    pub fn new(font: FontView<'_>, gid: u16) -> Option<Self> {
        Self::with_limit(font, gid, pocket_spec::TEX_MAX_DIM)
    }
    pub fn with_limit(font: FontView<'_>, gid: u16, max_dimension: u32) -> Option<Self> {
        let source = GlyphSource::from_font(font, 0)?;
        if gid >= font.glyph_count {
            return None;
        }
        let stride_x = u32::try_from(source.stride).ok()?.checked_add(2)?;
        let stride_y = source.height.checked_add(2)?;
        let columns = max_dimension / stride_x;
        let rows = max_dimension / stride_y;
        if columns == 0 || rows == 0 {
            return None;
        }
        let capacity = columns.checked_mul(rows)?;
        let page = gid as u32 / capacity;
        let first = page.checked_mul(capacity)?;
        let count = (font.glyph_count as u32 - first).min(capacity);
        let width = columns
            .min(count)
            .checked_mul(stride_x)?
            .checked_next_power_of_two()?;
        let height = count
            .div_ceil(columns)
            .checked_mul(stride_y)?
            .checked_next_power_of_two()?;
        if width > max_dimension || height > max_dimension {
            return None;
        }
        Some(Self {
            page,
            first,
            count,
            reserved: 0,
            columns,
            stride_x,
            stride_y,
            width,
            height,
        })
    }
    /// A page of a face whose cells are only appended (a system font's,
    /// `SYSTEM_FONT_SLOT` and up). A glyph has the same texels for as long as
    /// the page has its height, so a texture of this page takes the cells it
    /// lacks from [`expand_cells`](Self::expand_cells). The page is as wide as
    /// `max_dimension` allows and its height doubles as the face grows. The
    /// first cell is opaque, for solid fills.
    pub fn growing(font: FontView<'_>, gid: u16, max_dimension: u32) -> Option<Self> {
        let source = GlyphSource::from_font(font, 0)?;
        if gid >= font.glyph_count || max_dimension == 0 {
            return None;
        }
        let limit = 1 << max_dimension.ilog2();
        let stride_x = u32::try_from(source.stride).ok()?.checked_add(2)?;
        let stride_y = source.height.checked_add(2)?;
        let columns = limit / stride_x;
        let cells = columns.checked_mul(limit / stride_y)?;
        let capacity = cells.checked_sub(1).filter(|&capacity| capacity > 0)?;
        let page = gid as u32 / capacity;
        let first = page.checked_mul(capacity)?;
        let count = (font.glyph_count as u32 - first).min(capacity);
        let height = (count + 1)
            .div_ceil(columns)
            .checked_mul(stride_y)?
            .checked_next_power_of_two()?;
        Some(Self {
            page,
            first,
            count,
            reserved: 1,
            columns,
            stride_x,
            stride_y,
            width: limit,
            height,
        })
    }
    pub fn page(&self) -> u32 {
        self.page
    }
    pub fn first(&self) -> u32 {
        self.first
    }
    pub fn count(&self) -> u32 {
        self.count
    }
    pub fn width(&self) -> u32 {
        self.width
    }
    pub fn height(&self) -> u32 {
        self.height
    }
    pub fn coverage_bytes(&self) -> usize {
        self.width as usize * self.height as usize
    }
    pub fn sampler(&self, handle: u32) -> GlyphSampler {
        GlyphSampler {
            handle,
            first: self.first,
            end: self.first + self.count,
            reserved: self.reserved,
            columns: self.columns,
            stride_x: self.stride_x,
            stride_y: self.stride_y,
            width: self.width,
            height: self.height,
        }
    }
    /// Write the full page and its transparent padding. Returns false without
    /// writing when the caller's font dimensions or output capacity differ.
    pub fn expand_a8(&self, font: FontView<'_>, output: &mut [u8]) -> bool {
        let Some(source) = GlyphSource::from_font(font, 0) else {
            return false;
        };
        if source.stride + 2 != self.stride_x as usize
            || source.height + 2 != self.stride_y
            || self.first + self.count > font.glyph_count as u32
            || output.len() < self.coverage_bytes()
        {
            return false;
        }
        let bytes = &mut output[..self.coverage_bytes()];
        bytes.fill(0);
        if self.reserved > 0 {
            for y in 1..self.stride_y - 1 {
                let start = (y * self.width + 1) as usize;
                bytes[start..start + source.stride].fill(255);
            }
        }
        for n in 0..self.count {
            let cell = n + self.reserved;
            let x = cell % self.columns * self.stride_x;
            let y = cell / self.columns * self.stride_y;
            let start = y as usize * self.width as usize + x as usize;
            self.write_cell(&source, n, &mut bytes[start..], self.width as usize);
        }
        if self.reserved > 0 {
            return true;
        }
        let used_rows = self.count.div_ceil(self.columns) * self.stride_y;
        if self.height >= used_rows + 6 && self.width >= 6 {
            for y in used_rows + 2..used_rows + 6 {
                let start = (y * self.width + 2) as usize;
                bytes[start..start + 4].fill(255);
            }
        } else if !self.count.is_multiple_of(self.columns)
            && self.stride_x >= 8
            && self.stride_y >= 8
        {
            let x = self.count % self.columns * self.stride_x + 2;
            let y = self.count / self.columns * self.stride_y + 2;
            if x + 4 <= self.width && y + 4 <= self.height {
                for row in y..y + 4 {
                    let start = (row * self.width + x) as usize;
                    bytes[start..start + 4].fill(255);
                }
            }
        }
        true
    }
    /// The `n`th glyph's coverage inside its cell's border; `output` starts at
    /// the cell's first texel.
    fn write_cell(&self, source: &GlyphSource<'_>, n: u32, output: &mut [u8], pitch: usize) {
        let rows = source.glyph_rows((self.first + n) as u16).unwrap();
        for (row, coverage) in rows.chunks_exact(source.stride).enumerate() {
            let to = (row + 1) * pitch + 1;
            output[to..to + source.stride].copy_from_slice(coverage);
        }
    }
    /// The opaque cell's centre on a growing page, or `None` where the cell
    /// has no room for linear sampling around it.
    pub fn white_uv(&self) -> Option<[f32; 2]> {
        (self.reserved > 0 && self.stride_x >= 6 && self.stride_y >= 6).then(|| {
            [
                self.stride_x as f32 / 2.0 / self.width as f32,
                self.stride_y as f32 / 2.0 / self.height as f32,
            ]
        })
    }
    /// The page's glyphs from its `from`th up to at most the end of their row
    /// of cells, with their borders: writes tightly packed A8 to `output`,
    /// which it resizes, and returns the texels' place in the page and the
    /// first glyph it left out. `None` when the page has no such glyph or the
    /// font is not the layout's.
    pub fn expand_cells(
        &self,
        font: FontView<'_>,
        from: u32,
        output: &mut Vec<u8>,
    ) -> Option<([u32; 4], u32)> {
        let source = GlyphSource::from_font(font, 0)?;
        if from >= self.count
            || source.stride + 2 != self.stride_x as usize
            || source.height + 2 != self.stride_y
            || self.first + self.count > font.glyph_count as u32
        {
            return None;
        }
        let cell = from + self.reserved;
        let column = cell % self.columns;
        let glyphs = (self.columns - column).min(self.count - from);
        let width = glyphs * self.stride_x;
        output.clear();
        output.resize(width as usize * self.stride_y as usize, 0);
        for n in 0..glyphs {
            let start = (n * self.stride_x) as usize;
            self.write_cell(&source, from + n, &mut output[start..], width as usize);
        }
        Some((
            [
                column * self.stride_x,
                cell / self.columns * self.stride_y,
                width,
                self.stride_y,
            ],
            from + glyphs,
        ))
    }
}

#[derive(Clone, Copy, Debug)]
pub struct GlyphSampler {
    pub handle: u32,
    first: u32,
    end: u32,
    reserved: u32,
    columns: u32,
    stride_x: u32,
    stride_y: u32,
    width: u32,
    height: u32,
}
impl GlyphSampler {
    pub fn contains(&self, gid: u16) -> bool {
        gid as u32 >= self.first && (gid as u32) < self.end
    }
    pub fn uv(&self, gid: u16) -> [f32; 4] {
        assert!(self.contains(gid), "glyph does not belong to this page");
        let n = gid as u32 - self.first + self.reserved;
        let x = n % self.columns * self.stride_x + 1;
        let y = n / self.columns * self.stride_y + 1;
        [
            x as f32 / self.width as f32,
            y as f32 / self.height as f32,
            (x + self.stride_x - 2) as f32 / self.width as f32,
            (y + self.stride_y - 2) as f32 / self.height as f32,
        ]
    }
}
