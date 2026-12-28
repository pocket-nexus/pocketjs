//! Bounded flat-buffer subtree DrawList cache with 1-frame stability gating,
//! in-place compaction, and shadowed-descendant reclamation.

use crate::{spec, tree::Tree};
use alloc::vec::Vec;

const MAX_ENTRIES: usize = 255;
const MAX_WORDS_PER_ENTRY: usize = 256;
const MAX_TOTAL_WORDS: usize = 4096;
const MAX_TOTAL_TEXTURES: usize = 512;
pub(crate) type Context = [u32; 13];

#[derive(Clone, Copy)]
pub(crate) struct SubtreeMark {
    descendants: usize,
    textures: usize,
    prev_tex_base: usize,
}

struct Entry {
    context: Context,
    version: u32,
    slot: u16,
    word_start: u16,
    word_len: u16,
    tex_start: u16,
    tex_len: u16,
}

#[inline]
fn grow_bounded<T>(vec: &mut Vec<T>, extra: usize, max_cap: usize) {
    let needed = vec.len() + extra;
    if needed > vec.capacity() {
        let target = vec.capacity().saturating_mul(2).max(needed).min(max_cap);
        vec.reserve_exact(target - vec.len());
    }
}

/// Non-zero 32-bit fingerprint of `(version, context)` for the 1-frame stability gate.
#[inline]
fn stability_key(version: u32, context: &Context) -> u32 {
    let mut h = version ^ 0x811c_9dc5;
    for &word in context {
        h = (h ^ word).wrapping_mul(0x0100_0193);
    }
    h ^= h >> 16;
    if h == 0 { 1 } else { h }
}

pub(crate) struct DrawCache {
    #[cfg(test)]
    pub bypass: bool,
    active: bool,
    stable_motion_paint: bool,
    paint_epoch: u32,
    system_epoch: u64,
    structure_revision: u64,
    blocked: Vec<u64>,
    seen_key: Vec<u32>,
    slot_entry: Vec<u8>,
    entries: Vec<Entry>,
    words: Vec<u32>,
    textures: Vec<i32>,
    live_entries: usize,
    live_words: usize,
    live_textures: usize,
    capture_depth: u16,
    tex_base: usize,
    tex_overflow: bool,
    /// Per-frame scratch of unique texture handles inside active subtrees,
    /// bounded to `MAX_TOTAL_TEXTURES` and cleared when `capture_depth == 0`.
    tex_scratch: Vec<i32>,
    /// Per-frame scratch of cached slots touched in the active subtree so a
    /// cached ancestor can unlink shadowed descendant entries.
    descendant_slots: Vec<u16>,
    #[cfg(test)]
    hits: u32,
}

impl DrawCache {
    pub const fn new() -> Self {
        Self {
            #[cfg(test)]
            bypass: false,
            active: false,
            stable_motion_paint: false,
            paint_epoch: 0,
            system_epoch: 0,
            structure_revision: 0,
            blocked: Vec::new(),
            seen_key: Vec::new(),
            slot_entry: Vec::new(),
            entries: Vec::new(),
            words: Vec::new(),
            textures: Vec::new(),
            live_entries: 0,
            live_words: 0,
            live_textures: 0,
            capture_depth: 0,
            tex_base: 0,
            tex_overflow: false,
            tex_scratch: Vec::new(),
            descendant_slots: Vec::new(),
            #[cfg(test)]
            hits: 0,
        }
    }

    #[inline]
    fn is_blocked(&self, slot: u32) -> bool {
        (self.blocked[(slot >> 6) as usize] & (1u64 << (slot & 63))) != 0
    }

    #[inline]
    fn set_blocked(&mut self, slot: u32) {
        self.blocked[(slot >> 6) as usize] |= 1u64 << (slot & 63);
    }

    #[inline]
    pub fn can_cache(&self, slot: u32) -> bool {
        self.active && !self.is_blocked(slot)
    }

    #[inline]
    pub fn begin_subtree(&mut self) -> SubtreeMark {
        let mark = SubtreeMark {
            descendants: self.descendant_slots.len(),
            textures: self.tex_scratch.len(),
            prev_tex_base: self.tex_base,
        };
        self.capture_depth += 1;
        self.tex_base = mark.textures;
        mark
    }

