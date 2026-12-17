//! Damage tracking of `Ui` DrawLists through `pocket_render::damage`.

use pocket_render::damage::*;
use pocketjs_core::{spec, Ui};

fn xy_word(x: i16, y: i16) -> u32 {
    x as u16 as u32 | ((y as u16 as u32) << 16)
}

fn wh_word(w: u16, h: u16) -> u32 {
    w as u32 | ((h as u32) << 16)
}

fn target(width: u32, height: u32, scale: u32) -> DamageTarget {
    DamageTarget::new(width, height, scale, 1)
}

fn frame(left: u32, right: u32) -> Vec<u32> {
    vec![
        spec::draw_op::RECT,
        xy_word(0, 0),
        wh_word(32, 16),
        0xff20_1008,
        spec::draw_op::RECT,
        xy_word(2, 4),
        wh_word(4, 4),
        left,
        spec::draw_op::RECT,
        xy_word(26, 4),
        wh_word(4, 4),
        right,
    ]
}

#[test]
fn first_unchanged_and_disjoint_frames_are_classified() {
    let mut ui = Ui::new();
    ui.set_viewport(32.0, 16.0);
    let previous = frame(0xff00_00ff, 0xff00_ff00);
    let current = frame(0xffff_0000, 0xffff_ffff);
    let mut tracker = DamageTracker::<DEFAULT_DAMAGE_REGIONS>::new();

    let first = tracker.prepare(&ui, &previous, target(32, 16, 1)).unwrap();
    assert!(first.is_full_redraw());
    assert_eq!(first.area(), 32 * 16);
    tracker.commit(&ui, &previous, target(32, 16, 1));

    let unchanged = tracker.prepare(&ui, &previous, target(32, 16, 1)).unwrap();
    assert!(!unchanged.is_full_redraw());
    assert!(unchanged.is_empty());

    let changed = tracker.prepare(&ui, &current, target(32, 16, 1)).unwrap();
    assert!(!changed.is_full_redraw());
    assert_eq!(changed.region_count(), 2);
    assert_eq!(changed.area(), 32);
}

#[test]
fn structure_target_and_invalidation_force_full_redraws() {
    let mut ui = Ui::new();
    ui.set_viewport(16.0, 8.0);
    let previous = vec![
        spec::draw_op::RECT,
        xy_word(1, 1),
        wh_word(3, 3),
        0xff00_00ff,
    ];
    let current = Vec::new();
    let mut tracker = DamageTracker::<DEFAULT_DAMAGE_REGIONS>::new();
    tracker.commit(&ui, &previous, target(16, 8, 1));

    let structural = tracker.prepare(&ui, &current, target(16, 8, 1)).unwrap();
    assert!(structural.is_full_redraw());

    tracker.commit(&ui, &current, target(16, 8, 1));
    tracker.invalidate();
    assert!(tracker
        .prepare(&ui, &current, target(16, 8, 1))
        .unwrap()
        .is_full_redraw());

    tracker.commit(&ui, &current, target(16, 8, 1));
    assert!(tracker
        .prepare(&ui, &current, target(32, 16, 2))
        .unwrap()
        .is_full_redraw());

    tracker.commit(&ui, &current, target(32, 16, 2));
    assert!(tracker
        .prepare(&ui, &current, DamageTarget::new(32, 16, 2, 2),)
        .unwrap()
        .is_full_redraw());
}

#[test]
fn policy_promotes_large_damage_and_rejects_invalid_configuration() {
    let mut ui = Ui::new();
    ui.set_viewport(10.0, 10.0);
    let previous = vec![
        spec::draw_op::RECT,
        xy_word(0, 0),
        wh_word(8, 10),
        0xff00_00ff,
    ];
    let current = vec![
        spec::draw_op::RECT,
        xy_word(0, 0),
        wh_word(8, 10),
        0xff00_ff00,
    ];
    let mut tracker = DamageTracker::<DEFAULT_DAMAGE_REGIONS>::new();
    tracker.commit(&ui, &previous, target(10, 10, 1));
    let plan = tracker
        .prepare(&ui, &current, target(10, 10, 1))
        .unwrap()
        .with_policy(DamagePolicy::new(75))
        .unwrap();
    assert!(plan.is_full_redraw());

    assert_eq!(
        tracker
            .prepare(&ui, &current, target(10, 10, 1))
            .unwrap()
            .with_policy(DamagePolicy::new(0)),
        Err(DamageError::InvalidPolicy)
    );
    let empty_tracker = DamageTracker::<0>::new();
    assert_eq!(
        empty_tracker.prepare(&ui, &current, target(10, 10, 1)),
        Err(DamageError::InvalidCapacity)
    );
}

