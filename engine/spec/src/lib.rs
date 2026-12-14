//! GENERATED — do not edit; run `bun contracts/spec/gen-rust.ts` (from PocketJS/).
//!
//! Source of truth: contracts/spec — every constant here mirrors its TypeScript definition.
//! tests/contract.ts regenerates this file in-memory and byte-compares;
//! if that fails, run `bun contracts/spec/gen-rust.ts` and commit the result.

#![no_std]
#![allow(dead_code)]
#![allow(clippy::all)]

/// Generated guest/native binding contract; independent of profile identity.
pub const BINDING_GENERATION: u32 = 12;

/// Logical (and physical PSP) screen size.
pub const SCREEN_W: u32 = 480;
pub const SCREEN_H: u32 = 272;

/// Node ids are generation-tagged: id = (generation << ID_SLOT_BITS) | slot.
/// Bit 31 stays 0; id 0 = "no node" (append anchor / clear focus).
pub const ID_SLOT_BITS: u32 = 20;
pub const ID_SLOT_MASK: u32 = 0xfffff;
/// Maximum tree depth (root = depth 0). insert_before rejects inserts whose
/// parent already sits at the cap (silent no-op, stale-id contract) so every
/// recursive tree walk stays bounded on small PSP thread stacks.
pub const MAX_TREE_DEPTH: u32 = 64;
/// Node 1 (slot 1, gen 0) is the pre-created full-screen root (flex column).
pub const ROOT_ID: i32 = 1;
/// `set_style(id, STYLE_ID_NONE)` clears a node back to default style.
pub const STYLE_ID_NONE: i32 = -1;
/// f32 sentinel for `w-full`/`h-full` (prop::WIDTH/HEIGHT): 100% of the
/// parent. Any negative width/height is treated as this sentinel; it is
/// NOT animatable (tweens to/from it are no-ops).
pub const SIZE_FULL: f32 = -1.0;

/// Textures must be power-of-two and no larger than this per side.
pub const TEX_MAX_DIM: u32 = 512;
/// Texture handles are generation-tagged like node ids:
/// handle = (generation << TEX_SLOT_BITS) | slot; bit 31 stays 0.
pub const TEX_SLOT_BITS: u32 = 20;
pub const TEX_SLOT_MASK: u32 = 0xfffff;
/// Max baked font-atlas slots.
pub const MAX_FONT_SLOTS: usize = 64;
/// Transition mask value meaning "every animatable prop".
pub const TRANSITION_MASK_ALL: u32 = 0xffffffff;
/// Core tick timestep: exactly 1/60 s (fixed — enables byte-exact goldens).
pub const FIXED_DT: f32 = 1.0 / 60.0;

/// Element kinds — the `create_node` argument.
#[repr(u8)]
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum NodeType {
    View = 0,
    Text = 1,
    Image = 2,
}

/// UI op codes (the programs/web/wasm/FFI ABI identity of each `ui.*` op; 0 reserved).
/// Signatures are documented in spec.ts and docs/DESIGN.md.
pub mod op {
    pub const CREATE_NODE: u8 = 1;
    pub const DESTROY_NODE: u8 = 2;
    pub const INSERT_BEFORE: u8 = 3;
    pub const REMOVE_CHILD: u8 = 4;
    pub const SET_STYLE: u8 = 5;
    pub const SET_PROP: u8 = 6;
    pub const SET_TEXT: u8 = 7;
    pub const REPLACE_TEXT: u8 = 8;
    pub const UPLOAD_TEXTURE: u8 = 9;
    pub const SET_IMAGE: u8 = 10;
    pub const ANIMATE: u8 = 11;
    pub const CANCEL_ANIM: u8 = 12;
    pub const SET_FOCUS: u8 = 13;
    pub const LOAD_STYLES: u8 = 14;
    pub const LOAD_FONT_ATLAS: u8 = 15;
    pub const MEASURE_TEXT: u8 = 16;
    pub const SET_SPRITE: u8 = 17;
    pub const DEBUG_INSPECT: u8 = 18;
    pub const DEBUG_RECT_X_Y: u8 = 19;
    pub const DEBUG_RECT_W_H: u8 = 20;
    pub const DEBUG_PAUSE: u8 = 21;
    pub const DEBUG_STEP: u8 = 22;
    pub const LOAD_TILE_TEXTURE: u8 = 23;
    pub const FREE_TEXTURE: u8 = 24;
    pub const UPLOAD_IMG_ENTRY: u8 = 25;
    pub const SET_ACTIVE: u8 = 26;
    pub const HIT_TEST: u8 = 27;
    pub const SET_CURSOR: u8 = 28;
    pub const SET_CURSOR_POS: u8 = 29;
    pub const SVC_OPEN: u8 = 30;
    pub const SVC_POLL: u8 = 31;
    pub const SVC_SEND: u8 = 32;
    pub const LOAD_IMG_FILE: u8 = 33;
    pub const VIDEO_OPEN: u8 = 34;
    pub const VIDEO_TICK: u8 = 35;
    pub const VIDEO_TEXTURE: u8 = 36;
    pub const VIDEO_CLOSE: u8 = 37;
    pub const DEBUG_STATS: u8 = 38;
    pub const APP_TABLE: u8 = 39;
    pub const APP_LAUNCH: u8 = 40;
    pub const APP_SHOT: u8 = 41;
    pub const HIT_TEST_BOUNDS: u8 = 42;
    pub const WRAP_TEXT: u8 = 43;
    pub const HIT_TEST_AUXILIARY: u8 = 45;
    pub const HIT_TEST_BOUNDS_AUXILIARY: u8 = 46;
    pub const FONT_STREAM_CONFIGURE: u8 = 47;
    pub const FONT_STREAM_REQUESTS: u8 = 48;
    pub const FONT_STREAM_COMMIT: u8 = 49;
    pub const FONT_STREAM_STATS: u8 = 50;
    pub const APP_CLOSE: u8 = 51;
    pub const PHYSICS_CREATE: u8 = 52;
    pub const PHYSICS_APPLY: u8 = 53;
    pub const PHYSICS_DESTROY: u8 = 54;
    pub const PHYSICS_EVENTS: u8 = 55;
    pub const PHYSICS_QUERY: u8 = 56;
    pub const SET_PROP_BATCH: u8 = 57;
    pub const TAKE_ANIMATION_COMPLETIONS: u8 = 58;
    pub const FONT_STREAM_BATCH: u8 = 59;
    pub const CAPTURE_TEXTS: u8 = 60;
    pub const CAPTURED_TEXTS: u8 = 61;
    pub const SET_HOVER: u8 = 62;
    pub const LAYOUT_OF: u8 = 63;
}