    #[inline]
    fn push_scratch_texture(&mut self, h: i32) {
        if self.capture_depth == 0 || self.tex_overflow {
            return;
        }
        if self.tex_scratch[self.tex_base..].contains(&h) {
            return;
        }
        if self.tex_scratch.len() >= MAX_TOTAL_TEXTURES {
            self.tex_overflow = true;
            return;
        }
        grow_bounded(&mut self.tex_scratch, 1, MAX_TOTAL_TEXTURES);
        self.tex_scratch.push(h);
    }

    #[inline]
    pub fn record_texture(&mut self, handle: u32) {
        self.push_scratch_texture(handle as i32);
    }

    #[cfg(test)]
    pub fn info(&self) -> (bool, usize, u32, usize) {
        (self.active, self.live_entries, self.hits, self.live_words)
    }

    fn unlink_slot(&mut self, slot: usize) {
        let idx = self.slot_entry[slot] as usize;
        if idx != 0 {
            self.slot_entry[slot] = 0;
            let entry = &self.entries[idx - 1];
            self.live_entries = self.live_entries.saturating_sub(1);
            self.live_words = self.live_words.saturating_sub(entry.word_len as usize);
            self.live_textures = self.live_textures.saturating_sub(entry.tex_len as usize);
        }
    }

    /// Reclaim dead entries sitting at the tail of the flat buffers in O(1).
    fn pop_dead_tail(&mut self) {
        while let Some(last) = self.entries.last() {
            if self.slot_entry[last.slot as usize] as usize == self.entries.len() {
                break;
            }
            let dead = self.entries.pop().unwrap();
            self.words.truncate(dead.word_start as usize);
            self.textures.truncate(dead.tex_start as usize);
        }
    }

    /// Compact live entries and their command/texture slices in place with zero allocations.
    fn compact(&mut self) {
        let mut new_e = 0usize;
        let mut new_w = 0usize;
        let mut new_t = 0usize;
        for old_idx in 0..self.entries.len() {
            let slot = self.entries[old_idx].slot as usize;
            if self.slot_entry[slot] as usize != old_idx + 1 {
                continue;
            }
            let ws = self.entries[old_idx].word_start as usize;
            let wl = self.entries[old_idx].word_len as usize;
            let ts = self.entries[old_idx].tex_start as usize;
            let tl = self.entries[old_idx].tex_len as usize;
            if ws != new_w && wl > 0 {
                self.words.copy_within(ws..ws + wl, new_w);
            }
            if ts != new_t && tl > 0 {
                self.textures.copy_within(ts..ts + tl, new_t);
            }
            let entry = Entry {
                context: self.entries[old_idx].context,
                version: self.entries[old_idx].version,
                slot: self.entries[old_idx].slot,
                word_start: new_w as u16,
                word_len: wl as u16,
                tex_start: new_t as u16,
                tex_len: tl as u16,
            };
            self.entries[new_e] = entry;
            self.slot_entry[slot] = (new_e + 1) as u8;
            new_e += 1;
            new_w += wl;
            new_t += tl;
        }
        self.entries.truncate(new_e);
        self.words.truncate(new_w);
        self.textures.truncate(new_t);
        self.live_entries = new_e;
        self.live_words = new_w;
        self.live_textures = new_t;
    }

    fn make_room(&mut self, need_words: usize, need_textures: usize) -> bool {
        if self.entries.len() < MAX_ENTRIES
            && self.words.len() + need_words <= MAX_TOTAL_WORDS
            && self.textures.len() + need_textures <= MAX_TOTAL_TEXTURES
        {
            return true;
        }
        if self.entries.len() > self.live_entries
            || self.words.len() > self.live_words
            || self.textures.len() > self.live_textures
        {
            self.compact();
        }
        if self.entries.len() < MAX_ENTRIES
            && self.words.len() + need_words <= MAX_TOTAL_WORDS
            && self.textures.len() + need_textures <= MAX_TOTAL_TEXTURES
        {
            return true;
        }
        // Evict oldest live entries until the incoming entry fits, then compact once.
        let mut cursor = 0usize;
        while cursor < self.entries.len()
            && (self.live_entries >= MAX_ENTRIES
                || self.live_words + need_words > MAX_TOTAL_WORDS
                || self.live_textures + need_textures > MAX_TOTAL_TEXTURES)
        {
            let slot = self.entries[cursor].slot as usize;
            if self.slot_entry[slot] as usize == cursor + 1 {
                self.unlink_slot(slot);
            }
            cursor += 1;
        }
        self.compact();
        self.entries.len() < MAX_ENTRIES
            && self.words.len() + need_words <= MAX_TOTAL_WORDS
            && self.textures.len() + need_textures <= MAX_TOTAL_TEXTURES
    }

