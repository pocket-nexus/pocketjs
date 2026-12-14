//! Tests of drives (flippers, plungers), collider kicks, layer zones and
//! nudges.

use alloc::vec::Vec;

use super::*;
use pocketjs_core::fmath::{cosf, sinf};

const DT: f32 = 1.0 / 60.0;

fn kv(pairs: &[(u32, f64)]) -> Vec<f64> {
    pairs.iter().flat_map(|&(k, v)| [k as f64, v]).collect()
}

fn world(p: &mut Physics, gravity: f64, extra: &[(u32, f64)]) -> i32 {
    let mut params = kv(&[(ps::KEY_GRAVITY_X, 0.0), (ps::KEY_GRAVITY_Y, gravity), (ps::KEY_SUBSTEPS, 2.0), (ps::KEY_MAX_TRAVEL, 4.0)]);
    params.extend(kv(extra));
    p.create(ps::KIND_WORLD, &params)
}

fn ball(p: &mut Physics, w: i32, x: f64, y: f64, extra: &[(u32, f64)]) -> i32 {
    let mut params = kv(&[
        (ps::KEY_WORLD, w as f64),
        (ps::KEY_SHAPE, ps::SHAPE_CIRCLE as f64),
        (ps::KEY_RADIUS, 9.0),
        (ps::KEY_X, x),
        (ps::KEY_Y, y),
        (ps::KEY_RESTITUTION, 0.3),
        (ps::KEY_FRICTION, 0.1),
        (ps::KEY_LINEAR_DAMPING, 0.0),
        (ps::KEY_MAX_SPIN, 100000.0),
    ]);
    params.extend(kv(extra));
    p.create(ps::KIND_BODY, &params)
}

/// A left flipper: pivot at (px, py), a 60 px capsule pointing right, resting
/// 30° below horizontal, active 30° above, bound to `buttons`.
fn flipper(p: &mut Physics, w: i32, px: f64, py: f64, buttons: u32, speed: f64) -> i32 {
    p.create(
        ps::KIND_BODY,
        &kv(&[
            (ps::KEY_WORLD, w as f64),
            (ps::KEY_SHAPE, ps::SHAPE_BOX as f64),
            (ps::KEY_HALF_WIDTH, 30.0),
            (ps::KEY_HALF_HEIGHT, 6.0),
            (ps::KEY_CORNER, 6.0),
            (ps::KEY_SHAPE_X, 30.0),
            (ps::KEY_X, px),
            (ps::KEY_Y, py),
            (ps::KEY_RESTITUTION, 0.2),
            (ps::KEY_FRICTION, 0.3),
            (ps::KEY_DRIVE, ps::DRIVE_TURN as f64),
            (ps::KEY_DRIVE_BUTTONS, buttons as f64),
            (ps::KEY_DRIVE_REST, 30.0),
            (ps::KEY_DRIVE_ACTIVE, -30.0),
            (ps::KEY_DRIVE_SPEED, speed),
            (ps::KEY_DRIVE_RETURN, speed * 0.5),
        ]),
    )
}

fn step(p: &mut Physics, tree: &mut Tree, ticks: usize) {
    for _ in 0..ticks {
        p.step(DT, tree, 0);
    }
}

fn q(p: &Physics, query: u32, h: i32) -> f32 {
    p.query(query, h, 0.0, 0.0, 0.0, 0.0) as f32
}

fn events(p: &mut Physics) -> Vec<[f64; ps::EVENT_WORDS]> {
    let mut out = Vec::new();
    p.take_events(&mut out);
    out.as_chunks::<{ ps::EVENT_WORDS }>().0.to_vec()
}

/// Signed distance of a point from the flipper's centre line (its top face
/// is at -6 - 9 for a resting ball): positive below the line.
fn below_line(angle_deg: f32, px: f32, py: f32, x: f32, y: f32) -> f32 {
    let a = angle_deg * DEG;
    let (dx, dy) = (x - px, y - py);
    // the line's normal pointing down-left of the direction (cos a, sin a)
    -sinf(a) * dx + cosf(a) * dy
}