#[test]
fn malformed_drawlists_are_rejected_and_prepare_does_not_commit() {
    let mut ui = Ui::new();
    ui.set_viewport(16.0, 8.0);
    let previous = vec![
        spec::draw_op::RECT,
        xy_word(1, 1),
        wh_word(3, 3),
        0xff00_00ff,
    ];
    let current = vec![
        spec::draw_op::RECT,
        xy_word(4, 1),
        wh_word(3, 3),
        0xff00_ff00,
    ];
    let mut tracker = DamageTracker::<DEFAULT_DAMAGE_REGIONS>::new();
    tracker.commit(&ui, &previous, target(16, 8, 1));

    let first_plan = tracker.prepare(&ui, &current, target(16, 8, 1)).unwrap();
    let second_plan = tracker.prepare(&ui, &current, target(16, 8, 1)).unwrap();
    assert_eq!(first_plan, second_plan);

    let fresh = DamageTracker::<DEFAULT_DAMAGE_REGIONS>::new();
    assert_eq!(
        fresh.prepare(&ui, &[spec::draw_op::RECT, xy_word(0, 0)], target(16, 8, 1),),
        Err(DamageError::MalformedDrawList)
    );
    assert_eq!(
        fresh.prepare(
            &ui,
            &[spec::draw_op::SCISSOR, xy_word(0, 0), wh_word(4, 4),],
            target(16, 8, 1),
        ),
        Err(DamageError::MalformedDrawList)
    );
}

#[test]
fn capacity_merges_regions_and_fractional_viewports_match_raster_semantics() {
    let mut ui = Ui::new();
    ui.set_viewport(30.0, 10.0);
    let frame = |colors: [u32; 3]| {
        let mut words = Vec::new();
        for (index, color) in colors.into_iter().enumerate() {
            words.extend_from_slice(&[
                spec::draw_op::RECT,
                xy_word((index * 10 + 1) as i16, 2),
                wh_word(2, 2),
                color,
            ]);
        }
        words
    };
    let previous = frame([0xff00_00ff, 0xff00_ff00, 0xffff_0000]);
    let current = frame([0xffff_ffff, 0xff80_8080, 0xff00_0000]);
    let mut tracker = DamageTracker::<2>::new();
    tracker.commit(&ui, &previous, target(30, 10, 1));
    let plan = tracker.prepare(&ui, &current, target(30, 10, 1)).unwrap();
    assert_eq!(plan.region_count(), 2);
    assert!(plan.area() >= 12);

    ui.set_viewport(7.5, 5.5);
    let fractional = DamageTracker::<DEFAULT_DAMAGE_REGIONS>::new()
        .prepare(&ui, &[], target(7, 5, 1))
        .unwrap();
    assert!(fractional.is_full_redraw());
}

#[test]
fn default_capacity_merges_a_ninth_disjoint_region() {
    assert_eq!(DEFAULT_DAMAGE_REGIONS, 8);
    let mut ui = Ui::new();
    ui.set_viewport(96.0, 8.0);
    let frame = |color: u32| {
        let mut words = Vec::new();
        for index in 0..9 {
            words.extend_from_slice(&[
                spec::draw_op::RECT,
                xy_word((index * 10 + 1) as i16, 2),
                wh_word(2, 2),
                color,
            ]);
        }
        words
    };
    let previous = frame(0xff00_00ff);
    let current = frame(0xff00_ff00);
    let mut tracker = DamageTracker::<DEFAULT_DAMAGE_REGIONS>::new();
    tracker.commit(&ui, &previous, target(96, 8, 1));

    let plan = tracker.prepare(&ui, &current, target(96, 8, 1)).unwrap();
    assert!(!plan.is_full_redraw());
    assert_eq!(plan.region_count(), DEFAULT_DAMAGE_REGIONS);
    assert!(plan.area() > 9 * 4);
}