    fn release(&mut self) {
        self.active = false;
        self.paint_epoch = 0;
        self.system_epoch = 0;
        self.structure_revision = 0;
        self.blocked = Vec::new();
        self.seen_key = Vec::new();
        self.slot_entry = Vec::new();
        self.entries = Vec::new();
        self.words = Vec::new();
        self.textures = Vec::new();
        self.tex_scratch = Vec::new();
        self.descendant_slots = Vec::new();
        self.capture_depth = 0;
        self.tex_base = 0;
        self.tex_overflow = false;
        self.live_entries = 0;
        self.live_words = 0;
        self.live_textures = 0;
    }

    pub fn invalidate(&mut self) {
        self.seen_key.fill(0);
        self.slot_entry.fill(0);
        self.entries.clear();
        self.words.clear();
        self.textures.clear();
        self.live_entries = 0;
        self.live_words = 0;
        self.live_textures = 0;
    }

    pub fn prepare(
        &mut self,
        tree: &Tree,
        allowed: bool,
        stable_motion_paint: bool,
        system_epoch: u64,
    ) {
        #[cfg(test)]
        if self.bypass {
            self.active = false;
            return;
        }
        // Full-walk oracle mode bypasses caching without dropping warm entries
        // so differential tests compare cached draws against an uncached walk.
        if tree.walk_all {
            self.active = false;
            return;
        }
        if !allowed || tree.slots.len() > u16::MAX as usize {
            self.release();
            return;
        }
        if self.paint_epoch != tree.paint_epoch
            || self.stable_motion_paint != stable_motion_paint
            || self.system_epoch != system_epoch
        {
            self.invalidate();
            self.paint_epoch = tree.paint_epoch;
            self.stable_motion_paint = stable_motion_paint;
            self.system_epoch = system_epoch;
        }
        self.active = true;
        self.capture_depth = 0;
        self.tex_base = 0;
        self.tex_overflow = false;
        self.tex_scratch.clear();
        self.descendant_slots.clear();
        if self.structure_revision == tree.structure_revision
            && self.slot_entry.len() == tree.slots.len()
        {
            return;
        }
        let n = tree.slots.len();
        self.blocked.resize(n.div_ceil(64), 0);
        self.blocked.fill(0);
        self.seen_key.resize(n, 0);
        self.slot_entry.resize(n, 0);
        for (slot, node) in tree.slots.iter().enumerate() {
            if !node.alive {
                self.seen_key[slot] = 0;
                self.unlink_slot(slot);
            } else {
                let idx = self.slot_entry[slot] as usize;
                if idx != 0 && self.entries[idx - 1].version != tree.paint_revision(slot as u32) {
                    self.seen_key[slot] = 0;
                    self.unlink_slot(slot);
                }
                if node.node_type > spec::NodeType::Text as u8 {
                    // Image and sprite content can change with texture updates or frame ticks.
                    let mut current = Some(slot as u32);
                    while let Some(index) = current {
                        if self.is_blocked(index) {
                            break;
                        }
                        self.set_blocked(index);
                        self.unlink_slot(index as usize);
                        current = tree.resolve(tree.slots[index as usize].parent);
                    }
                }
            }
        }
        self.structure_revision = tree.structure_revision;
    }

