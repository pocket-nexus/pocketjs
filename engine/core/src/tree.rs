//! Node arena: `Vec<Node>` + free list + generation-tagged ids.
//!
//! ids are `(generation << spec::ID_SLOT_BITS) | slot`; the generation of a
//! slot is bumped when the slot is freed, so a stale id from JS resolves to
//! `None` and the op becomes a silent no-op. Slot 0 is never allocated (id 0
//! means "no node"); slot 1 is the pre-created root (`spec::ROOT_ID`), a
//! full-screen flex column expressed through its dynamic overrides.

use alloc::string::String;
use alloc::vec::Vec;
use core::cell::Cell;

use crate::ink::Ink;
use crate::spec;
use crate::tree;

/// Generations live in bits ID_SLOT_BITS..31 — bit 31 must stay 0 so ids are
/// always positive i32s. Generations wrap inside this mask (documented
/// aliasing hazard after 2^11 reuses of one slot; acceptable for UI churn).
pub const GEN_MASK: u32 = (1u32 << (31 - spec::ID_SLOT_BITS)) - 1;

/// Split a generation-tagged id into (generation, slot).
#[inline]
pub fn split_id(id: i32) -> (u32, u32) {
    let u = id as u32;
    (u >> spec::ID_SLOT_BITS, u & spec::ID_SLOT_MASK)
}

/// Build a generation-tagged id from (generation, slot).
#[inline]
pub fn make_id(generation: u32, slot: u32) -> i32 {
    (((generation & GEN_MASK) << spec::ID_SLOT_BITS) | (slot & spec::ID_SLOT_MASK)) as i32
}

/// `Node::layout_mode`: the solver owns the rect.
pub const LAYOUT_LIVE: u8 = 0;
/// `Node::layout_mode`: the rect was assigned by `Ui::set_layout_static`; the
/// node and its subtree are excluded from every solver projection.
pub const LAYOUT_STATIC: u8 = 1;
/// `Node::layout_mode`: an absolutely positioned leaf whose rect follows its
/// own resolved inset and size (`Ui::formula_layout`); no solver node.
pub const LAYOUT_FORMULA: u8 = 2;

/// Rounded layout output of the last relayout, relative to the parent node.
#[derive(Clone, Copy, PartialEq, Debug, Default)]
pub struct LayoutRect {
    pub x: f32,
    pub y: f32,
    pub w: f32,
    pub h: f32,
}

/// One retained UI node.
pub struct Node {
    /// spec::NodeType value (0 view, 1 text, 2 image).
    pub node_type: u8,
    /// Current generation of this slot (already masked to GEN_MASK).
    pub generation: u32,
    pub alive: bool,
    /// Parent node id (0 = detached / root).
    pub parent: i32,
    /// Child node ids in document order.
    pub children: Vec<i32>,
    /// Style-table record id (spec::STYLE_ID_NONE = unstyled).
    pub style_id: i32,
    /// Whether set_style has established an initial computed style. The first
    /// style application snaps instead of transitioning from default values.
    pub style_initialized: bool,
    /// Dynamic `set_prop` overrides: (prop id, raw u32 payload), applied on
    /// top of the style variants. At most one entry per prop.
    pub overrides: Vec<(u8, u32)>,
    /// Live animation values, applied last (over `overrides`). Entries exist
    /// only while a track runs on (node, prop); completion/cancel migrates or
    /// removes them (see lib.rs).
    pub anim_values: Vec<(u8, u32)>,
    /// Poses a physics body or emitter writes (ui.physics), applied after
    /// `anim_values`. Only the installed `Physics` engine writes or clears
    /// this layer (see `crate::Physics`).
    pub physics_values: Vec<(u8, u32)>,
    /// UTF-8 content (text nodes only).
    pub text: String,
    /// Uploaded texture handle (image nodes only; -1 = none). For an animated
    /// sprite this is the ATLAS texture; the drawn frame is a UV sub-rect of it.
    pub tex: i32,
    /// Animated-sprite frame count over `tex` (0 = plain image, no animation).
    pub sprite_frames: u16,
    /// Atlas grid columns (frame i sits at col i%cols, row i/cols).
    pub sprite_cols: u16,
    /// Host frames (vblanks) each sprite frame stays on screen (>=1).
    pub sprite_step: u16,
    /// Global frame counter captured when the sprite was bound — the animation
    /// plays from frame 0 the moment the node is displayed, and is a pure
    /// function of (Ui.frame - sprite_start), so goldens stay byte-exact.
    pub sprite_start: u64,
    pub focused: bool,
    pub active: bool,
    /// Under the pointer, or an ancestor of the node under it (`hover:`).
    pub hovered: bool,
    /// taffy handle of the last layout build (None = excluded from layout).
    pub taffy: Option<taffy::NodeId>,
    /// Rounded layout output (position relative to parent).
    pub layout: LayoutRect,
    /// LAYOUT_LIVE, LAYOUT_STATIC or LAYOUT_FORMULA (see the constants).
    pub layout_mode: u8,
    /// Resolved `contain` is Strict or Baked: the subtree is solved as its
    /// own layout root (`layout::Region`); this node is a leaf in its parent's
    /// projection. Kept in sync by `Ui::refresh_region`.
    pub region_root: bool,
    /// Resolved `contain` is Placed: every node below takes its rect from its
    /// own insets and size. Kept in sync by `Ui::refresh_region`.
    pub places: bool,
    /// Below a node that places its subtree: `layout_mode` is LAYOUT_FORMULA
    /// because of it, and returns to LAYOUT_LIVE when the node leaves it.
    pub placed: bool,
    /// The rect of a placed child follows this node's size (a right or bottom
    /// inset, a full width or height).
    pub followed: bool,
    /// Text nodes: the measurement provider RECORDED at the last layout
    /// build — true = the host's native measurer sized this box, so paint
    /// MUST emit TEXT_RUN; false = baked atlas metrics, GLYPH_RUN. One
    /// provider per node per layout, never re-decided at paint time
    /// (docs/BACKENDS.md).
    pub text_native: bool,
    /// Text nodes: what the last frame that drew the run whole drew of it
    /// (docs/SYSTEM-FONT.md). Kept while a host reads a larger font pack.
    pub shown: Cell<Shown>,
    /// Where the subtree paints (ink.rs), once a draw has measured it.
    pub(crate) ink: Cell<Ink>,
}