#[test]
fn a_held_button_swings_the_flipper_and_reports_drive_and_release() {
    let mut p = Physics::new();
    let mut tree = Tree::new();
    let w = world(&mut p, 0.0, &[]);
    let f = flipper(&mut p, w, 100.0, 300.0, 0x0100, 1800.0);
    assert!((q(&p, ps::QUERY_ANGLE, f) - 30.0).abs() < 1e-3, "starts at rest");
    p.input(ps::INPUT_BUTTONS, &[0x0200 as f32]);
    step(&mut p, &mut tree, 3);
    assert!((q(&p, ps::QUERY_ANGLE, f) - 30.0).abs() < 1e-3, "another button leaves it alone");
    p.input(ps::INPUT_BUTTONS, &[0x0300 as f32]);
    step(&mut p, &mut tree, 1);
    // 1800 °/s for one 60 Hz tick is 30°.
    assert!((q(&p, ps::QUERY_ANGLE, f) - 0.0).abs() < 0.01, "{}", q(&p, ps::QUERY_ANGLE, f));
    assert!(q(&p, ps::QUERY_SPIN, f) < -1000.0, "spins up while moving");
    step(&mut p, &mut tree, 2);
    assert!((q(&p, ps::QUERY_ANGLE, f) + 30.0).abs() < 1e-3, "stops at the active end");
    assert_eq!(q(&p, ps::QUERY_SPIN, f), 0.0, "still at the stop");
    p.input(ps::INPUT_BUTTONS, &[0.0]);
    step(&mut p, &mut tree, 1);
    let ev = events(&mut p);
    let kinds: Vec<u32> = ev.iter().map(|e| e[0] as u32).collect();
    assert_eq!(kinds, [ps::EVENT_DRIVE, ps::EVENT_RELEASE]);
    assert_eq!(ev[0][1] as i32, f);
    assert!((ev[1][7] - 1.0).abs() < 1e-3, "released from the full stroke");
    // 900 °/s back: 15° per tick.
    assert!((q(&p, ps::QUERY_ANGLE, f) + 15.0).abs() < 0.01);
    // The command holds it as the button does.
    p.apply(&[f as f64, ps::CMD_DRIVE as f64, 1.0, 1.0]);
    step(&mut p, &mut tree, 4);
    assert!((q(&p, ps::QUERY_ANGLE, f) + 30.0).abs() < 1e-3);
    // Rebinding to no button and releasing the command lets it fall back.
    p.apply(&[f as f64, ps::CMD_DRIVE as f64, 1.0, 0.0, f as f64, ps::CMD_BIND as f64, 1.0, 0.0]);
    p.input(ps::INPUT_BUTTONS, &[0x0100 as f32]);
    step(&mut p, &mut tree, 6);
    assert!((q(&p, ps::QUERY_ANGLE, f) - 30.0).abs() < 1e-3);
}

#[test]
fn a_flipper_launches_a_resting_ball_with_its_contact_velocity() {
    let mut p = Physics::new();
    let mut tree = Tree::new();
    let w = world(&mut p, 600.0, &[]);
    let f = flipper(&mut p, w, 100.0, 300.0, 1, 1800.0);
    // Rest the ball on the flipper 40 px out, let it settle into the slope.
    let b = ball(&mut p, w, 100.0 + 40.0 * cosf(30.0 * DEG) as f64 + 0.0, 300.0 + 40.0 * sinf(30.0 * DEG) as f64 - 16.0, &[]);
    step(&mut p, &mut tree, 4);
    let before = (q(&p, ps::QUERY_X, b), q(&p, ps::QUERY_Y, b));
    p.input(ps::INPUT_BUTTONS, &[1.0]);
    step(&mut p, &mut tree, 3);
    let (vx, vy) = (q(&p, ps::QUERY_VX, b), q(&p, ps::QUERY_VY, b));
    // Tip speed at 40 px: 1800°/s · 40 px ≈ 1257 px/s, mostly upward.
    assert!(vy < -700.0, "the ball flies up: ({vx}, {vy}) from {before:?}");
    let speed = (vx * vx + vy * vy).sqrt();
    assert!(speed > 800.0 && speed < 1900.0, "{speed}");
    // Without the drive's spin in the contact the ball would only be pushed out.
    let y = q(&p, ps::QUERY_Y, b);
    assert!(y < before.1 - 10.0, "{y} {before:?}");
}