    /// Look up a cached subtree, touch its textures via `touch`, and replay its
    /// words into `out` on hit.
    pub fn replay(
        &mut self,
        slot: u32,
        version: u32,
        context: Context,
        out: &mut Vec<u32>,
        mut touch: impl FnMut(i32) -> bool,
    ) -> bool {
        if !self.active || version == 0 {
            return false;
        }
        let idx = self.slot_entry[slot as usize] as usize;
        if idx == 0 {
            return false;
        }
        let entry = &self.entries[idx - 1];
        if entry.version != version || entry.context != context {
            self.unlink_slot(slot as usize);
            return false;
        }
        let ws = entry.word_start as usize;
        let wl = entry.word_len as usize;
        let ts = entry.tex_start as usize;
        let tl = entry.tex_len as usize;
        for &handle in &self.textures[ts..ts + tl] {
            if !touch(handle) {
                self.unlink_slot(slot as usize);
                return false;
            }
        }
        out.extend_from_slice(&self.words[ws..ws + wl]);
        if self.capture_depth > 0 {
            for i in ts..ts + tl {
                let h = self.textures[i];
                self.push_scratch_texture(h);
            }
            self.descendant_slots.push(slot as u16);
        }
        #[cfg(test)]
        {
            self.hits = self.hits.wrapping_add(1);
        }
        true
    }

    /// Record that `slot` was painted with `(version, context)`; returns `true`
    /// once both stayed unchanged across consecutive draws.
    #[inline]
    fn mark_seen(&mut self, slot: u32, version: u32, context: &Context) -> bool {
        if !self.active || version == 0 {
            return false;
        }
        let key = stability_key(version, context);
        let prev = self.seen_key[slot as usize];
        self.seen_key[slot as usize] = key;
        prev == key
    }

    pub fn finish_subtree(
        &mut self,
        slot: u32,
        version: u32,
        context: Context,
        words: &[u32],
        mark: SubtreeMark,
        may_store: bool,
    ) {
        let mut stored = false;
        let stable = if may_store {
            self.mark_seen(slot, version, &context)
        } else {
            if self.active {
                self.seen_key[slot as usize] = 0;
            }
            false
        };
        if may_store
            && stable
            && self.active
            && version != 0
            && !self.tex_overflow
            && !self.is_blocked(slot)
            && !words.is_empty()
            && words.len() <= MAX_WORDS_PER_ENTRY
        {
            let tex_end = self.tex_scratch.len();
            let unique_tex = tex_end - mark.textures;
            // Unlink any previous entry for `slot` and every shadowed descendant entry.
            self.unlink_slot(slot as usize);
            for i in mark.descendants..self.descendant_slots.len() {
                let child = self.descendant_slots[i] as usize;
                self.unlink_slot(child);
            }
            self.descendant_slots.truncate(mark.descendants);
            self.pop_dead_tail();

            if self.make_room(words.len(), unique_tex) {
                grow_bounded(&mut self.words, words.len(), MAX_TOTAL_WORDS);
                let word_start = self.words.len();
                self.words.extend_from_slice(words);

                grow_bounded(&mut self.textures, unique_tex, MAX_TOTAL_TEXTURES);
                let tex_start = self.textures.len();
                self.textures
                    .extend_from_slice(&self.tex_scratch[mark.textures..tex_end]);

                grow_bounded(&mut self.entries, 1, MAX_ENTRIES);
                self.entries.push(Entry {
                    context,
                    version,
                    slot: slot as u16,
                    word_start: word_start as u16,
                    word_len: words.len() as u16,
                    tex_start: tex_start as u16,
                    tex_len: unique_tex as u16,
                });
                self.slot_entry[slot as usize] = self.entries.len() as u8;
                self.live_entries += 1;
                self.live_words += words.len();
                self.live_textures += unique_tex;
                stored = true;
            }
        }

        self.capture_depth = self.capture_depth.saturating_sub(1);
        self.tex_base = mark.prev_tex_base;
        if self.capture_depth == 0 {
            self.tex_scratch.clear();
            self.descendant_slots.clear();
            self.tex_overflow = false;
        } else {
            let mut write = mark.textures;
            for read in mark.textures..self.tex_scratch.len() {
                let h = self.tex_scratch[read];
                if !self.tex_scratch[self.tex_base..write].contains(&h) {
                    self.tex_scratch[write] = h;
                    write += 1;
                }
            }
            self.tex_scratch.truncate(write);
            if stored {
                self.descendant_slots.push(slot as u16);
            }
        }
    }
}
