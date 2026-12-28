//! A draw passes over subtrees that are nowhere near the clip. Whatever
//! changes in a tree, it has to leave the DrawList a walk of every node
//! leaves, and the same node under the pointer.
#![cfg(feature = "counters")]

use pocketjs_core::spec::{self, prop};
use pocketjs_core::Ui;

/// xorshift32: the same trees on every run.
struct Rng(u32);
impl Rng {
    fn next(&mut self) -> u32 {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 17;
        self.0 ^= self.0 << 5;
        self.0
    }
    fn below(&mut self, n: u32) -> u32 {
        self.next() % n
    }
    fn between(&mut self, from: i32, to: i32) -> f64 {
        (from + self.below((to - from) as u32) as i32) as f64
    }
    fn one_in(&mut self, n: u32) -> bool {
        self.below(n) == 0
    }
}

/// Slot 0: 'a' to 'd' in 5x8 cells, 9 px a line.
fn atlas() -> Vec<u8> {
    let mut bytes = Vec::new();
    bytes.extend_from_slice(&spec::font_atlas::MAGIC.to_le_bytes());
    bytes.extend_from_slice(&spec::font_atlas::VERSION.to_le_bytes());
    bytes.extend_from_slice(&4u16.to_le_bytes());
    bytes.extend_from_slice(&[5, 8, 6, 9, 0, 0, 1, 0]);
    for (gid, cp) in b"abcd".iter().enumerate() {
        bytes.extend_from_slice(&(*cp as u32).to_le_bytes());
        bytes.extend_from_slice(&(gid as u16).to_le_bytes());
        bytes.extend_from_slice(&[5, 0]);
    }
    bytes.extend_from_slice(&[255; 4 * 5 * 8]);
    bytes
}

const LINES: [&str; 5] = ["a", "ab ba", "abc\ncd", "a\nb\nc\nd\na\nb", ""];

fn change(ui: &mut Ui, rng: &mut Rng, id: i32, is_text: bool) {
    match rng.below(if is_text { 16 } else { 14 }) {
        0 | 1 => ui.set_prop(id, prop::INSET_T, rng.between(-400, 900)),
        2 => ui.set_prop(id, prop::INSET_L, rng.between(-300, 400)),
        3 => ui.set_prop(id, prop::HEIGHT, rng.between(0, 260)),
        // A full height, or a bottom inset, follows the parent's size.
        4 if rng.one_in(2) => ui.set_prop(id, prop::HEIGHT, -1.0),
        4 => {
            ui.set_prop(id, prop::INSET_T, f64::NAN);
            ui.set_prop(id, prop::INSET_B, rng.between(-300, 300));
        }
        5 => ui.set_prop(id, prop::TRANSLATE_Y, rng.between(-700, 700)),
        6 => ui.set_prop(id, prop::OVERFLOW, rng.below(2) as f64),
        7 => ui.set_prop(id, prop::DISPLAY, f64::from(rng.one_in(3))),
        8 => ui.set_prop(id, prop::SHADOW, rng.below(4) as f64),
        9 => ui.set_prop(id, prop::SCALE, [1.0, 1.0, 0.5, 2.0][rng.below(4) as usize]),
        10 => ui.set_prop(id, prop::ROTATE, [0.0, 0.0, 45.0, 90.0][rng.below(4) as usize]),
        11 => ui.set_prop(id, prop::OPACITY, [1.0, 0.5, 0.0][rng.below(3) as usize]),
        12 => {
            let to = rng.between(-300, 700);
            ui.animate(id, prop::TRANSLATE_Y, to, 60, 0, 0);
        }
        13 => ui.set_prop(id, prop::PERSPECTIVE, if rng.one_in(6) { 300.0 } else { 0.0 }),
        14 => ui.set_prop(id, prop::LINE_HEIGHT, rng.between(4, 30)),
        _ => ui.set_text(id, LINES[rng.below(5) as usize]),
    }
}