/// Property ids (u8, stable, append-only). Groups:
/// 1..63 layout | 64..95 visual | 96..127 text | 128..159 transform.
pub mod prop {
    pub const WIDTH: u8 = 1;
    pub const HEIGHT: u8 = 2;
    pub const MIN_W: u8 = 3;
    pub const MIN_H: u8 = 4;
    pub const MAX_W: u8 = 5;
    pub const MAX_H: u8 = 6;
    pub const PADDING_T: u8 = 8;
    pub const PADDING_R: u8 = 9;
    pub const PADDING_B: u8 = 10;
    pub const PADDING_L: u8 = 11;
    pub const MARGIN_T: u8 = 12;
    pub const MARGIN_R: u8 = 13;
    pub const MARGIN_B: u8 = 14;
    pub const MARGIN_L: u8 = 15;
    pub const GAP: u8 = 16;
    pub const FLEX_DIR: u8 = 17;
    pub const JUSTIFY: u8 = 18;
    pub const ALIGN: u8 = 19;
    pub const GROW: u8 = 20;
    pub const SHRINK: u8 = 21;
    pub const BASIS: u8 = 22;
    pub const FLEX_WRAP: u8 = 23;
    pub const POS_TYPE: u8 = 24;
    pub const INSET_T: u8 = 25;
    pub const INSET_R: u8 = 26;
    pub const INSET_B: u8 = 27;
    pub const INSET_L: u8 = 28;
    pub const DISPLAY: u8 = 29;
    pub const OVERFLOW: u8 = 30;
    pub const Z_INDEX: u8 = 31;
    pub const HIT_PASS: u8 = 32;
    pub const CONTAIN: u8 = 33;
    pub const BG_COLOR: u8 = 64;
    pub const GRAD_FROM: u8 = 65;
    pub const GRAD_TO: u8 = 66;
    pub const GRAD_DIR: u8 = 67;
    pub const RADIUS: u8 = 68;
    pub const OPACITY: u8 = 69;
    pub const BORDER_COLOR: u8 = 70;
    pub const BORDER_WIDTH: u8 = 71;
    pub const SHADOW: u8 = 72;
    pub const BEVEL_OUTER_LIGHT: u8 = 77;
    pub const BEVEL_OUTER_DARK: u8 = 78;
    pub const BEVEL_INNER_LIGHT: u8 = 79;
    pub const BEVEL_INNER_DARK: u8 = 80;
    pub const BEVEL_WIDTH: u8 = 81;
    pub const GRAD_VIA: u8 = 82;
    pub const GRAD_VIA_POS: u8 = 83;
    pub const CURSOR: u8 = 84;
    pub const TEXT_COLOR: u8 = 96;
    pub const FONT_SLOT: u8 = 97;
    pub const TEXT_ALIGN: u8 = 98;
    pub const LINE_HEIGHT: u8 = 99;
    pub const TRACKING: u8 = 100;
    pub const TEXT_WRAP: u8 = 101;
    pub const TRANSLATE_X: u8 = 128;
    pub const TRANSLATE_Y: u8 = 129;
    pub const SCALE: u8 = 130;
    pub const ROTATE: u8 = 131;
    pub const SCALE_X: u8 = 132;
    pub const SCALE_Y: u8 = 133;
    pub const ORIGIN_X: u8 = 134;
    pub const ORIGIN_Y: u8 = 135;
    pub const ROTATE_X: u8 = 136;
    pub const ROTATE_Y: u8 = 137;
    pub const TRANSLATE_Z: u8 = 138;
    pub const PERSPECTIVE: u8 = 139;
    pub const ARC_START: u8 = 140;
    pub const ARC_SWEEP: u8 = 141;
    pub const ARC_WIDTH: u8 = 142;
    pub const SKEW_X: u8 = 143;
}

/// How a prop's u32 payload is interpreted (see spec.ts VALUE_KIND).
pub mod value_kind {
    pub const F32: u8 = 0;
    pub const COLOR: u8 = 1;
    pub const INT: u8 = 2;
}

/// PROP_VALUE_KIND[prop id] -> value_kind (0xff = unassigned id).
pub const PROP_VALUE_KIND: [u8; 256] = [
    0xff, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0xff, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
    0x00, 0x02, 0x02, 0x02, 0x00, 0x00, 0x00, 0x02, 0x02, 0x00, 0x00, 0x00, 0x00, 0x02, 0x02, 0x02,
    0x02, 0x02, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff,
    0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff,
    0x01, 0x01, 0x01, 0x02, 0x00, 0x00, 0x01, 0x00, 0x02, 0xff, 0xff, 0xff, 0xff, 0x01, 0x01, 0x01,
    0x01, 0x00, 0x01, 0x00, 0x02, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff,
    0x01, 0x02, 0x02, 0x00, 0x00, 0x02, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff,
    0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff,
    0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
    0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff,
    0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff,
    0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff,
    0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff,
    0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff,
    0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff,
    0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff,
];

/// ANIM_BIT[prop id] -> transition-mask bit index (0xff = not animatable).
/// The bit order is spec.ts ANIMATABLE order — append-only.
pub const ANIM_BIT: [u8; 256] = [
    0xff, 0x00, 0x01, 0xff, 0xff, 0xff, 0xff, 0xff, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07, 0x08, 0x09,
    0x0a, 0xff, 0xff, 0xff, 0xff, 0xff, 0x0b, 0xff, 0xff, 0x0c, 0x0d, 0x0e, 0x0f, 0xff, 0xff, 0xff,
    0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff,
    0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff,
    0x10, 0x11, 0x12, 0xff, 0x13, 0x14, 0x15, 0x16, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff,
    0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff,
    0x17, 0xff, 0xff, 0x18, 0x19, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff,
    0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff,
    0x1a, 0x1b, 0x1c, 0x1d, 0x1e, 0x1f, 0xff, 0xff, 0x20, 0x21, 0x22, 0xff, 0x23, 0x24, 0x25, 0x26,
    0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff,
    0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff,
    0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff,
    0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff,
    0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff,
    0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff,
    0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff,
];

/// Bitset over prop ids: animatable props (tween/spring/transition targets).
pub const ANIMATABLE_BITS: [u64; 4] = [0x000000001e41ff06, 0x00000019000000f7, 0x000000000000f73f, 0x0000000000000000];
/// Bitset over prop ids: props whose change invalidates layout.
pub const LAYOUT_DIRTY_BITS: [u64; 4] = [0x000000027fffff7e, 0x0000003e00000000, 0x0000000000000000, 0x0000000000000000];