/// The run a text node has shown: a text that grew by a character whose glyph
/// is on its way keeps showing this much of itself.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Shown {
    bytes: u32,
    hash: u32,
}

impl Shown {
    pub fn of(run: &str) -> Shown {
        Shown {
            bytes: run.len() as u32,
            hash: fnv1a(run.as_bytes()),
        }
    }

    /// The bytes of `run` that were shown: all that was, when `run` starts
    /// with it, and none when it is another text.
    pub fn prefix(self, run: &str) -> usize {
        let bytes = self.bytes as usize;
        match run.as_bytes().get(..bytes) {
            Some(start) if fnv1a(start) == self.hash && run.is_char_boundary(bytes) => bytes,
            _ => 0,
        }
    }
}

fn fnv1a(bytes: &[u8]) -> u32 {
    bytes.iter().fold(0x811c_9dc5, |hash, &byte| {
        (hash ^ byte as u32).wrapping_mul(0x0100_0193)
    })
}

impl Node {
    fn empty(generation: u32) -> Node {
        Node {
            node_type: 0,
            generation,
            alive: false,
            parent: 0,
            children: Vec::new(),
            style_id: spec::STYLE_ID_NONE,
            style_initialized: false,
            overrides: Vec::new(),
            anim_values: Vec::new(),
            physics_values: Vec::new(),
            text: String::new(),
            tex: -1,
            sprite_frames: 0,
            sprite_cols: 0,
            sprite_step: 0,
            sprite_start: 0,
            focused: false,
            active: false,
            hovered: false,
            taffy: None,
            layout: LayoutRect::default(),
            layout_mode: LAYOUT_LIVE,
            region_root: false,
            places: false,
            placed: false,
            followed: false,
            text_native: false,
            shown: Cell::new(Shown::default()),
            ink: Cell::new(Ink::default()),
        }
    }

    /// This node's generation-tagged id (valid only while alive).
    #[inline]
    pub fn id(&self, slot: u32) -> i32 {
        make_id(self.generation, slot)
    }

    /// Find an override entry's value.
    #[inline]
    pub fn find_entry(list: &[(u8, u32)], prop: u8) -> Option<u32> {
        list.iter().find(|(p, _)| *p == prop).map(|(_, v)| *v)
    }

    /// Insert-or-replace an entry in an override list.
    pub fn put_entry(list: &mut Vec<(u8, u32)>, prop: u8, value: u32) {
        for e in list.iter_mut() {
            if e.0 == prop {
                e.1 = value;
                return;
            }
        }
        list.push((prop, value));
    }

    /// Remove an entry from an override list.
    pub fn remove_entry(list: &mut Vec<(u8, u32)>, prop: u8) {
        list.retain(|(p, _)| *p != prop);
    }
}

/// The node arena.
pub struct Tree {
    pub slots: Vec<Node>,
    free: Vec<u32>,
    pub(crate) structure_revision: u64,
    pub(crate) paint_epoch: u32,
    paint_clock: u32,
    paint_versions: Vec<u32>,
    /// The measure `Node::ink` has to be from. Fonts, styles and poses change
    /// what every node paints: they start another.
    pub(crate) ink_epoch: u32,
    /// Walk subtrees that paint nothing too: what a test compares with.
    pub(crate) walk_all: bool,
    /// Nodes the draws walked.
    #[cfg(feature = "counters")]
    pub(crate) walked: Cell<u64>,
}

