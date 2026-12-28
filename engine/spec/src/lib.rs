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
/// The first slot an application binds; the ones before are the framework's.
pub const APP_FONT_SLOT_FIRST: usize = 24;
/// The slot of the first system face in GLYPH_RUN, and how many there are.
pub const SYSTEM_FONT_SLOT: usize = 64;
pub const SYSTEM_FONT_SLOTS: usize = 32;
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
    pub const HAS_SYSTEM_FONT: u8 = 64;
    pub const SET_POINTS: u8 = 65;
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
    pub const TEXT_GROUP: u8 = 102;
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
    0x01, 0x02, 0x02, 0x00, 0x00, 0x02, 0x02, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff,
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

/// layout containment (Strict: own layout root; Baked: Strict plus build-time rects; Placed: rects from each node's own insets and size).
#[repr(u8)]
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Contain {
    None = 0,
    Strict = 1,
    Baked = 2,
    Placed = 3,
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

/// Portable texture pixel formats (little-endian storage; channel order
/// preserves zero-copy PSP GE DMA while naming bit order explicitly).
/// `INDEXED8` uploads as: 1024-byte palette (256 x RGBA8), then
/// w*h index bytes.
/// Grayscale hosts also accept GRAY8 (Y), GRAY_ALPHA8 (Y, straight alpha)
/// and A8 (white with alpha). These are independent of surface formats.
pub mod tex_format {
    pub const RGBA8: u32 = 0;
    pub const BGR565: u32 = 1;
    pub const ABGR4444: u32 = 2;
    pub const INDEXED8: u32 = 3;
    pub const RGB565: u32 = 4;
    pub const GRAY8: u32 = 5;
    pub const GRAY_ALPHA8: u32 = 6;
    pub const A8: u32 = 7;
    /// Bytes per texel, excluding the palette of an indexed texture.
    pub const fn bytes_per_pixel(format: u32) -> Option<usize> {
        match format {
            INDEXED8 | GRAY8 | A8 => Some(1),
            BGR565 | RGB565 | ABGR4444 | GRAY_ALPHA8 => Some(2),
            RGBA8 => Some(4),
            _ => None,
        }
    }
}

/// IMG entry flags (framework/compiler/pak.ts IMG entry byte 5; v1 wrote 0).
pub mod img {
    pub const FLAG_RLE: u8 = 1; // pixel stream is PackBits-RLE
    pub const FLAG_LINEAR: u8 = 2; // bilinear sampling
    pub const FLAG_QOI: u8 = 4; // RGBA8 pixel stream is a QOI chunk stream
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

/// Font pack (the system font's glyphs): full layout in font-pack.ts.
pub mod font_pack {
    pub const MAGIC: u32 = 0x4b504650; // 'PFPK' LE
    pub const VERSION: u16 = 1;
    pub const HEADER_SIZE: usize = 16;
    pub const STRIKE_SIZE: usize = 32;
    pub const FLAG_BOLD: u8 = 1;
    pub const PAGE_COUNT: usize = 4352;
    pub const BLOCK_BYTES: usize = 516;
    pub const RECORD_HEAD: usize = 5;
    pub const RECORD_ALIGN: usize = 4;
    pub const MAX_STRIKES: usize = 16;
    pub const STATE_LOW: u32 = 8388608;
    pub const MODEL_TOTAL: u32 = 4096;
    /// The share of MODEL_TOTAL below each level, by context.
    pub static MODEL: [[u16; 16]; 144] = [
        [0, 3943, 3986, 4009, 4028, 4044, 4054, 4064, 4071, 4077, 4083, 4088, 4089, 4092, 4094, 4095],
        [0, 3993, 4021, 4037, 4050, 4060, 4067, 4074, 4079, 4084, 4087, 4090, 4091, 4093, 4094, 4095],
        [0, 4041, 4048, 4052, 4056, 4067, 4071, 4078, 4079, 4086, 4087, 4091, 4092, 4093, 4094, 4095],
        [0, 3367, 3555, 3673, 3769, 3859, 3924, 3982, 4026, 4056, 4076, 4087, 4091, 4093, 4094, 4095],
        [0, 3533, 3673, 3759, 3826, 3894, 3946, 3994, 4034, 4061, 4079, 4088, 4091, 4093, 4094, 4095],
        [0, 3471, 3578, 3579, 3622, 3857, 3942, 3963, 4048, 4069, 4090, 4091, 4092, 4093, 4094, 4095],
        [0, 3703, 3852, 4000, 4052, 4077, 4083, 4087, 4088, 4089, 4090, 4091, 4092, 4093, 4094, 4095],
        [0, 3767, 3899, 4005, 4052, 4077, 4082, 4087, 4088, 4089, 4090, 4091, 4092, 4093, 4094, 4095],
        [0, 3361, 3602, 3603, 3844, 3845, 3846, 3847, 4088, 4089, 4090, 4091, 4092, 4093, 4094, 4095],
        [0, 3159, 3195, 3219, 3243, 3265, 3295, 3326, 3384, 3445, 3515, 3607, 3701, 3817, 3954, 4057],
        [0, 3962, 3995, 4013, 4027, 4039, 4048, 4056, 4063, 4069, 4076, 4085, 4089, 4092, 4094, 4095],
        [0, 4043, 4062, 4066, 4072, 4077, 4082, 4083, 4086, 4088, 4089, 4090, 4091, 4093, 4094, 4095],
        [0, 2163, 2284, 2423, 2574, 2644, 2812, 2903, 3151, 3353, 3474, 3661, 3768, 3900, 4013, 4032],
        [0, 3745, 3809, 3850, 3887, 3917, 3946, 3968, 3994, 4016, 4032, 4051, 4062, 4075, 4087, 4092],
        [0, 3450, 3556, 3633, 3694, 3761, 3819, 3880, 3941, 3973, 4005, 4040, 4050, 4069, 4085, 4086],
        [0, 574, 780, 1409, 2087, 2198, 2830, 2937, 3552, 3654, 3765, 3855, 3956, 4034, 4089, 4095],
        [0, 964, 1164, 1898, 2596, 2716, 3304, 3403, 3777, 3856, 3930, 3985, 4045, 4078, 4094, 4095],
        [0, 1521, 1768, 2741, 3249, 3307, 3743, 3801, 3946, 3961, 4005, 4006, 4035, 4093, 4094, 4095],
        [0, 546, 577, 612, 641, 678, 825, 931, 1019, 1483, 1845, 2513, 2775, 3687, 4024, 4065],
        [0, 3316, 3603, 3669, 3704, 3719, 3744, 3764, 3784, 3800, 3834, 3914, 3975, 4042, 4075, 4094],
        [0, 4041, 4066, 4072, 4077, 4080, 4083, 4084, 4086, 4087, 4089, 4091, 4092, 4093, 4094, 4095],
        [0, 615, 781, 868, 938, 1019, 1095, 1192, 1273, 1661, 1744, 2242, 2320, 2938, 3783, 3905],
        [0, 3466, 3602, 3675, 3729, 3775, 3813, 3843, 3873, 3909, 3928, 3970, 3988, 4032, 4079, 4091],
        [0, 3877, 3943, 3976, 4000, 4018, 4036, 4046, 4053, 4064, 4073, 4081, 4086, 4091, 4094, 4095],
        [0, 185, 383, 499, 624, 756, 845, 959, 1049, 1781, 1882, 2604, 2698, 3327, 3944, 4060],
        [0, 973, 1405, 1757, 2061, 2244, 2506, 2637, 2913, 3221, 3312, 3604, 3673, 3889, 4057, 4090],
        [0, 1642, 1947, 2274, 2609, 2731, 3036, 3135, 3417, 3638, 3760, 3874, 3981, 4042, 4065, 4095],
        [0, 1, 2, 43, 105, 106, 107, 108, 129, 130, 131, 132, 133, 174, 277, 380],
        [0, 2667, 2712, 2831, 2890, 2905, 2979, 2994, 3024, 3039, 3040, 3070, 3071, 3072, 3117, 3191],
        [0, 4048, 4065, 4076, 4082, 4085, 4086, 4087, 4088, 4089, 4090, 4091, 4092, 4093, 4094, 4095],
        [0, 18, 21, 50, 64, 66, 80, 81, 101, 141, 145, 172, 178, 219, 307, 354],
        [0, 219, 352, 571, 821, 1140, 1420, 1714, 1977, 2232, 2472, 2718, 2999, 3256, 3522, 3704],
        [0, 3608, 3670, 3692, 3708, 3718, 3730, 3747, 3765, 3802, 3808, 3857, 3862, 3913, 3997, 4000],
        [0, 57, 60, 134, 189, 192, 261, 265, 328, 391, 394, 443, 457, 520, 604, 642],
        [0, 351, 535, 847, 1122, 1380, 1618, 1870, 2118, 2359, 2598, 2851, 3119, 3385, 3642, 3811],
        [0, 3393, 3448, 3541, 3611, 3636, 3699, 3718, 3779, 3842, 3859, 3921, 3933, 3992, 4046, 4055],
        [0, 1242, 1428, 1957, 2442, 2530, 3057, 3132, 3681, 3784, 3839, 3912, 3940, 4000, 4063, 4072],
        [0, 3709, 3748, 3826, 3902, 3922, 3982, 3997, 4037, 4052, 4061, 4072, 4076, 4083, 4090, 4092],
        [0, 3901, 3940, 3978, 4027, 4036, 4054, 4061, 4078, 4081, 4084, 4087, 4088, 4090, 4094, 4095],
        [0, 730, 854, 1253, 1636, 1727, 2122, 2211, 2656, 2832, 3057, 3332, 3633, 3861, 4027, 4080],
        [0, 3307, 3431, 3549, 3649, 3712, 3795, 3839, 3897, 3937, 3977, 4016, 4049, 4073, 4089, 4093],
        [0, 3557, 3686, 3754, 3815, 3851, 3894, 3926, 3976, 4012, 4037, 4055, 4080, 4087, 4088, 4095],
        [0, 1147, 1273, 1864, 2433, 2514, 3153, 3219, 3868, 3945, 3995, 4034, 4050, 4072, 4088, 4092],
        [0, 3658, 3787, 3939, 3997, 4018, 4054, 4062, 4078, 4083, 4087, 4089, 4090, 4091, 4094, 4095],
        [0, 3815, 3860, 4083, 4084, 4085, 4086, 4087, 4088, 4089, 4090, 4091, 4092, 4093, 4094, 4095],
        [0, 188, 222, 331, 408, 426, 516, 536, 637, 671, 682, 707, 739, 830, 1131, 2230],
        [0, 3039, 3128, 3244, 3352, 3390, 3487, 3519, 3680, 3712, 3744, 3773, 3818, 3858, 3910, 3988],
        [0, 2670, 3576, 3882, 3992, 4012, 4030, 4038, 4047, 4051, 4054, 4058, 4060, 4063, 4066, 4075],
        [0, 190, 222, 332, 442, 468, 590, 628, 759, 827, 884, 961, 1203, 1635, 2241, 3287],
        [0, 1388, 1482, 1787, 2119, 2177, 2512, 2564, 2909, 2991, 3043, 3119, 3182, 3266, 3367, 3457],
        [0, 2306, 3195, 3525, 3681, 3749, 3813, 3862, 3904, 3937, 3966, 3994, 4018, 4039, 4054, 4072],
        [0, 66, 100, 241, 423, 471, 706, 884, 1125, 1320, 1567, 1683, 1789, 1930, 2379, 3545],
        [0, 544, 727, 1417, 2080, 2193, 2807, 2937, 3498, 3594, 3686, 3740, 3800, 3860, 3935, 4049],
        [0, 984, 1503, 2400, 2948, 3222, 3523, 3644, 3748, 3793, 3860, 3919, 3960, 3998, 4030, 4081],
        [0, 9, 10, 36, 96, 241, 794, 1087, 1380, 2356, 2811, 3173, 3441, 3705, 3794, 3922],
        [0, 391, 728, 928, 1127, 1282, 1433, 1594, 1724, 1845, 1898, 2048, 2115, 2414, 3030, 3313],
        [0, 1220, 2141, 2505, 3092, 3640, 3806, 3958, 3974, 3983, 3988, 3994, 3997, 4003, 4014, 4029],
        [0, 67, 89, 132, 169, 189, 239, 269, 323, 385, 439, 536, 679, 919, 1127, 1665],
        [0, 874, 1010, 1297, 1591, 1660, 2034, 2093, 2515, 2634, 2692, 2802, 2869, 3004, 3164, 3318],
        [0, 2608, 3051, 3175, 3296, 3392, 3465, 3507, 3567, 3598, 3633, 3671, 3713, 3762, 3829, 3950],
        [0, 11, 24, 40, 57, 75, 94, 115, 136, 206, 255, 356, 506, 701, 860, 1369],
        [0, 174, 307, 441, 586, 683, 838, 955, 1145, 1509, 1656, 2016, 2175, 2560, 2913, 3266],
        [0, 958, 1295, 1650, 1960, 2138, 2511, 2631, 2964, 3220, 3321, 3535, 3608, 3767, 3842, 3972],
        [0, 1, 2, 3, 4, 5, 122, 123, 124, 241, 242, 243, 244, 478, 946, 1531],
        [0, 1, 3, 83, 131, 133, 190, 195, 265, 392, 394, 428, 430, 464, 561, 645],
        [0, 54, 89, 1130, 2016, 2047, 3074, 3092, 3951, 3962, 3965, 3967, 3968, 3970, 3972, 3975],
        [0, 5, 6, 12, 20, 21, 33, 34, 46, 60, 63, 69, 70, 79, 92, 109],
        [0, 4, 25, 78, 126, 162, 219, 258, 326, 409, 463, 530, 596, 683, 804, 974],
        [0, 172, 664, 1415, 1981, 2109, 2570, 2634, 3040, 3093, 3157, 3222, 3310, 3409, 3525, 3718],
        [0, 13, 14, 27, 46, 49, 74, 75, 97, 120, 124, 133, 135, 145, 163, 176],
        [0, 4, 7, 90, 177, 197, 314, 342, 460, 576, 620, 704, 765, 863, 977, 1133],
        [0, 67, 86, 880, 1689, 1772, 2565, 2652, 3346, 3421, 3511, 3570, 3652, 3729, 3790, 3885],
        [0, 271, 431, 523, 620, 726, 799, 904, 986, 1681, 1775, 2484, 2544, 3248, 4036, 4057],
        [0, 2855, 3071, 3215, 3329, 3398, 3486, 3526, 3622, 3739, 3764, 3879, 3894, 3990, 4085, 4092],
        [0, 3883, 3930, 3961, 3987, 3999, 4019, 4024, 4049, 4067, 4070, 4084, 4088, 4090, 4094, 4095],
        [0, 196, 288, 341, 401, 470, 512, 577, 628, 1159, 1244, 1850, 1948, 2669, 3513, 3940],
        [0, 2830, 3033, 3169, 3278, 3358, 3447, 3499, 3589, 3684, 3725, 3822, 3857, 3944, 4035, 4078],
        [0, 3561, 3728, 3825, 3884, 3935, 3970, 3992, 4019, 4043, 4052, 4067, 4074, 4079, 4094, 4095],
        [0, 254, 350, 395, 455, 503, 528, 552, 570, 1254, 1382, 2130, 2233, 3057, 3866, 4057],
        [0, 3207, 3413, 3565, 3643, 3675, 3737, 3750, 3804, 3870, 3885, 3939, 3954, 4017, 4079, 4090],
        [0, 3782, 3912, 4020, 4042, 4064, 4065, 4066, 4067, 4068, 4069, 4070, 4071, 4072, 4094, 4095],
        [0, 37, 63, 77, 94, 107, 128, 155, 198, 321, 403, 620, 774, 1089, 1487, 2272],
        [0, 810, 1106, 1260, 1419, 1531, 1673, 1769, 2072, 2272, 2372, 2594, 2693, 2935, 3227, 3523],
        [0, 2516, 3021, 3172, 3349, 3508, 3583, 3639, 3688, 3725, 3753, 3793, 3823, 3863, 3909, 3997],
        [0, 53, 81, 101, 123, 146, 172, 199, 231, 355, 395, 526, 586, 741, 916, 1311],
        [0, 752, 855, 940, 1033, 1089, 1191, 1242, 1370, 1690, 1735, 2113, 2160, 2528, 3026, 3145],
        [0, 2206, 2682, 2878, 3084, 3269, 3385, 3472, 3552, 3618, 3669, 3733, 3779, 3844, 3926, 3992],
        [0, 19, 38, 96, 152, 188, 245, 278, 329, 389, 543, 732, 1247, 1837, 2282, 3159],
        [0, 448, 651, 1280, 1838, 1983, 2475, 2596, 3003, 3111, 3225, 3329, 3460, 3616, 3753, 3929],
        [0, 1064, 1396, 2152, 2771, 2979, 3385, 3541, 3701, 3765, 3832, 3877, 3916, 3950, 3981, 4024],
        [0, 1, 2, 97, 145, 764, 765, 1003, 1336, 1384, 1622, 1908, 2241, 2574, 2765, 3384],
        [0, 36, 115, 175, 215, 253, 286, 341, 412, 880, 1011, 1659, 1805, 2603, 3564, 3801],
        [0, 419, 1395, 1843, 2038, 2175, 2308, 2558, 2750, 2895, 3047, 3175, 3199, 3304, 3406, 3491],
        [0, 30, 54, 69, 97, 121, 135, 162, 198, 286, 323, 463, 535, 708, 1043, 2309],
        [0, 313, 382, 444, 504, 551, 608, 648, 744, 1139, 1199, 1688, 1763, 2328, 2953, 3157],
        [0, 485, 1211, 1666, 2000, 2209, 2299, 2383, 2469, 2569, 2626, 2742, 2782, 2897, 3020, 3120],
        [0, 6, 13, 20, 28, 36, 43, 51, 59, 87, 104, 143, 175, 316, 658, 1614],
        [0, 51, 105, 151, 193, 232, 271, 318, 374, 556, 635, 822, 943, 1183, 1421, 1684],
        [0, 373, 830, 1195, 1486, 1815, 2097, 2315, 2644, 2893, 3057, 3280, 3350, 3516, 3618, 3682],
        [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 270],
        [0, 1, 2, 3, 4, 8, 10, 16, 21, 29, 30, 43, 55, 121, 302, 457],
        [0, 7, 12, 31, 51, 68, 105, 154, 202, 1095, 1121, 1731, 1754, 2298, 2869, 2920],
        [0, 1, 2, 4, 5, 6, 7, 9, 14, 21, 24, 28, 31, 35, 39, 57],
        [0, 1, 2, 8, 21, 47, 76, 106, 131, 167, 201, 250, 300, 376, 483, 646],
        [0, 9, 25, 126, 293, 525, 734, 925, 1077, 1404, 1506, 1742, 1821, 2034, 2259, 2398],
        [0, 4, 5, 13, 15, 20, 25, 28, 38, 48, 56, 62, 65, 68, 75, 88],
        [0, 1, 2, 4, 7, 12, 20, 31, 48, 72, 101, 147, 176, 232, 290, 346],
        [0, 45, 50, 119, 187, 207, 305, 357, 500, 1161, 1249, 1865, 1967, 2517, 3011, 3183],
        [0, 33, 36, 83, 132, 136, 183, 189, 237, 287, 293, 346, 357, 422, 506, 535],
        [0, 266, 452, 762, 1059, 1382, 1664, 1926, 2173, 2416, 2640, 2876, 3114, 3343, 3586, 3722],
        [0, 3419, 3484, 3590, 3661, 3679, 3735, 3744, 3800, 3854, 3861, 3915, 3919, 3975, 4040, 4043],
        [0, 34, 37, 74, 115, 121, 166, 169, 208, 244, 248, 283, 287, 324, 366, 388],
        [0, 359, 631, 1015, 1383, 1726, 1992, 2229, 2425, 2613, 2782, 2935, 3104, 3273, 3467, 3602],
        [0, 3335, 3443, 3549, 3622, 3670, 3733, 3760, 3804, 3855, 3878, 3917, 3944, 3992, 4039, 4060],
        [0, 77, 83, 150, 172, 175, 197, 198, 240, 262, 263, 269, 272, 278, 279, 280],
        [0, 563, 1005, 1517, 1949, 2303, 2559, 2937, 3075, 3173, 3230, 3281, 3342, 3436, 3490, 3557],
        [0, 3551, 3681, 3777, 3836, 3862, 3910, 3917, 3947, 3988, 3999, 4018, 4019, 4063, 4078, 4085],
        [0, 8, 12, 31, 58, 70, 112, 139, 193, 286, 344, 425, 483, 603, 858, 1310],
        [0, 9, 47, 239, 455, 520, 790, 890, 1171, 1472, 1615, 1890, 2070, 2374, 2733, 3137],
        [0, 47, 179, 917, 1639, 1739, 2528, 2628, 3333, 3414, 3513, 3584, 3677, 3767, 3848, 3977],
        [0, 13, 15, 27, 44, 47, 67, 69, 88, 115, 120, 137, 141, 162, 192, 218],
        [0, 3, 8, 23, 41, 51, 73, 84, 107, 129, 142, 162, 177, 200, 229, 264],
        [0, 216, 329, 1003, 1634, 1741, 2315, 2410, 2830, 2911, 2991, 3052, 3121, 3191, 3255, 3348],
        [0, 4, 6, 18, 39, 43, 64, 71, 87, 101, 107, 113, 116, 124, 129, 137],
        [0, 14, 33, 97, 184, 247, 353, 432, 550, 632, 697, 750, 804, 861, 921, 1013],
        [0, 290, 512, 1340, 2022, 2278, 2788, 2963, 3249, 3360, 3479, 3583, 3690, 3767, 3846, 3989],
        [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 2047, 2048],
        [0, 1, 3, 55, 155, 315, 476, 693, 884, 1125, 1355, 1826, 2027, 2556, 3041, 3199],
        [0, 1, 6, 58, 137, 236, 335, 454, 571, 1290, 1415, 2133, 2260, 2920, 3524, 3708],
        [0, 3, 5, 10, 13, 14, 22, 25, 30, 33, 35, 40, 42, 48, 59, 83],
        [0, 1, 2, 6, 13, 28, 47, 68, 87, 108, 130, 153, 179, 218, 267, 336],
        [0, 64, 77, 188, 315, 408, 600, 710, 914, 1219, 1318, 1595, 1683, 1932, 2147, 2295],
        [0, 1, 2, 4, 6, 7, 11, 13, 15, 21, 23, 32, 35, 46, 60, 67],
        [0, 1, 2, 5, 9, 15, 22, 29, 37, 48, 61, 82, 116, 165, 248, 403],
        [0, 46, 96, 233, 391, 587, 868, 1080, 1393, 1688, 1880, 2093, 2213, 2373, 2498, 2689],
        [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15],
        [0, 1, 2, 3, 4, 5, 7, 8, 12, 16, 51, 99, 284, 609, 1010, 1419],
        [0, 1, 2, 3, 4, 5, 6, 7, 8, 10, 13, 18, 36, 89, 217, 353],
        [0, 6, 7, 8, 9, 10, 11, 12, 18, 24, 25, 31, 32, 38, 51, 64],
        [0, 1, 2, 3, 4, 6, 25, 59, 125, 230, 371, 528, 750, 967, 1220, 1625],
        [0, 1, 2, 3, 4, 6, 16, 33, 63, 107, 168, 235, 327, 419, 535, 705],
        [0, 1, 2, 3, 4, 5, 6, 7, 12, 13, 14, 15, 16, 17, 18, 19],
        [0, 1, 2, 3, 4, 5, 7, 11, 16, 26, 42, 65, 102, 149, 213, 347],
        [0, 4, 5, 15, 30, 33, 55, 75, 100, 131, 173, 214, 278, 356, 444, 589],
    ];
    /// Codepoints that advance one em, ascending.
    pub const WIDE: [(u32, u32); 10] = [
        (0x1100, 0x115f),
        (0x2e80, 0x303e),
        (0x3041, 0xa4cf),
        (0xac00, 0xd7a3),
        (0xf900, 0xfaff),
        (0xfe30, 0xfe4f),
        (0xff01, 0xff60),
        (0xffe0, 0xffe6),
        (0x1f300, 0x1faff),
        (0x20000, 0x3ffff),
    ];
    /// Codepoints that no font draws, inclusive, in order.
    pub const UNSEEN: [(u32, u32); 11] = [
        (0x0, 0x8),
        (0xa, 0x1f),
        (0x7f, 0x9f),
        (0xad, 0xad),
        (0x200b, 0x200f),
        (0x2028, 0x202e),
        (0x2060, 0x206f),
        (0xfe00, 0xfe0f),
        (0xfeff, 0xfeff),
        (0x1f3fb, 0x1f3ff),
        (0xe0000, 0xe0fff),
    ];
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
    pub const EVENT_LAND: u32 = 1;
    pub const EVENT_HIT: u32 = 2;
    pub const EVENT_ENTER: u32 = 3;
    pub const EVENT_LEAVE: u32 = 4;
    pub const EVENT_CLEAR: u32 = 5;
    pub const EVENT_OVERFLOW: u32 = 6;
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
    pub const MAX_VIEWS: usize = 4;
    pub const MAX_POOL: usize = 64;
    pub const MAX_POINTS: usize = 32;
    pub const MAX_TEXTURES: usize = 16;
}