pub const fn is_animatable(prop: u8) -> bool {
    ANIMATABLE_BITS[(prop >> 6) as usize] & (1u64 << (prop & 63)) != 0
}
pub const fn is_layout_dirtying(prop: u8) -> bool {
    LAYOUT_DIRTY_BITS[(prop >> 6) as usize] & (1u64 << (prop & 63)) != 0
}

/// flex-direction.
#[repr(u8)]
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum FlexDir {
    Row = 0,
    Col = 1,
}

/// Cursor
#[repr(u8)]
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Cursor {
    Inherit = 0,
    Default = 1,
    Pointer = 2,
    Text = 3,
    NotAllowed = 4,
}

/// justify-content.
#[repr(u8)]
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Justify {
    Start = 0,
    Center = 1,
    End = 2,
    Between = 3,
    Around = 4,
}

/// align-items.
#[repr(u8)]
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Align {
    Start = 0,
    Center = 1,
    End = 2,
    Stretch = 3,
}

/// position type.
#[repr(u8)]
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum PosType {
    Relative = 0,
    Absolute = 1,
}

/// display (None removes from layout AND paint).
#[repr(u8)]
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Display {
    Flex = 0,
    None = 1,
}

/// overflow (Hidden => scissor in draw).
#[repr(u8)]
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Overflow {
    Visible = 0,
    Hidden = 1,
}

/// layout containment (Strict: own layout root; Baked: Strict plus build-time rects).
#[repr(u8)]
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Contain {
    None = 0,
    Strict = 1,
    Baked = 2,
}

/// text alignment within the node box.
#[repr(u8)]
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum TextAlign {
    Left = 0,
    Center = 1,
    Right = 2,
}

/// gradient direction (`bg-gradient-to-t|b|l|r`).
#[repr(u8)]
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum GradDir {
    ToTop = 0,
    ToBottom = 1,
    ToLeft = 2,
    ToRight = 3,
}

/// animation easing. Spring/SpringBouncy ignore durMs (physics decide); OutBack overshoots ~10%.
#[repr(u8)]
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Easing {
    Linear = 0,
    EaseIn = 1,
    EaseOut = 2,
    EaseInOut = 3,
    OutBack = 4,
    Spring = 5,
    SpringBouncy = 6,
    CubicBezier = 7,
}

/// PSM texture pixel formats — MUST equal rust-psp TexturePixelFormat
/// (sceGuTexMode arg; verified against rust-psp/psp/src/sys/gu.rs).
/// PSM_T8 (CLUT8) uploads as: 1024-byte palette (256 x u32 ABGR), then
/// w*h index bytes.
pub mod psm {
    pub const PSM_5650: u32 = 0;
    pub const PSM_4444: u32 = 2;
    pub const PSM_8888: u32 = 3;
    pub const PSM_T8: u32 = 5;
}

/// IMG entry flags (framework/compiler/pak.ts IMG entry byte 5; v1 wrote 0).
pub mod img {
    pub const FLAG_RLE: u8 = 1; // pixel stream is PackBits-RLE
    pub const FLAG_LINEAR: u8 = 2; // bilinear sampling
}

/// TILESET pak entry (deep-zoom tile grids; full layout in spec.ts).
/// One shared 256-color palette per entry; solid tiles live in the dir.
pub mod tileset {
    pub const MAGIC: u32 = 0x53544b50; // 'PKTS' LE
    pub const VERSION: u16 = 1;
    pub const HEADER_SIZE: usize = 32;
    pub const DIR_ENTRY_SIZE: usize = 8;
    pub const ABSENT: u32 = 0xffffffff;
    pub const FLAG_RLE: u16 = 1;
    pub const FLAG_LINEAR: u16 = 2;
}

/// Host service channel limits (spec.ts SVC — `pocket-svc/<app>/` mailbox).
pub mod svc {
    pub const POLL_BUF: usize = 8192;
    pub const IMG_MAX_BYTES: usize = 131072;
}

/// STREAM container (.pkst) — host-written video+audio ring file.
/// Full byte layout in spec.ts; parsed by engine/modules/media/src/stream.rs.
pub mod stream {
    pub const MAGIC: u32 = 0x54534b50; // 'PKST' LE
    pub const VERSION: u16 = 1;
    pub const HEADER_SIZE: usize = 32;
    pub const VRING_MAGIC: u32 = 0x52564b50; // 'PKVR' LE
    pub const VRING_OFF: usize = 32;
    pub const ARING_MAGIC: u32 = 0x52414b50; // 'PKAR' LE
    pub const ARING_OFF: usize = 64;
    pub const HEADER_BLOCK_SIZE: usize = 96;
    pub const SLOT_HEADER_SIZE: usize = 32;
    pub const CHUNK_HEADER_SIZE: usize = 16;
    pub const FLAG_ENDED: u16 = 1;
}

/// SVC WIRE protocol (PKNT) — the svc mailbox over a socket.
/// Full byte layout in spec.ts; parsed by engine/modules/media/src/wire.rs.
pub mod wire {
    pub const MAGIC: u32 = 0x544e4b50; // 'PKNT' LE
    pub const BEACON_MAGIC: u32 = 0x42444b50; // 'PKDB' LE
    pub const VERSION: u8 = 1;
    pub const HEADER_SIZE: usize = 8;
    pub const MAX_PAYLOAD: usize = 262144;
    pub const BEACON_PORT: u16 = 8621;
    pub const PORT: u16 = 8622;
    pub const MSG_PING: u8 = 0x01;
    pub const MSG_PONG: u8 = 0x02;
    pub const MSG_CTRL: u8 = 0x10;
    pub const MSG_FILE: u8 = 0x20;
    pub const MSG_STREAM_OPEN: u8 = 0x30;
    pub const MSG_STREAM_CLOSE: u8 = 0x31;
    pub const MSG_VIDEO_SLOT: u8 = 0x32;
    pub const MSG_AUDIO_CHUNK: u8 = 0x33;
    pub const MSG_STREAM_MARK: u8 = 0x34;
    pub const SLOT_HEADER_SIZE: usize = 16;
    pub const CHUNK_HEADER_SIZE: usize = 8;
    pub const MARK_SIZE: usize = 8;
    pub const SLOT_FLAG_RLE: u16 = 1;
    pub const MARK_FLAG_ENDED: u16 = 1;
}