impl Tree {
    /// New arena with slot 0 reserved and the root pre-created at slot 1 as a
    /// full-screen flex column (via dynamic overrides so any user style still
    /// layers under them predictably).
    pub fn new() -> Tree {
        let mut t = Tree {
            slots: Vec::new(),
            free: Vec::new(),
            structure_revision: 1,
            paint_epoch: 1,
            paint_clock: 1,
            paint_versions: alloc::vec![0, 1],
            ink_epoch: 1,
            walk_all: false,
            #[cfg(feature = "counters")]
            walked: Cell::new(0),
        };
        t.slots.push(Node::empty(0)); // slot 0: never allocated
        let mut root = Node::empty(0);
        root.node_type = spec::NodeType::View as u8;
        root.alive = true;
        root.overrides.push((spec::prop::WIDTH, (spec::SCREEN_W as f32).to_bits()));
        root.overrides.push((spec::prop::HEIGHT, (spec::SCREEN_H as f32).to_bits()));
        root.overrides.push((spec::prop::FLEX_DIR, spec::FlexDir::Col as u32));
        t.slots.push(root); // slot 1 == spec::ROOT_ID (gen 0)
        t
    }

    /// Something in `slot`'s subtree paints elsewhere now: measure it again,
    /// and the ancestors whose rectangles hold it. One that clips paints
    /// inside its own box whatever is below it.
    pub(crate) fn mark_ink(&self, slot: u32) {
        let mut at = slot;
        loop {
            let node = &self.slots[at as usize];
            let ink = node.ink.get();
            // A stale node's ancestors are stale already.
            if ink.epoch != self.ink_epoch || (at != slot && ink.clips) {
                return;
            }
            node.ink.set(Ink::default());
            match self.resolve(node.parent) {
                Some(parent) => at = parent,
                None => return,
            }
        }
    }

    /// Every rectangle is stale.
    pub(crate) fn mark_all_ink(&mut self) {
        self.ink_epoch = self.ink_epoch.wrapping_add(1).max(1);
    }

    pub(crate) fn paint_revision(&self, slot: u32) -> u32 {
        self.paint_versions[slot as usize]
    }

    pub(crate) fn mark_paint(&mut self, slot: u32) {
        self.paint_clock = self.paint_clock.wrapping_add(1);
        if self.paint_clock == 0 {
            self.paint_clock = 1;
            self.paint_versions.fill(0);
            self.paint_epoch = self.paint_epoch.wrapping_add(1);
        }
        let mut current = Some(slot);
        while let Some(index) = current {
            self.paint_versions[index as usize] = self.paint_clock;
            current = self.resolve(self.slots[index as usize].parent);
        }
    }

    /// Resolve an id to its arena slot; `None` for 0, stale or dead ids.
    pub fn resolve(&self, id: i32) -> Option<u32> {
        if id <= 0 {
            return None;
        }
        let (generation, slot) = split_id(id);
        let node = self.slots.get(slot as usize)?;
        if node.alive && node.generation == generation && slot != 0 {
            Some(slot)
        } else {
            None
        }
    }

    #[inline]
    pub fn get(&self, id: i32) -> Option<&Node> {
        self.resolve(id).map(|s| &self.slots[s as usize])
    }

    #[inline]
    pub fn get_mut(&mut self, id: i32) -> Option<&mut Node> {
        let s = self.resolve(id)?;
        self.mark_paint(s);
        Some(&mut self.slots[s as usize])
    }

    /// Allocate a detached node; returns its id, or 0 when the arena is full.
    pub fn alloc(&mut self, node_type: u8) -> i32 {
        let slot = match self.free.pop() {
            Some(s) => s,
            None => {
                if self.slots.len() as u32 > spec::ID_SLOT_MASK {
                    return 0;
                }
                self.slots.push(Node::empty(0));
                self.paint_versions.push(0);
                (self.slots.len() - 1) as u32
            }
        };
        let generation = self.slots[slot as usize].generation;
        let node = &mut self.slots[slot as usize];
        *node = Node::empty(generation);
        node.node_type = node_type;
        node.alive = true;
        self.structure_revision = self.structure_revision.wrapping_add(1);
        self.mark_paint(slot);
        make_id(generation, slot)
    }

    /// Free one slot (bump generation so outstanding ids go stale).
    pub fn free_slot(&mut self, slot: u32) {
        self.mark_paint(slot);
        self.structure_revision = self.structure_revision.wrapping_add(1);
        let node = &mut self.slots[slot as usize];
        let next_gen = (node.generation + 1) & GEN_MASK;
        *node = Node::empty(next_gen);
        self.free.push(slot);
    }