/// Grow, change and take apart one tree; compare every draw with a full walk.
fn session(seed: u32, contain: f64) {
    let mut rng = Rng(seed);
    let mut ui = Ui::new();
    ui.set_viewport(240.0, 160.0);
    assert!(ui.load_font_atlas(&atlas()));
    let page = ui.create_node(spec::NodeType::View as u8);
    for (p, v) in [(prop::WIDTH, 240.0), (prop::HEIGHT, 160.0), (prop::CONTAIN, contain)] {
        ui.set_prop(page, p, v);
    }
    ui.insert_before(spec::ROOT_ID, page, 0);
    let mut nodes = vec![(page, false)];
    for step in 0..220 {
        for _ in 0..1 + rng.below(3) {
            match rng.below(5) {
                0 | 1 if nodes.len() < 120 => {
                    let is_text = rng.one_in(3);
                    let kind = if is_text { spec::NodeType::Text } else { spec::NodeType::View };
                    let id = ui.create_node(kind as u8);
                    ui.set_prop(id, prop::POS_TYPE, 1.0);
                    ui.set_prop(id, prop::INSET_T, rng.between(-200, 700));
                    if is_text {
                        ui.set_text(id, LINES[rng.below(4) as usize]);
                        ui.set_prop(id, prop::TEXT_COLOR, 0xffff_ffffu32 as f64);
                    } else {
                        ui.set_prop(id, prop::WIDTH, rng.between(1, 200));
                        ui.set_prop(id, prop::HEIGHT, rng.between(1, 200));
                        ui.set_prop(id, prop::BG_COLOR, (0xff00_0000 | rng.next()) as f64);
                    }
                    let views: Vec<i32> =
                        nodes.iter().filter(|(_, text)| !text).map(|&(id, _)| id).collect();
                    let parent = views[rng.below(views.len() as u32) as usize];
                    ui.insert_before(parent, id, 0);
                    nodes.push((id, is_text));
                }
                2 if nodes.len() > 40 => {
                    let (id, _) = nodes[1 + rng.below(nodes.len() as u32 - 1) as usize];
                    ui.destroy_node(id);
                    nodes.retain(|&(id, _)| ui.node_exists(id));
                }
                3 if nodes.len() > 3 => {
                    // Moved under another view; a cycle is refused.
                    let (id, _) = nodes[1 + rng.below(nodes.len() as u32 - 1) as usize];
                    let (to, text) = nodes[rng.below(nodes.len() as u32) as usize];
                    if !text {
                        ui.insert_before(to, id, 0);
                    }
                }
                _ => {
                    let (id, text) = nodes[rng.below(nodes.len() as u32) as usize];
                    if id != page {
                        change(&mut ui, &mut rng, id, text);
                    }
                }
            }
        }
        if step == 150 {
            ui.set_viewport(120.0, 300.0);
        }
        ui.tick();
        let words = ui.draw().words.clone();
        let points: Vec<(f32, f32)> = (0..12)
            .map(|_| (rng.between(0, 240) as f32, rng.between(0, 160) as f32))
            .collect();
        let hits: Vec<i32> = points.iter().map(|&(x, y)| ui.hit_test(x, y)).collect();
        ui.walk_everything(true);
        assert_eq!(words, ui.draw().words, "seed {seed}, step {step}: DrawList");
        let all: Vec<i32> = points.iter().map(|&(x, y)| ui.hit_test(x, y)).collect();
        assert_eq!(hits, all, "seed {seed}, step {step}: hits at {points:?}");
        ui.walk_everything(false);
    }
}

/// A message of 400 paragraphs, 20 px each, in a window of 160: scrolling it
/// costs what the window and its surroundings hold.
#[test]
fn a_long_text_costs_what_shows() {
    let mut ui = Ui::new();
    ui.set_viewport(240.0, 160.0);
    assert!(ui.load_font_atlas(&atlas()));
    let boxed = |ui: &mut Ui, parent: i32, kind: spec::NodeType, y: f64, h: f64| {
        let id = ui.create_node(kind as u8);
        for (p, v) in [(prop::POS_TYPE, 1.0), (prop::INSET_T, y), (prop::WIDTH, 240.0), (prop::HEIGHT, h)] {
            ui.set_prop(id, p, v);
        }
        ui.insert_before(parent, id, 0);
        id
    };
    let window = boxed(&mut ui, spec::ROOT_ID, spec::NodeType::View, 0.0, 160.0);
    ui.set_prop(window, prop::CONTAIN, spec::Contain::Placed as u8 as f64);
    ui.set_prop(window, prop::OVERFLOW, 1.0);
    let content = boxed(&mut ui, window, spec::NodeType::View, 0.0, 8000.0);
    let message = boxed(&mut ui, content, spec::NodeType::View, 0.0, 8000.0);
    for i in 0..400 {
        let text = boxed(&mut ui, message, spec::NodeType::Text, i as f64 * 20.0, 20.0);
        ui.set_text(text, "abcd");
        ui.set_prop(text, prop::TEXT_COLOR, 0xffff_ffffu32 as f64);
    }
    ui.tick();
    ui.draw();
    ui.take_walked_nodes();
    for step in 0..100 {
        ui.set_prop(content, prop::TRANSLATE_Y, step as f64 * -70.0);
        ui.tick();
        ui.draw();
        let walked = ui.take_walked_nodes();
        assert!(walked < 32, "step {step} walked {walked} nodes");
    }
}