#[test]
fn a_flipper_at_full_stroke_never_lets_a_ball_through() {
    // Balls falling fast onto every part of a flipper swinging up at full
    // speed, at every phase of the swing: each must end above the flipper.
    for speed in [1200.0, 2400.0] {
        for along in [12.0f32, 24.0, 36.0, 48.0, 58.0] {
            for phase in 0..6 {
                for fall in [300.0f32, 900.0, 1600.0] {
                    let mut p = Physics::new();
                    let mut tree = Tree::new();
                    let w = world(&mut p, 0.0, &[(ps::KEY_MAX_SPEED, 3000.0)]);
                    let f = flipper(&mut p, w, 100.0, 300.0, 1, speed);
                    // Start above the resting flipper so the ball meets the
                    // flipper mid-swing.
                    let a = 30.0 * DEG;
                    let (x, y) = (100.0 + along * cosf(a), 300.0 + along * sinf(a) - 16.0 - fall * DT * phase as f32);
                    let b = ball(&mut p, w, x as f64, y as f64, &[(ps::KEY_VY, fall as f64)]);
                    p.input(ps::INPUT_BUTTONS, &[1.0]);
                    let mut lowest = f32::MIN;
                    for _ in 0..12 {
                        step(&mut p, &mut tree, 1);
                        let angle = q(&p, ps::QUERY_ANGLE, f);
                        let (bx, by) = (q(&p, ps::QUERY_X, b), q(&p, ps::QUERY_Y, b));
                        let d = below_line(angle, 100.0, 300.0, bx, by);
                        let reach = (bx - 100.0) * cosf(angle * DEG) + (by - 300.0) * sinf(angle * DEG);
                        if (0.0..=60.0).contains(&reach) {
                            lowest = lowest.max(d);
                        }
                    }
                    assert!(lowest < -10.0, "speed {speed} along {along} phase {phase} fall {fall}: ball centre {lowest} px from the line");
                }
            }
        }
    }
}

#[test]
fn a_driven_sweep_adds_substeps() {
    let mut p = Physics::new();
    let mut tree = Tree::new();
    let w = world(&mut p, 0.0, &[]);
    let _f = flipper(&mut p, w, 100.0, 300.0, 1, 2400.0);
    step(&mut p, &mut tree, 1);
    let wi = p.world_slot(w as f64).unwrap();
    let h0 = p.worlds.items[wi].as_ref().unwrap().h;
    assert!((h0 - DT / 2.0).abs() < 1e-6, "at rest: the world's substeps");
    p.input(ps::INPUT_BUTTONS, &[1.0]);
    step(&mut p, &mut tree, 1);
    let h1 = p.worlds.items[wi].as_ref().unwrap().h;
    // Tip at 2400°/s and a 60 px reach plus the corner: about 2.6 px/ms.
    assert!(h1 < DT / 8.0, "a swinging flipper splits the tick: h {h1}");
}

#[test]
fn a_kicking_collider_adds_its_kick_and_cools_down() {
    let mut p = Physics::new();
    let mut tree = Tree::new();
    let w = world(&mut p, 0.0, &[]);
    let bumper = p.create(
        ps::KIND_COLLIDER,
        &kv(&[
            (ps::KEY_WORLD, w as f64),
            (ps::KEY_SHAPE, ps::SHAPE_CIRCLE as f64),
            (ps::KEY_X, 200.0),
            (ps::KEY_Y, 200.0),
            (ps::KEY_RADIUS, 16.0),
            (ps::KEY_RESTITUTION, 0.5),
            (ps::KEY_KICK, 700.0),
            (ps::KEY_KICK_SPEED, 30.0),
            (ps::KEY_KICK_COOLDOWN, 0.2),
        ]),
    );
    let b = ball(&mut p, w, 200.0, 140.0, &[(ps::KEY_VY, 200.0), (ps::KEY_RESTITUTION, 0.5), (ps::KEY_BOUNCE_SPEED, 0.0)]);
    step(&mut p, &mut tree, 20);
    let vy = q(&p, ps::QUERY_VY, b);
    // Bounce 200 · 0.5 = 100 up, plus the 700 kick.
    assert!((vy + 800.0).abs() < 25.0, "{vy}");
    let ev: Vec<_> = events(&mut p).into_iter().filter(|e| e[0] as u32 == ps::EVENT_KICK).collect();
    assert_eq!(ev.len(), 1);
    assert_eq!(ev[0][1] as i32, bumper);
    assert_eq!(ev[0][2] as i32, b);
    assert!(ev[0][6] < -0.99, "normal toward the ball (up)");
    assert!((ev[0][7] - 200.0).abs() < 5.0, "approach speed {}", ev[0][7]);
    // Too slow: no kick.
    p.apply(&[b as f64, ps::CMD_TELEPORT as f64, 3.0, 200.0, 170.0, 0.0, b as f64, ps::CMD_VELOCITY as f64, 3.0, 0.0, 20.0, 0.0]);
    step(&mut p, &mut tree, 20);
    assert!(events(&mut p).iter().all(|e| e[0] as u32 != ps::EVENT_KICK));
    assert!(q(&p, ps::QUERY_VY, b).abs() < 30.0);
}