/// STYLE TABLE (styles.bin) format constants — full layout in spec.ts.
pub mod style_table {
    pub const MAGIC: u32 = 0x54534344; // 'DCST' LE
    pub const VERSION: u16 = 2;
    pub const HEADER_SIZE: usize = 12;
    pub const TRANSITION_SIZE: usize = 12;
    pub const PROP_RECORD_SIZE: usize = 6;
    pub const VARIANT_BASE: u8 = 1;
    pub const VARIANT_FOCUS: u8 = 2;
    pub const VARIANT_ACTIVE: u8 = 4;
    pub const VARIANT_HOVER: u8 = 32;
    pub const HAS_TRANSITION: u8 = 8;
    pub const HAS_ANIMATION: u8 = 16;
    pub const ANIM_ENTRY_HEADER_SIZE: usize = 8;
    pub const ANIM_SEGMENT_SIZE: usize = 14;
    pub const ANIM_BEZIER_EXTRA_SIZE: usize = 16;
    pub const ANIM_FILL_BACKWARDS: u8 = 1;
    pub const ANIM_FILL_FORWARDS: u8 = 2;
}

/// FONT ATLAS blob format constants — full layout in spec.ts.
pub mod font_atlas {
    pub const MAGIC: u32 = 0x41464344; // 'DCFA' LE
    pub const VERSION: u16 = 3;
    pub const HEADER_SIZE: usize = 16;
    pub const CMAP_ENTRY_SIZE: usize = 8;
    pub const FLAG_BOLD: u8 = 1;
}

/// DrawList op codes (core -> backend `Vec<u32>` words; layout in spec.ts).
/// Word counts incl. header: RECT 4, GRAD_RECT 6, GLYPH_RUN 3+2n,
/// TEX_QUAD 9, SCISSOR 3, SCISSOR_POP 1, TRI 7, TEX_TRI 12,
/// TEXT_RUN 8+ceil(bytes/4), TEXT_RUN_XF 12+ceil(bytes/4).
pub const DRAW_LIST_VERSION: u32 = 1;
pub mod draw_op {
    pub const RECT: u32 = 1;
    pub const GRAD_RECT: u32 = 2;
    pub const GLYPH_RUN: u32 = 3;
    pub const TEX_QUAD: u32 = 4;
    pub const SCISSOR: u32 = 5;
    pub const SCISSOR_POP: u32 = 6;
    pub const TRI: u32 = 7;
    pub const TEX_TRI: u32 = 8;
    pub const TEXT_RUN: u32 = 9;
    pub const TEXT_RUN_XF: u32 = 10;
}

/// .pak container constants (byte-compatible with dreamcart's format;
/// implemented by framework/compiler/pak.ts and framework/src/pak.ts).
pub mod pak {
    pub const MAGIC: u32 = 0x4b504344; // 'DCPK' LE
    pub const VERSION: u16 = 1;
    pub const HEADER_SIZE: usize = 32;
    pub const ENTRY_SIZE: usize = 24;
    pub const ALIGN: usize = 16;
    pub const FNV1A_OFFSET_BASIS: u32 = 0x811c9dc5;
    pub const FNV1A_PRIME: u32 = 0x01000193;
    pub const DT_U8: u8 = 0;
    pub const DT_I8: u8 = 1;
    pub const DT_U16: u8 = 2;
    pub const DT_I16: u8 = 3;
    pub const DT_U32: u8 = 4;
    pub const DT_I32: u8 = 5;
    pub const DT_F32: u8 = 6;
    pub const DT_F64: u8 = 7;
}

/// PSP button bitmask — identical on every host. Verified against
/// dreamcart web/engine.js and rust-psp/psp/src/sys/ctrl.rs (CtrlButtons).
pub mod btn {
    pub const SELECT: u32 = 0x0001;
    pub const START: u32 = 0x0008;
    pub const UP: u32 = 0x0010;
    pub const RIGHT: u32 = 0x0020;
    pub const DOWN: u32 = 0x0040;
    pub const LEFT: u32 = 0x0080;
    pub const LTRIGGER: u32 = 0x0100;
    pub const RTRIGGER: u32 = 0x0200;
    pub const ZL: u32 = 0x0400;
    pub const ZR: u32 = 0x0800;
    pub const TRIANGLE: u32 = 0x1000;
    pub const CIRCLE: u32 = 0x2000;
    pub const CROSS: u32 = 0x4000;
    pub const SQUARE: u32 = 0x8000;
}

/// frame(buttons, analog): analog packs the nub as (x << 8) | y, each
/// axis 0..255 with 128 = center. Hosts without a stick omit the arg;
/// the runtime defaults to this value (so old tapes/goldens hold).
pub const ANALOG_CENTER: u32 = 0x8080;

/// AUDIO module boundary (contracts/spec/audio.ts — `globalThis.audio`).
/// Credit-based PCM streaming; events batch to tick boundaries via poll().
/// Frames consumed on virtual tick n at 60 ticks/s (the determinism
/// contract): floor((n+1)*rate/60) - floor(n*rate/60).
pub mod audio {
    pub const OP_CREATE_STREAM: u8 = 1;
    pub const OP_DESTROY_STREAM: u8 = 2;
    pub const OP_WRITE_PCM: u8 = 3;
    pub const OP_PLAY: u8 = 4;
    pub const OP_PAUSE: u8 = 5;
    pub const OP_STOP: u8 = 6;
    pub const OP_SET_VOLUME: u8 = 7;
    pub const OP_END_STREAM: u8 = 8;
    pub const OP_POLL: u8 = 9;
    pub const OP_OPEN_INPUT: u8 = 10;
    pub const OP_READ_INPUT: u8 = 11;
    pub const OP_CLOSE_INPUT: u8 = 12;
    /// Accepted stream rates: integer divisors of the PSP's native 44.1 kHz.
    pub const RATES: [u32; 3] = [44100, 22050, 11025];
    pub const MAX_CHANNELS: u32 = 2;
    /// Per-stream ring capacity in SOURCE sample frames (credit ceiling).
    pub const RING_FRAMES: usize = 16384;
    pub const MAX_STREAMS: usize = 4;
    pub const EVENT_CREDIT: &str = "credit";
    pub const EVENT_UNDERRUN: &str = "underrun";
    pub const EVENT_ENDED: &str = "ended";
    pub const EVENT_OVERRUN: &str = "overrun";
}

/// FS module boundary (contracts/spec/fs.ts — `globalThis.fs`).
/// A per-app file tree behind nine synchronous ops; every path resolves
/// under the app's own data root. No clock, no events, no mtime.
pub mod fs {
    pub const OP_READ: u8 = 1;
    pub const OP_WRITE: u8 = 2;
    pub const OP_REMOVE: u8 = 3;
    pub const OP_LIST: u8 = 4;
    pub const OP_STAT: u8 = 5;
    pub const OP_MKDIR: u8 = 6;
    pub const OP_RENAME: u8 = 7;
    pub const OP_USAGE: u8 = 8;
    pub const OP_LAST_ERROR: u8 = 9;
    /// write() modes.
    pub const WRITE_TRUNCATE: u32 = 0;
    pub const WRITE_APPEND: u32 = 1;
    /// Marker key for a bytes payload.
    pub const BLOB_KEY: &str = "$b";
    /// Maximum UTF-8 bytes in one path segment.
    pub const MAX_SEGMENT_BYTES: usize = 64;
    /// Maximum segments in a path.
    pub const MAX_DEPTH: usize = 8;
    /// Maximum total path length in bytes.
    pub const MAX_PATH_BYTES: usize = 160;
    /// Payload ceiling per read()/write() call, in bytes.
    pub const MAX_IO_BYTES: usize = 65536;
    /// Entries per list() call (paged via offset + eof).
    pub const MAX_DIR_ENTRIES: usize = 256;
}