    /// Unlink `child_id` from its parent (if attached). Does not free it.
    pub fn detach(&mut self, child_id: i32) {
        let Some(cslot) = self.resolve(child_id) else { return };
        let parent_id = self.slots[cslot as usize].parent;
        if parent_id != 0 {
            if let Some(pslot) = self.resolve(parent_id) {
                self.slots[pslot as usize].children.retain(|&c| c != child_id);
                self.mark_ink(pslot);
                self.mark_paint(pslot);
            }
            self.slots[cslot as usize].parent = 0;
            self.structure_revision = self.structure_revision.wrapping_add(1);
        }
    }

    /// True if `maybe_ancestor_id` is `id` itself or one of its ancestors.
    pub fn is_in_subtree(&self, maybe_ancestor_id: i32, id: i32) -> bool {
        let mut cur = id;
        let mut hops = 0u32;
        while cur != 0 && hops <= spec::ID_SLOT_MASK {
            if cur == maybe_ancestor_id {
                return true;
            }
            cur = match self.get(cur) {
                Some(n) => n.parent,
                None => 0,
            };
            hops += 1;
        }
        false
    }

    /// DOM-move-semantics insert: unlink `child` from wherever it is, then
    /// insert it under `parent` before `anchor` (0 or unknown anchor =
    /// append). No-ops on stale ids, self-insertion, cycles, root-as-child
    /// and inserts past spec::MAX_TREE_DEPTH.
    pub fn insert_before(&mut self, parent_id: i32, child_id: i32, anchor_id: i32) -> bool {
        let (Some(pslot), Some(_cslot)) = (self.resolve(parent_id), self.resolve(child_id)) else {
            return false;
        };
        // The root must never acquire a parent: a detached parent would pass
        // the cycle guard below, and destroying it would free slot 1 forever.
        if parent_id == child_id || child_id == anchor_id || child_id == spec::ROOT_ID {
            return false;
        }
        // Cycle guard: parent may not be inside child's subtree.
        if self.is_in_subtree(child_id, parent_id) {
            return false;
        }
        // Depth cap (spec::MAX_TREE_DEPTH): every recursive walk (layout
        // build/readback, paint, subtree destroy) recurses per level, so
        // unbounded depth would overflow the small PSP thread stacks.
        let mut depth = 1u32; // the child's depth if the parent were the root
        let mut cur = parent_id;
        while cur != spec::ROOT_ID && cur != 0 {
            depth += 1;
            if depth > spec::MAX_TREE_DEPTH {
                return false;
            }
            cur = match self.get(cur) {
                Some(n) => n.parent,
                None => 0,
            };
        }
        self.detach(child_id);
        let children = &mut self.slots[pslot as usize].children;
        let idx = if anchor_id != 0 {
            children.iter().position(|&c| c == anchor_id)
        } else {
            None
        };
        match idx {
            Some(i) => children.insert(i, child_id),
            None => children.push(child_id),
        }
        if let Some(cslot) = self.resolve(child_id) {
            self.slots[cslot as usize].parent = parent_id;
            self.mark_paint(cslot);
            self.structure_revision = self.structure_revision.wrapping_add(1);
        }
        self.mark_ink(pslot);
        true
    }

    /// Detach `child` from `parent` (keeps the node alive for re-insert).
    pub fn remove_child(&mut self, parent_id: i32, child_id: i32) -> bool {
        let Some(cslot) = self.resolve(child_id) else { return false };
        if self.slots[cslot as usize].parent != parent_id || self.resolve(parent_id).is_none() {
            return false;
        }
        self.detach(child_id);
        true
    }

    /// Collect the slots of `id`'s whole subtree (including `id`), DFS order.
    pub fn collect_subtree(&self, id: i32, out: &mut Vec<u32>) {
        let Some(slot) = self.resolve(id) else { return };
        out.push(slot);
        // Children Vec is cloned per level to keep borrowck simple; subtree
        // destruction is not a per-frame hot path.
        let children = self.slots[slot as usize].children.clone();
        for c in children {
            self.collect_subtree(c, out);
        }
    }

    /// Concatenate the inline text run of a text element: its own text plus
    /// the text of all text-type descendants reachable through text nodes.
    pub fn collect_run(&self, slot: u32, out: &mut String) {
        let node = &self.slots[slot as usize];
        out.push_str(&node.text);
        let children = node.children.clone();
        for c in children {
            if let Some(cs) = self.resolve(c) {
                if self.slots[cs as usize].node_type == spec::NodeType::Text as u8 {
                    self.collect_run(cs, out);
                }
            }
        }
    }
}

impl Default for tree::Tree {
    fn default() -> Self {
        Self::new()
    }
}