#[test]
fn a_ball_pressed_on_a_kicker_is_kicked_once_per_cooldown() {
    let mut p = Physics::new();
    let mut tree = Tree::new();
    // Gravity pushes the ball onto a slingshot face; each kick throws it off,
    // gravity brings it back.
    let w = world(&mut p, 3000.0, &[]);
    p.create(
        ps::KIND_COLLIDER,
        &kv(&[
            (ps::KEY_WORLD, w as f64),
            (ps::KEY_SHAPE, ps::SHAPE_BOX as f64),
            (ps::KEY_X, 200.0),
            (ps::KEY_Y, 300.0),
            (ps::KEY_HALF_WIDTH, 100.0),
            (ps::KEY_HALF_HEIGHT, 10.0),
            (ps::KEY_KICK, 150.0),
            (ps::KEY_KICK_COOLDOWN, 0.25),
        ]),
    );
    let _b = ball(&mut p, w, 200.0, 280.0, &[]);
    step(&mut p, &mut tree, 60);
    let kicks = events(&mut p).iter().filter(|e| e[0] as u32 == ps::EVENT_KICK).count();
    assert!((4..=5).contains(&kicks), "one second at a 0.25 s cooldown, the first at contact: {kicks}");
}

#[test]
fn a_layer_zone_lifts_a_ball_over_a_lower_wall() {
    let mut p = Physics::new();
    let mut tree = Tree::new();
    let w = world(&mut p, 0.0, &[]);
    // A wall on layer 1 across the path, a ramp entrance that moves the ball
    // to layer 2 (mask 2) before it, and an exit that brings it back.
    p.create(
        ps::KIND_COLLIDER,
        &kv(&[(ps::KEY_WORLD, w as f64), (ps::KEY_SHAPE, ps::SHAPE_BOX as f64), (ps::KEY_X, 200.0), (ps::KEY_Y, 200.0), (ps::KEY_HALF_WIDTH, 50.0), (ps::KEY_HALF_HEIGHT, 5.0), (ps::KEY_LAYER, 1.0)]),
    );
    p.create(
        ps::KIND_ZONE,
        &kv(&[(ps::KEY_WORLD, w as f64), (ps::KEY_SHAPE, ps::SHAPE_CIRCLE as f64), (ps::KEY_X, 200.0), (ps::KEY_Y, 300.0), (ps::KEY_RADIUS, 20.0), (ps::KEY_TO_LAYER, 2.0), (ps::KEY_TO_MASK, 2.0)]),
    );
    p.create(
        ps::KIND_ZONE,
        &kv(&[(ps::KEY_WORLD, w as f64), (ps::KEY_SHAPE, ps::SHAPE_CIRCLE as f64), (ps::KEY_X, 200.0), (ps::KEY_Y, 100.0), (ps::KEY_RADIUS, 20.0), (ps::KEY_TO_LAYER, 1.0), (ps::KEY_TO_MASK, 0xffff as f64)]),
    );
    let b = ball(&mut p, w, 200.0, 340.0, &[(ps::KEY_VY, -300.0)]);
    step(&mut p, &mut tree, 50);
    assert!(q(&p, ps::QUERY_Y, b) < 100.0, "passed the wall on the ramp layer: {}", q(&p, ps::QUERY_Y, b));
    assert_eq!(p.body_state(b).unwrap().layer, 1, "back on the playfield layer");
    assert_eq!(q(&p, ps::QUERY_LAYER, b), 1.0);
    // Without the entrance the wall stops it.
    let b2 = ball(&mut p, w, 260.0, 340.0, &[(ps::KEY_VY, -300.0)]);
    p.apply(&[b2 as f64, ps::CMD_TELEPORT as f64, 3.0, 200.0, 260.0, 0.0, b2 as f64, ps::CMD_VELOCITY as f64, 3.0, 0.0, -300.0, 0.0]);
    p.apply(&[b as f64, ps::CMD_LAYER as f64, 2.0, 4.0, 4.0]);
    step(&mut p, &mut tree, 50);
    assert!(q(&p, ps::QUERY_Y, b2) > 200.0, "{}", q(&p, ps::QUERY_Y, b2));
}