/// PACK module boundary (contracts/spec/pack.ts — `globalThis.pack`).
/// Read-only files under the game data root; loadImg decodes an IMG entry
/// to a texture without passing its bytes through the JS heap.
pub mod pack {
    pub const OP_OPEN: u8 = 1;
    pub const OP_SIZE: u8 = 2;
    pub const OP_READ: u8 = 3;
    pub const OP_LOAD_IMG: u8 = 4;
    pub const OP_CLOSE: u8 = 5;
    pub const OP_STATS: u8 = 6;
    pub const OP_MEM: u8 = 7;
    pub const OP_GC: u8 = 8;
    /// open() results below zero.
    pub const OPEN_MISSING: i32 = -1;
    pub const OPEN_PENDING: i32 = -2;
    /// Files open at once per guest.
    pub const MAX_HANDLES: usize = 8;
    /// Upper bound of one loadImg byte range.
    pub const MAX_IMG_BYTES: usize = 1114112;
    /// Path grammar ceilings (UTF-8 bytes; segments).
    pub const MAX_PATH_BYTES: usize = 200;
    pub const MAX_SEGMENT_BYTES: usize = 64;
    pub const MAX_DEPTH: usize = 8;
}

/// 2D bodies stepped by the UI core (contracts/spec/physics.ts).
pub mod physics {
    pub const KIND_WORLD: u32 = 1;
    pub const KIND_BODY: u32 = 2;
    pub const KIND_COLLIDER: u32 = 3;
    pub const KIND_ZONE: u32 = 4;
    pub const KIND_EMITTER: u32 = 5;
    pub const HANDLE_KIND_SHIFT: u32 = 28;
    pub const HANDLE_GEN_SHIFT: u32 = 16;
    pub const HANDLE_GEN_MASK: u32 = 0xfff;
    pub const HANDLE_SLOT_MASK: u32 = 0xffff;
    pub const SURFACE_PRIMARY: usize = 0;
    pub const SURFACE_AUXILIARY: usize = 1;
    pub const MODE_FREE: u32 = 0;
    pub const MODE_ANCHORED: u32 = 1;
    pub const MODE_FLIGHT: u32 = 2;
    pub const MODE_GRABBED: u32 = 3;
    pub const SHAPE_NONE: u32 = 0;
    pub const SHAPE_CIRCLE: u32 = 1;
    pub const SHAPE_BOX: u32 = 2;
    pub const SHAPE_CHAIN: u32 = 3;
    pub const SHAPE_NODE: u32 = 4;
    pub const ANCHOR_NONE: u32 = 0;
    pub const ANCHOR_LAYOUT: u32 = 1;
    pub const ANCHOR_POINT: u32 = 2;
    pub const AXIS_X: u32 = 1;
    pub const AXIS_Y: u32 = 2;
    pub const AXIS_ANGLE: u32 = 4;
    pub const SQUASH_AXIS_BODY: u32 = 0;
    pub const SQUASH_AXIS_IMPACT: u32 = 1;
    pub const GRAB_TETHER: u32 = 0;
    pub const GRAB_CARRY: u32 = 1;
    pub const SCALE_CURVE_CONSTANT: u32 = 0;
    pub const SCALE_CURVE_POP: u32 = 1;
    pub const SCALE_CURVE_SHRINK: u32 = 2;
    pub const ALPHA_CURVE_CONSTANT: u32 = 0;
    pub const ALPHA_CURVE_FADE: u32 = 1;
    pub const ALPHA_CURVE_TWINKLE: u32 = 2;
    pub const KEY_WORLD: u32 = 1;
    pub const KEY_LAYER: u32 = 2;
    pub const KEY_MASK: u32 = 3;
    pub const KEY_VIEW: u32 = 4;
    pub const KEY_VIEW_OFFSET_X: u32 = 5;
    pub const KEY_VIEW_OFFSET_Y: u32 = 6;
    pub const KEY_X: u32 = 7;
    pub const KEY_Y: u32 = 8;
    pub const KEY_ANGLE: u32 = 9;
    pub const KEY_SHAPE: u32 = 10;
    pub const KEY_RADIUS: u32 = 11;
    pub const KEY_HALF_WIDTH: u32 = 12;
    pub const KEY_HALF_HEIGHT: u32 = 13;
    pub const KEY_CORNER: u32 = 14;
    pub const KEY_POINT_X: u32 = 15;
    pub const KEY_POINT_Y: u32 = 16;
    pub const KEY_CLOSED: u32 = 17;
    pub const KEY_NODE: u32 = 18;
    pub const KEY_PAD: u32 = 19;
    pub const KEY_RESTITUTION: u32 = 20;
    pub const KEY_FRICTION: u32 = 21;
    pub const KEY_GRAVITY_X: u32 = 22;
    pub const KEY_GRAVITY_Y: u32 = 23;
    pub const KEY_SUBSTEPS: u32 = 24;
    pub const KEY_SEED: u32 = 25;
    pub const KEY_PRIMARY_X: u32 = 26;
    pub const KEY_PRIMARY_Y: u32 = 27;
    pub const KEY_AUXILIARY_X: u32 = 28;
    pub const KEY_AUXILIARY_Y: u32 = 29;
    pub const KEY_MAX_SPEED: u32 = 30;
    pub const KEY_DENSITY: u32 = 31;
    pub const KEY_MASS: u32 = 32;
    pub const KEY_INERTIA: u32 = 33;
    pub const KEY_GRAVITY_SCALE: u32 = 34;
    pub const KEY_LINEAR_DAMPING: u32 = 35;
    pub const KEY_ANGULAR_DAMPING: u32 = 36;
    pub const KEY_MAX_SPIN: u32 = 37;
    pub const KEY_BOUNCE_SPEED: u32 = 38;
    pub const KEY_HIT_SPEED: u32 = 39;
    pub const KEY_VX: u32 = 40;
    pub const KEY_VY: u32 = 41;
    pub const KEY_SPIN: u32 = 42;
    pub const KEY_PICKABLE: u32 = 43;
    pub const KEY_GHOST: u32 = 44;
    pub const KEY_ANCHOR: u32 = 45;
    pub const KEY_ANCHOR_X: u32 = 46;
    pub const KEY_ANCHOR_Y: u32 = 47;
    pub const KEY_ANCHOR_ANGLE: u32 = 48;
    pub const KEY_ANCHOR_AXES: u32 = 49;
    pub const KEY_STIFFNESS: u32 = 50;
    pub const KEY_DAMPING: u32 = 51;
    pub const KEY_SPIN_STIFFNESS: u32 = 52;
    pub const KEY_SPIN_DAMPING: u32 = 53;
    pub const KEY_AIR_GRAVITY: u32 = 54;
    pub const KEY_SQUASH_STIFFNESS: u32 = 55;
    pub const KEY_SQUASH_DAMPING: u32 = 56;
    pub const KEY_SQUASH_LIMIT: u32 = 57;
    pub const KEY_SQUASH_X: u32 = 58;
    pub const KEY_SQUASH_Y: u32 = 59;
    pub const KEY_SQUASH_AXIS: u32 = 60;
    pub const KEY_SQUASH_IMPACT: u32 = 61;
    pub const KEY_DENT: u32 = 62;
    pub const KEY_DENT_LIMIT: u32 = 63;
    pub const KEY_LAND_GAIN: u32 = 64;
    pub const KEY_LAND_MIN: u32 = 65;
    pub const KEY_LAND_MAX: u32 = 66;
    pub const KEY_LAND_SPIN: u32 = 67;
    pub const KEY_LEAN_STIFFNESS: u32 = 68;
    pub const KEY_LEAN_DAMPING: u32 = 69;
    pub const KEY_LEAN_GAIN: u32 = 70;
    pub const KEY_LEAN_LIMIT: u32 = 71;
    pub const KEY_LEAN_IMPACT: u32 = 72;
    pub const KEY_PULSE_STIFFNESS: u32 = 73;
    pub const KEY_PULSE_DAMPING: u32 = 74;
    pub const KEY_STRETCH_GAIN: u32 = 75;
    pub const KEY_STRETCH_LIMIT: u32 = 76;
    pub const KEY_PIVOT: u32 = 77;
    pub const KEY_OWNER: u32 = 78;
    pub const KEY_OWNER_SQUASH: u32 = 79;
    pub const KEY_OWNER_SQUASH_LIMIT: u32 = 80;
    pub const KEY_OWNER_SPIN: u32 = 81;
    pub const KEY_OWNER_SPIN_LIMIT: u32 = 82;
    pub const KEY_TEXTURE: u32 = 83;
    pub const KEY_LIFE_MIN: u32 = 84;
    pub const KEY_LIFE_MAX: u32 = 85;
    pub const KEY_SPEED_MIN: u32 = 86;
    pub const KEY_SPEED_MAX: u32 = 87;
    pub const KEY_SIZE_MIN: u32 = 88;
    pub const KEY_SIZE_MAX: u32 = 89;
    pub const KEY_SPIN_MIN: u32 = 90;
    pub const KEY_SPIN_MAX: u32 = 91;
    pub const KEY_DRAG: u32 = 92;
    pub const KEY_SCALE_CURVE: u32 = 93;
    pub const KEY_ALPHA_CURVE: u32 = 94;
    pub const KEY_STREAM_ANGLE: u32 = 95;
    pub const KEY_STREAM_SPREAD: u32 = 96;
    pub const KEY_ASLEEP: u32 = 97;
    pub const KEY_JELLY_SPEED: u32 = 98;
    pub const KEY_ANCHOR_FREE: u32 = 99;
    pub const KEY_OWNER_SPEED: u32 = 100;
    pub const KEY_MAX_TRAVEL: u32 = 101;
    pub const KEY_TILT: u32 = 102;
    pub const KEY_TILT_GAIN: u32 = 103;
    pub const KEY_TILT_DEADZONE: u32 = 104;
    pub const KEY_TILT_SMOOTHING: u32 = 105;
    pub const KEY_TILT_MAX: u32 = 106;
    pub const KEY_TILT_AXIS_X: u32 = 107;
    pub const KEY_TILT_AXIS_Y: u32 = 108;
    pub const KEY_TILT_AXIS_Z: u32 = 109;
    pub const KEY_PULL: u32 = 110;
    pub const KEY_SINK_RADIUS: u32 = 111;
    pub const KEY_SINK_SPEED: u32 = 112;
    pub const KEY_GRAVITY_Z: u32 = 113;
    pub const KEY_BALLISTIC: u32 = 114;
    pub const KEY_ALTITUDE: u32 = 115;
    pub const KEY_VZ: u32 = 116;
    pub const KEY_GROUND_RESTITUTION: u32 = 117;
    pub const KEY_GROUND_FRICTION: u32 = 118;
    pub const KEY_GROUND_DAMPING: u32 = 119;
    pub const KEY_TOPSPIN: u32 = 120;
    pub const KEY_MAGNUS: u32 = 121;
    pub const KEY_TOPSPIN_DAMPING: u32 = 122;
    pub const KEY_TOP: u32 = 123;
    pub const KEY_CORD_KEEP: u32 = 124;
    pub const KEY_LANDING: u32 = 125;
    pub const KEY_SEEK_SPEED: u32 = 126;
    pub const KEY_SEEK_ACCEL: u32 = 127;
    pub const KEY_SEEK_TILT_X: u32 = 128;
    pub const KEY_SEEK_TILT_Y: u32 = 129;
    pub const KEY_SEEK_MIN_X: u32 = 130;
    pub const KEY_SEEK_MAX_X: u32 = 131;
    pub const KEY_SEEK_MIN_Y: u32 = 132;
    pub const KEY_SEEK_MAX_Y: u32 = 133;
    pub const KEY_MIN_OPACITY: u32 = 134;
    pub const KEY_DRIVE: u32 = 135;
    pub const KEY_DRIVE_BUTTONS: u32 = 136;
    pub const KEY_DRIVE_REST: u32 = 137;
    pub const KEY_DRIVE_ACTIVE: u32 = 138;
    pub const KEY_DRIVE_SPEED: u32 = 139;
    pub const KEY_DRIVE_RETURN: u32 = 140;
    pub const KEY_DRIVE_STIFFNESS: u32 = 141;
    pub const KEY_DRIVE_ANGLE: u32 = 142;
    pub const KEY_KICK: u32 = 143;
    pub const KEY_KICK_SPEED: u32 = 144;
    pub const KEY_KICK_COOLDOWN: u32 = 145;
    pub const KEY_TO_LAYER: u32 = 146;
    pub const KEY_TO_MASK: u32 = 147;
    pub const KEY_NUDGE: u32 = 148;
    pub const KEY_NUDGE_THRESHOLD: u32 = 149;
    pub const KEY_NUDGE_COOLDOWN: u32 = 150;
    pub const KEY_NUDGE_SMOOTHING: u32 = 151;
    pub const KEY_SHAPE_X: u32 = 152;
    pub const KEY_SHAPE_Y: u32 = 153;
    pub const CMD_IMPULSE: u32 = 1;
    pub const CMD_VELOCITY: u32 = 2;
    pub const CMD_TELEPORT: u32 = 3;
    pub const CMD_LAUNCH: u32 = 4;
    pub const CMD_HOP: u32 = 5;
    pub const CMD_KICK: u32 = 6;
    pub const CMD_GRAB: u32 = 7;
    pub const CMD_DRAG: u32 = 8;
    pub const CMD_RELEASE: u32 = 9;
    pub const CMD_PRESS: u32 = 10;
    pub const CMD_SETTLE: u32 = 11;
    pub const CMD_GRAVITY: u32 = 12;
    pub const CMD_BURST: u32 = 13;
    pub const CMD_STREAM: u32 = 14;
    pub const CMD_ANCHOR: u32 = 15;
    pub const CMD_WAKE: u32 = 16;
    pub const CMD_LISTEN: u32 = 17;
    pub const CMD_CALIBRATE: u32 = 18;
    pub const CMD_TILT: u32 = 19;
    pub const CMD_INPUT: u32 = 20;
    pub const CMD_TAPE: u32 = 21;
    pub const CMD_LOFT: u32 = 22;
    pub const CMD_PARK: u32 = 23;
    pub const CMD_SEEK: u32 = 24;
    pub const CMD_DRIVE: u32 = 25;
    pub const CMD_BIND: u32 = 26;
    pub const CMD_LAYER: u32 = 27;
    pub const EVENT_LAND: u32 = 1;
    pub const EVENT_HIT: u32 = 2;
    pub const EVENT_ENTER: u32 = 3;
    pub const EVENT_LEAVE: u32 = 4;
    pub const EVENT_CLEAR: u32 = 5;
    pub const EVENT_OVERFLOW: u32 = 6;
    pub const EVENT_SINK: u32 = 7;
    pub const EVENT_BOUNCE: u32 = 8;
    pub const EVENT_GRAZE: u32 = 9;
    pub const EVENT_KICK: u32 = 10;
    pub const EVENT_DRIVE: u32 = 11;
    pub const EVENT_RELEASE: u32 = 12;
    pub const EVENT_NUDGE: u32 = 13;
    pub const EVENT_WORDS: usize = 8;
    pub const EVENT_MAX: usize = 128;
    pub const EVENT_BACKLOG: usize = 8;
    pub const QUERY_PICK: u32 = 1;
    pub const QUERY_X: u32 = 2;
    pub const QUERY_Y: u32 = 3;
    pub const QUERY_ANGLE: u32 = 4;
    pub const QUERY_VX: u32 = 5;
    pub const QUERY_VY: u32 = 6;
    pub const QUERY_SPIN: u32 = 7;
    pub const QUERY_SPEED: u32 = 8;
    pub const QUERY_GROUNDED: u32 = 9;
    pub const QUERY_AIRBORNE: u32 = 10;
    pub const QUERY_MODE: u32 = 11;
    pub const QUERY_PARTICLES: u32 = 12;
    pub const QUERY_ANCHOR_X: u32 = 13;
    pub const QUERY_ANCHOR_Y: u32 = 14;
    pub const QUERY_GRAVITY_X: u32 = 15;
    pub const QUERY_GRAVITY_Y: u32 = 16;
    pub const QUERY_ALTITUDE: u32 = 17;
    pub const QUERY_VZ: u32 = 18;
    pub const QUERY_TOPSPIN: u32 = 19;
    pub const QUERY_LAYER: u32 = 20;
    pub const MAX_VIEWS: usize = 4;
    pub const MAX_POOL: usize = 64;
    pub const MAX_POINTS: usize = 32;
    pub const MAX_TEXTURES: usize = 16;
    pub const INPUT_TILT: u32 = 1;
    pub const INPUT_BUTTONS: u32 = 2;
    pub const MAX_SUBSTEPS: u32 = 16;
    pub const DRIVE_NONE: u32 = 0;
    pub const DRIVE_TURN: u32 = 1;
    pub const DRIVE_SLIDE: u32 = 2;
}