#[test]
fn a_solved_tree_draws_and_hits_like_a_full_walk() {
    for seed in 1..=40 {
        session(seed * 0x9e37, spec::Contain::None as u8 as f64);
    }
}

#[test]
fn a_placed_tree_draws_and_hits_like_a_full_walk() {
    for seed in 1..=40 {
        session(seed * 0x79b9, spec::Contain::Placed as u8 as f64);
    }
}

/// A box at the bottom of one that shrinks comes into view with it.
#[test]
fn what_follows_a_parent_is_measured_again() {
    let mut ui = Ui::new();
    ui.set_viewport(240.0, 160.0);
    let add = |ui: &mut Ui, parent: i32, props: &[(u8, f64)]| {
        let id = ui.create_node(spec::NodeType::View as u8);
        for &(p, v) in props {
            ui.set_prop(id, p, v);
        }
        ui.insert_before(parent, id, 0);
        id
    };
    for contain in [spec::Contain::None, spec::Contain::Placed] {
        let page = add(
            &mut ui,
            spec::ROOT_ID,
            &[(prop::WIDTH, 240.0), (prop::HEIGHT, 160.0), (prop::CONTAIN, contain as u8 as f64)],
        );
        let pane = add(
            &mut ui,
            page,
            &[(prop::POS_TYPE, 1.0), (prop::INSET_T, 0.0), (prop::WIDTH, 100.0), (prop::HEIGHT, 1000.0)],
        );
        add(
            &mut ui,
            pane,
            &[
                (prop::POS_TYPE, 1.0),
                (prop::INSET_B, 5.0),
                (prop::WIDTH, 20.0),
                (prop::HEIGHT, 10.0),
                (prop::BG_COLOR, 0xff00_ff00u32 as f64),
            ],
        );
        ui.tick();
        assert!(ui.draw().words.is_empty(), "{contain:?}: 985 px down");
        ui.set_prop(pane, prop::HEIGHT, 100.0);
        ui.tick();
        assert!(!ui.draw().words.is_empty(), "{contain:?}: 85 px down");
        ui.destroy_node(page);
    }
}

/// An AbsoluteLeaf anchored by bottom/right insets moves when its parent
/// resizes without its own props changing; place_absolute must call mark_ink
/// so draw culling and hit testing see the new position.
#[test]
fn absolute_leaf_updates_ink_for_draw_and_hit_test_on_parent_resize() {
    let mut ui = Ui::new();
    ui.set_viewport(240.0, 160.0);
    let page = ui.create_node(spec::NodeType::View as u8);
    for (p, v) in [
        (prop::POS_TYPE, 1.0),
        (prop::INSET_L, 0.0),
        (prop::INSET_T, 0.0),
        (prop::WIDTH, 240.0),
        (prop::HEIGHT, 1000.0),
    ] {
        ui.set_prop(page, p, v);
    }
    ui.insert_before(spec::ROOT_ID, page, 0);

    let leaf = ui.create_node(spec::NodeType::View as u8);
    for (p, v) in [
        (prop::POS_TYPE, 1.0),
        (prop::INSET_R, 10.0),
        (prop::INSET_B, 10.0),
        (prop::WIDTH, 30.0),
        (prop::HEIGHT, 20.0),
        (prop::BG_COLOR, 0xff00_ff00u32 as f64),
    ] {
        ui.set_prop(leaf, p, v);
    }
    ui.insert_before(page, leaf, 0);
    ui.tick();
    assert_eq!(ui.layout_counters().taffy_nodes, 2, "leaf stays on AbsoluteLeaves fast path");
    assert!(ui.draw().words.is_empty(), "initially offscreen at y=970");
    assert_eq!(ui.hit_test(215.0, 80.0), 0);

    // Shrinking the parent moves the bottom-anchored leaf into view at (200, 70).
    ui.set_prop(page, prop::HEIGHT, 100.0);
    ui.tick();
    let culled = ui.draw().words.clone();
    assert!(!culled.is_empty(), "moved absolute leaf must not stay culled");
    assert_eq!(ui.hit_test(215.0, 80.0), leaf);
    ui.walk_everything(true);
    assert_eq!(culled, ui.draw().words);
    assert_eq!(ui.hit_test(215.0, 80.0), leaf);
    ui.walk_everything(false);

    // Moving the absolute leaf in-place via restyle also updates Ink.
    ui.set_prop(leaf, prop::INSET_B, 500.0);
    ui.tick();
    assert!(ui.draw().words.is_empty(), "leaf moved offscreen above viewport");
    assert_eq!(ui.hit_test(215.0, 80.0), 0);
    ui.set_prop(leaf, prop::INSET_B, 10.0);
    ui.tick();
    assert_eq!(ui.hit_test(215.0, 80.0), leaf);
}