#[test]
fn a_jolt_nudges_the_balls_and_small_shakes_do_not() {
    let mut p = Physics::new();
    let mut tree = Tree::new();
    let w = world(&mut p, 0.0, &[(ps::KEY_NUDGE, 400.0), (ps::KEY_NUDGE_THRESHOLD, 0.3), (ps::KEY_NUDGE_COOLDOWN, 0.5)]);
    let b = ball(&mut p, w, 200.0, 200.0, &[]);
    for _ in 0..30 {
        p.input(ps::INPUT_TILT, &[0.02, -0.01, 1.0]);
        step(&mut p, &mut tree, 1);
    }
    // Hand jitter.
    for i in 0..30 {
        let j = if i % 2 == 0 { 0.1 } else { -0.1 };
        p.input(ps::INPUT_TILT, &[0.02 + j, -0.01, 1.0]);
        step(&mut p, &mut tree, 1);
    }
    assert!(events(&mut p).iter().all(|e| e[0] as u32 != ps::EVENT_NUDGE));
    assert_eq!(q(&p, ps::QUERY_SPEED, b), 0.0);
    // A shove to the right: the ball moves left relative to the table.
    p.input(ps::INPUT_TILT, &[0.62, -0.01, 1.0]);
    step(&mut p, &mut tree, 1);
    let vx = q(&p, ps::QUERY_VX, b);
    assert!(vx < -150.0 && vx > -260.0, "{vx}");
    let ev: Vec<_> = events(&mut p).into_iter().filter(|e| e[0] as u32 == ps::EVENT_NUDGE).collect();
    assert_eq!(ev.len(), 1);
    assert!(ev[0][5] < -0.99 && ev[0][7] > 0.5, "{:?}", ev[0]);
    // The rebound of the same shove falls in the cooldown.
    p.input(ps::INPUT_TILT, &[-0.5, -0.01, 1.0]);
    step(&mut p, &mut tree, 1);
    assert!(events(&mut p).iter().all(|e| e[0] as u32 != ps::EVENT_NUDGE));
}

#[test]
fn a_stiff_plunger_launches_harder_the_farther_it_was_pulled() {
    let launch = |hold: usize| -> f32 {
        let mut p = Physics::new();
        let mut tree = Tree::new();
        let w = world(&mut p, 600.0, &[]);
        // A plunger tip sliding down (+y) when held, springing back up.
        let plunger = p.create(
            ps::KIND_BODY,
            &kv(&[
                (ps::KEY_WORLD, w as f64),
                (ps::KEY_SHAPE, ps::SHAPE_BOX as f64),
                (ps::KEY_HALF_WIDTH, 10.0),
                (ps::KEY_HALF_HEIGHT, 4.0),
                (ps::KEY_X, 300.0),
                (ps::KEY_Y, 400.0),
                (ps::KEY_RESTITUTION, 0.0),
                (ps::KEY_DRIVE, ps::DRIVE_SLIDE as f64),
                (ps::KEY_DRIVE_ANGLE, 90.0),
                (ps::KEY_DRIVE_REST, 0.0),
                (ps::KEY_DRIVE_ACTIVE, 40.0),
                (ps::KEY_DRIVE_SPEED, 40.0),
                (ps::KEY_DRIVE_RETURN, 3000.0),
                (ps::KEY_DRIVE_STIFFNESS, 40.0),
                (ps::KEY_DRIVE_BUTTONS, 2.0),
            ]),
        );
        let b = ball(&mut p, w, 300.0, 386.0, &[(ps::KEY_RESTITUTION, 0.0)]);
        step(&mut p, &mut tree, 30);
        p.input(ps::INPUT_BUTTONS, &[2.0]);
        step(&mut p, &mut tree, hold);
        let pulled = q(&p, ps::QUERY_Y, plunger) - 400.0;
        assert!(pulled > 0.0);
        p.input(ps::INPUT_BUTTONS, &[0.0]);
        step(&mut p, &mut tree, 1);
        let ev = events(&mut p);
        let release = ev.iter().find(|e| e[0] as u32 == ps::EVENT_RELEASE).unwrap();
        assert!((release[7] as f32 - pulled / 40.0).abs() < 0.03, "release reports the pull share");
        let mut top = 0.0f32;
        for _ in 0..10 {
            step(&mut p, &mut tree, 1);
            top = top.max(-q(&p, ps::QUERY_VY, b));
        }
        top
    };
    let (short, full) = (launch(20), launch(70));
    assert!(short > 200.0, "{short}");
    assert!(full > short * 1.6, "{short} {full}");
    assert!(full > 1000.0, "{full}");
}