/// Baked scenes and native actors on the physics engine (contracts/spec/diorama.ts).
pub mod diorama {
    pub const OP_CREATE: u32 = 1;
    pub const OP_COMMAND: u32 = 2;
    pub const OP_DESTROY: u32 = 3;
    pub const OP_IMAGE: u32 = 4;
    pub const MAX_ID: u32 = 0xffff;
    pub const KIND_PLATE: u32 = 20;
    pub const KIND_ACTOR: u32 = 21;
    pub const KIND_PARTICLES: u32 = 22;
    pub const KIND_FEEDBACK: u32 = 23;
    pub const KIND_CAMERA: u32 = 24;
    pub const KIND_STRIKER: u32 = 25;
    pub const KIND_COUNTER: u32 = 26;
    pub const HANDLE_KIND: u32 = 6;
    pub const KEY_Z: u32 = 200;
    pub const KEY_WIDTH: u32 = 201;
    pub const KEY_HEIGHT: u32 = 202;
    pub const KEY_OPACITY: u32 = 203;
    pub const KEY_BODY: u32 = 204;
    pub const KEY_OFFSET_X: u32 = 205;
    pub const KEY_OFFSET_Y: u32 = 206;
    pub const KEY_FRAME: u32 = 207;
    pub const KEY_FRAME_MODE: u32 = 208;
    pub const KEY_FRAME_PERIOD: u32 = 209;
    pub const KEY_FRAME_FPS: u32 = 210;
    pub const KEY_LEVEL_TURN: u32 = 211;
    pub const KEY_LEVEL_FRAMES: u32 = 212;
    pub const KEY_FOLLOW: u32 = 213;
    pub const KEY_REACH: u32 = 214;
    pub const KEY_EASE: u32 = 215;
    pub const KEY_ROTATE: u32 = 216;
    pub const KEY_SHADOW: u32 = 217;
    pub const KEY_SHADOW_X: u32 = 218;
    pub const KEY_SHADOW_Y: u32 = 219;
    pub const KEY_SHADOW_OPACITY: u32 = 220;
    pub const KEY_SHADOW_Z: u32 = 221;
    pub const KEY_IMPOSTOR: u32 = 222;
    pub const KEY_NORMAL: u32 = 223;
    pub const KEY_DIFFUSE: u32 = 224;
    pub const KEY_SPECULAR: u32 = 225;
    pub const KEY_ALBEDO: u32 = 226;
    pub const KEY_SPHERE_RADIUS: u32 = 227;
    pub const KEY_SINK_TIME: u32 = 228;
    pub const KEY_SINK_SCALE: u32 = 229;
    pub const KEY_SINK_DARK: u32 = 230;
    pub const KEY_RIM: u32 = 231;
    pub const KEY_RIM_Z: u32 = 232;
    pub const KEY_COUNT: u32 = 233;
    pub const KEY_RULE: u32 = 234;
    pub const KEY_RULE_OBJECT: u32 = 235;
    pub const KEY_RULE_SPEED_MIN: u32 = 236;
    pub const KEY_RULE_SPEED_MAX: u32 = 237;
    pub const KEY_VIBRATE_MS: u32 = 238;
    pub const KEY_VIBRATE_MS_MAX: u32 = 239;
    pub const KEY_VIBRATE_STRENGTH: u32 = 240;
    pub const KEY_VIBRATE_STRENGTH_MAX: u32 = 241;
    pub const KEY_TONE: u32 = 242;
    pub const KEY_TONE_MAX: u32 = 243;
    pub const KEY_TONE_SECONDS: u32 = 244;
    pub const KEY_SHAKE: u32 = 245;
    pub const KEY_BURST: u32 = 246;
    pub const KEY_BURST_COUNT: u32 = 247;
    pub const KEY_COOLDOWN: u32 = 248;
    pub const KEY_MATRIX: u32 = 249;
    pub const KEY_VIEWPORT_WIDTH: u32 = 250;
    pub const KEY_VIEWPORT_HEIGHT: u32 = 251;
    pub const KEY_CAMERA: u32 = 252;
    pub const KEY_PIN_X: u32 = 253;
    pub const KEY_PIN_Y: u32 = 254;
    pub const KEY_DEPTH: u32 = 255;
    pub const KEY_DEPTH_SORT: u32 = 256;
    pub const KEY_SHADOW_GROW: u32 = 257;
    pub const KEY_SHADOW_FADE: u32 = 258;
    pub const KEY_SHADOW_DEPTH: u32 = 259;
    pub const KEY_CLIP: u32 = 260;
    pub const KEY_CLIP_FRAMES: u32 = 261;
    pub const KEY_CLIP_FPS: u32 = 262;
    pub const KEY_CLIP_LOOP: u32 = 263;
    pub const KEY_CLIP_NEXT: u32 = 264;
    pub const KEY_TARGET: u32 = 265;
    pub const KEY_REACH_X: u32 = 266;
    pub const KEY_REACH_Y: u32 = 267;
    pub const KEY_REACH_Z: u32 = 268;
    pub const KEY_REACH_RADIUS: u32 = 269;
    pub const KEY_SERVE_X: u32 = 270;
    pub const KEY_SERVE_Z: u32 = 271;
    pub const KEY_WINDOW: u32 = 272;
    pub const KEY_SWEET: u32 = 273;
    pub const KEY_SIDE: u32 = 274;
    pub const KEY_FORWARD: u32 = 275;
    pub const KEY_FORE_CLIP: u32 = 276;
    pub const KEY_BACK_CLIP: u32 = 277;
    pub const KEY_SERVE_CLIP: u32 = 278;
    pub const KEY_AUTO: u32 = 279;
    pub const KEY_AUTO_RANGE: u32 = 280;
    pub const KEY_ACTOR: u32 = 281;
    pub const KEY_RANGE_FROM: u32 = 282;
    pub const KEY_RANGE_TO: u32 = 283;
    pub const KEY_RAISE_LAYER: u32 = 284;
    pub const KEY_RAISE_Z: u32 = 285;
    pub const KEY_RAISE_SCALE: u32 = 286;
    pub const KEY_RAISE_SHADOW: u32 = 287;
    pub const KEY_LAMP: u32 = 288;
    pub const KEY_GLOW: u32 = 289;
    pub const KEY_DECAY: u32 = 290;
    pub const KEY_BLINK: u32 = 291;
    pub const KEY_REFLECT: u32 = 292;
    pub const KEY_REFLECTIVITY: u32 = 293;
    pub const KEY_REFLECT_EDGE: u32 = 294;
    pub const KEY_DIGITS: u32 = 295;
    pub const KEY_DIGIT_STEP: u32 = 296;
    pub const KEY_FLIP_TIME: u32 = 297;
    pub const KEY_LEADING: u32 = 298;
    pub const KEY_FLASH: u32 = 299;
    pub const KEY_FLASH_LEVEL: u32 = 300;
    pub const CMD_FILL: u32 = 64;
    pub const CMD_STAMP: u32 = 65;
    pub const CMD_COMMIT: u32 = 66;
    pub const CMD_SHOW: u32 = 67;
    pub const CMD_PLACE: u32 = 68;
    pub const CMD_RESTORE: u32 = 69;
    pub const CMD_ENABLE: u32 = 70;
    pub const CMD_SHAKE: u32 = 71;
    pub const CMD_EMIT: u32 = 72;
    pub const CMD_PLAY: u32 = 73;
    pub const CMD_SWING: u32 = 74;
    pub const CMD_ARM: u32 = 75;
    pub const CMD_CUE: u32 = 76;
    pub const CMD_LIGHT: u32 = 77;
    pub const CMD_FLASH: u32 = 78;
    pub const CMD_VALUE: u32 = 79;
    pub const CMD_FRAME: u32 = 80;
    pub const STAMP_BASE: u32 = 0;
    pub const STAMP_SHADOW: u32 = 1;
    pub const STAMP_OVER: u32 = 2;
    pub const FRAMES_FIXED: u32 = 0;
    pub const FRAMES_ANGLE: u32 = 1;
    pub const FRAMES_TIME: u32 = 2;
    pub const FRAMES_RANGE: u32 = 3;
    pub const SWING_AUTO: u32 = 0;
    pub const SWING_FORE: u32 = 1;
    pub const SWING_BACK: u32 = 2;
    pub const SWING_SERVE: u32 = 3;
    pub const CUBE_PX: usize = 0;
    pub const CUBE_NX: usize = 1;
    pub const CUBE_PY: usize = 2;
    pub const CUBE_NY: usize = 3;
    pub const CUBE_PZ: usize = 4;
    pub const CUBE_NZ: usize = 5;
    pub const EVENT_FALLEN: u32 = 16;
    pub const EVENT_STRIKE: u32 = 17;
    pub const EVENT_WHIFF: u32 = 18;
    pub const FEEDBACK_VIBRATE: u32 = 1;
    pub const FEEDBACK_TONE: u32 = 2;
    pub const FEEDBACK_WORDS: usize = 4;
    pub const FEEDBACK_MAX: usize = 32;
}
