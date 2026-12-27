// GENERATED — do not edit; run `bun contracts/spec/gen-rust.ts`.
pub use pocketjs_core::spec::{btn, prop, Display, NodeType};

pub const NUMERIC_TYPES: &[&str] = &["i8", "i16", "i32", "i64", "u8", "u16", "u32", "u64", "usize", "f32", "f64"];
pub const BUILTINS: &[&str] = &["len", "trunc", "floor", "ceil", "round", "idiv", "imod", "min", "max", "abs", "clamp", "fixed", "i8", "i16", "i32", "i64", "u8", "u16", "u32", "u64", "usize", "f32", "f64", "sqrt", "sin", "cos", "tan", "asin", "acos", "atan", "exp", "log", "atan2", "pow", "hypot", "fill", "push", "pop", "insert", "removeAt", "clear", "truncate", "fillRange", "copyRange", "fillRect", "copyRect", "codePoints", "fromCodePoint", "embedBytes"];
pub const HOST_ELEMENTS: &[(&str, u8)] = &[
    ("View", 0),
    ("Text", 1),
    ("Image", 2),
];
pub const STYLE_PROPS: &[(&str, u8, &str)] = &[
    ("width", 1, "f32"),
    ("height", 2, "f32"),
    ("minW", 3, "f32"),
    ("minH", 4, "f32"),
    ("maxW", 5, "f32"),
    ("maxH", 6, "f32"),
    ("paddingT", 8, "f32"),
    ("paddingR", 9, "f32"),
    ("paddingB", 10, "f32"),
    ("paddingL", 11, "f32"),
    ("marginT", 12, "f32"),
    ("marginR", 13, "f32"),
    ("marginB", 14, "f32"),
    ("marginL", 15, "f32"),
    ("gap", 16, "f32"),
    ("flexDir", 17, "i32"),
    ("justify", 18, "i32"),
    ("align", 19, "i32"),
    ("grow", 20, "f32"),
    ("shrink", 21, "f32"),
    ("basis", 22, "f32"),
    ("flexWrap", 23, "i32"),
    ("posType", 24, "i32"),
    ("insetT", 25, "f32"),
    ("insetR", 26, "f32"),
    ("insetB", 27, "f32"),
    ("insetL", 28, "f32"),
    ("display", 29, "i32"),
    ("overflow", 30, "i32"),
    ("zIndex", 31, "i32"),
    ("hitPass", 32, "i32"),
    ("contain", 33, "i32"),
    ("bgColor", 64, "u32"),
    ("gradFrom", 65, "u32"),
    ("gradTo", 66, "u32"),
    ("gradDir", 67, "i32"),
    ("radius", 68, "f32"),
    ("opacity", 69, "f32"),
    ("borderColor", 70, "u32"),
    ("borderWidth", 71, "f32"),
    ("shadow", 72, "i32"),
    ("bevelOuterLight", 77, "u32"),
    ("bevelOuterDark", 78, "u32"),
    ("bevelInnerLight", 79, "u32"),
    ("bevelInnerDark", 80, "u32"),
    ("bevelWidth", 81, "f32"),
    ("gradVia", 82, "u32"),
    ("gradViaPos", 83, "f32"),
    ("cursor", 84, "i32"),
    ("textColor", 96, "u32"),
    ("fontSlot", 97, "i32"),
    ("textAlign", 98, "i32"),
    ("lineHeight", 99, "f32"),
    ("tracking", 100, "f32"),
    ("textWrap", 101, "i32"),
    ("textGroup", 102, "i32"),
    ("translateX", 128, "f32"),
    ("translateY", 129, "f32"),
    ("scale", 130, "f32"),
    ("rotate", 131, "f32"),
    ("scaleX", 132, "f32"),
    ("scaleY", 133, "f32"),
    ("originX", 134, "f32"),
    ("originY", 135, "f32"),
    ("rotateX", 136, "f32"),
    ("rotateY", 137, "f32"),
    ("translateZ", 138, "f32"),
    ("perspective", 139, "f32"),
    ("arcStart", 140, "f32"),
    ("arcSweep", 141, "f32"),
    ("arcWidth", 142, "f32"),
    ("skewX", 143, "f32"),
];
pub const HOST_ATTRIBUTES: &[(&str, &[&str])] = &[
    ("View", &["class", "style", "focusable", "debug-name"]),
    ("Text", &["class", "style"]),
    ("Image", &["class", "src"]),
];
pub const HOST_EVENTS: &[(&str, &[&str])] = &[
    ("View", &["press"]),
    ("Text", &[]),
    ("Image", &[]),
];
pub const BUILTIN_SIGNATURES: &[(&str, &[&str], &str, &str)] = &[
    ("len", &["string | T[]"], "i32", "none"),
    ("trunc", &["float"], "i32", "float"),
    ("floor", &["float"], "i32", "float"),
    ("ceil", &["float"], "i32", "float"),
    ("round", &["float"], "i32", "float"),
    ("idiv", &["T", "T"], "T", "integer"),
    ("imod", &["T", "T"], "T", "integer"),
    ("min", &["T", "T"], "T", "same"),
    ("max", &["T", "T"], "T", "same"),
    ("abs", &["T"], "T", "same"),
    ("clamp", &["T", "T", "T"], "T", "same"),
    ("fixed", &["float", "i32"], "string", "float"),
];
pub mod relative_axis {
    pub const PRIMARY: u8 = 0;
    pub const SECONDARY: u8 = 1;
    pub const PER_DEGREE: i32 = 1000;
    pub const PER_TURN: i32 = 360000;
}
pub mod motion {
    pub const GRAVITY_DIRECTION: u8 = 0;
    pub const INCLINATION: u8 = 1;
    pub const LINEAR_ACCELERATION: u8 = 2;
    pub const ROTATION_RATE: u8 = 3;
    pub const ORIENTATION: u8 = 4;
    pub const HEADING: u8 = 5;
    pub const SCREEN_ROTATION: u8 = 6;
    pub const TILT: u8 = 7;
    pub const ANGLES: u8 = 8;
    pub const VALUES: usize = 9;
    pub const VALUE_LEVELS: [u8; VALUES] = [1, 1, 2, 2, 2, 3, 1, 1, 2];
    pub mod level {
        pub const GRAVITY: u8 = 1;
        pub const INERTIAL: u8 = 2;
        pub const GEOMAGNETIC: u8 = 3;
    }
    pub mod quality {
        pub const UNAVAILABLE: u8 = 0;
        pub const UNRELIABLE: u8 = 1;
        pub const LOW: u8 = 2;
        pub const MEDIUM: u8 = 3;
        pub const HIGH: u8 = 4;
    }
    pub mod reference_frame {
        pub const DEVICE: u8 = 0;
        pub const LOCAL: u8 = 1;
        pub const MAGNETIC_NORTH: u8 = 2;
        pub const TRUE_NORTH: u8 = 3;
    }
}
pub const UNIT_TYPES: &[(&str, &str)] = &[
    ("Px", "f32"),
    ("Ms", "f32"),
    ("Deg", "f32"),
    ("Color", "u32"),
];
pub const STYLE_UNITS: &[(&str, &str)] = &[
    ("width", "Px"),
    ("height", "Px"),
    ("minW", "Px"),
    ("minH", "Px"),
    ("maxW", "Px"),
    ("maxH", "Px"),
    ("paddingT", "Px"),
    ("paddingR", "Px"),
    ("paddingB", "Px"),
    ("paddingL", "Px"),
    ("marginT", "Px"),
    ("marginR", "Px"),
    ("marginB", "Px"),
    ("marginL", "Px"),
    ("gap", "Px"),
    ("basis", "Px"),
    ("insetT", "Px"),
    ("insetR", "Px"),
    ("insetB", "Px"),
    ("insetL", "Px"),
    ("bgColor", "Color"),
    ("gradFrom", "Color"),
    ("gradTo", "Color"),
    ("radius", "Px"),
    ("borderColor", "Color"),
    ("borderWidth", "Px"),
    ("bevelOuterLight", "Color"),
    ("bevelOuterDark", "Color"),
    ("bevelInnerLight", "Color"),
    ("bevelInnerDark", "Color"),
    ("bevelWidth", "Px"),
    ("gradVia", "Color"),
    ("textColor", "Color"),
    ("lineHeight", "Px"),
    ("tracking", "Px"),
    ("translateX", "Px"),
    ("translateY", "Px"),
    ("rotate", "Deg"),
    ("rotateX", "Deg"),
    ("rotateY", "Deg"),
    ("translateZ", "Px"),
    ("perspective", "Px"),
    ("arcStart", "Deg"),
    ("arcSweep", "Deg"),
    ("arcWidth", "Px"),
    ("skewX", "Deg"),
];
pub const INPUT_ELEMENTS: &[(&str, &[&str], &[&str])] = &[
    ("ActionHandler", &["button", "active", "latched", "holdMs", "repeatMs"], &["press", "hold", "release"]),
    ("AxisHandler", &["axis", "active"], &["delta"]),
    ("MotionHandler", &["value", "minQuality", "active"], &["update"]),
];