#[test]
fn core_resource_revision_invalidates_unchanged_drawlists() {
    let mut ui = Ui::new();
    ui.set_viewport(4.0, 2.0);
    let mut tracker = DamageTracker::<DEFAULT_DAMAGE_REGIONS>::new();
    tracker.commit(&ui, &[], target(4, 2, 1));
    assert!(tracker
        .prepare(&ui, &[], target(4, 2, 1))
        .unwrap()
        .is_empty());

    assert!(ui.upload_texture(&[0xff, 0xff, 0xff, 0xff], 1, 1, spec::tex_format::RGBA8,) >= 0);
    assert!(tracker
        .prepare(&ui, &[], target(4, 2, 1))
        .unwrap()
        .is_full_redraw());
}

#[test]
fn local_insertions_and_trailing_deformed_meshes_keep_tight_damage() {
    let mut ui = Ui::new();
    ui.set_viewport(320.0, 240.0);
    let tex = ui.upload_texture(&[0xff; 4 * 4 * 4], 4, 4, spec::tex_format::RGBA8);
    assert!(tex >= 0);

    let build_list = |with_badge: bool, deform: i16| -> Vec<u32> {
        let mut words = vec![
            spec::draw_op::RECT,
            xy_word(0, 0),
            wh_word(320, 240),
            0xff10_1010,
        ];
        if with_badge {
            words.extend_from_slice(&[
                spec::draw_op::RECT,
                xy_word(12, 16),
                wh_word(20, 10),
                0xff00_80ff,
            ]);
        }
        // Unchanged chrome anchors after the inserted/deleted badge.
        words.extend_from_slice(&[
            spec::draw_op::RECT,
            xy_word(0, 0),
            wh_word(320, 8),
            0xff30_3030,
            spec::draw_op::RECT,
            xy_word(0, 232),
            wh_word(320, 8),
            0xff30_3030,
        ]);
        // Trailing 84-triangle deformed TEX_TRI mesh inside [100..220, 60..180].
        for row in 0..6i16 {
            for col in 0..7i16 {
                let x0 = 100 + col * 14 + (row & 1) * deform;
                let y0 = 60 + row * 16 + (col & 1) * deform;
                let x1 = x0 + 14;
                let y1 = y0 + 16;
                for tri in 0..2 {
                    let (ax, ay, bx, by, cx, cy) = if tri == 0 {
                        (x0, y0, x1, y0, x1, y1)
                    } else {
                        (x0, y0, x1, y1, x0, y1)
                    };
                    words.extend_from_slice(&[
                        spec::draw_op::TEX_TRI,
                        tex as u32,
                        xy_word(ax, ay),
                        0.0f32.to_bits(),
                        0.0f32.to_bits(),
                        xy_word(bx, by),
                        1.0f32.to_bits(),
                        0.0f32.to_bits(),
                        xy_word(cx, cy),
                        1.0f32.to_bits(),
                        1.0f32.to_bits(),
                        0xffff_ffff,
                    ]);
                }
            }
        }
        words
    };

    let mut tracker = DamageTracker::<DEFAULT_DAMAGE_REGIONS>::new();
    let f0 = build_list(false, 0);
    tracker.commit(&ui, &f0, target(320, 240, 1));

    // Inserting a local badge re-anchors onto the unchanged chrome without full redraw.
    let f1 = build_list(true, 0);
    let plan_insert = tracker.prepare(&ui, &f1, target(320, 240, 1)).unwrap();
    assert!(!plan_insert.is_full_redraw());
    assert_eq!(plan_insert.area(), 20 * 10);
    tracker.commit(&ui, &f1, target(320, 240, 1));

    // Deforming all 84 trailing TEX_TRI operations keeps damage strictly inside the mesh AABB.
    let f2 = build_list(true, 2);
    let plan_mesh = tracker.prepare(&ui, &f2, target(320, 240, 1)).unwrap();
    assert!(!plan_mesh.is_full_redraw());
    assert!(
        plan_mesh.area() <= 130 * 130,
        "deformed mesh damage should stay localized: got {}",
        plan_mesh.area()
    );
}
