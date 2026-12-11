//! 2.5D tests: projected actors, shadows, depth sorting, strikers, cues and
//! projected particles, end to end through `Ui` and checked on the software
//! rasterizer's pixels.
//!
//! The test camera sits at the origin looking along +y with z up: clip =
//! (x, z, 0, y), so a world point (x, y, z) lands on screen px
//! ((x / y + 1) · 64, (1 − z / y) · 64) of a 128 px viewport at depth w = y.

use alloc::boxed::Box;
use alloc::vec;
use alloc::vec::Vec;

use pocketjs_core::spec;
use pocketjs_core::spec::diorama as ds;
use pocketjs_core::spec::physics as ps;
use pocketjs_core::Ui;

use super::Diorama;

const S: u32 = 128;
const RED: [u8; 4] = [230, 30, 30, 255];
const GREEN: [u8; 4] = [30, 200, 60, 255];
const BLUE: [u8; 4] = [30, 60, 220, 255];
const WHITE: [u8; 4] = [255, 255, 255, 255];

fn ui() -> Ui {
    let mut ui = Ui::new();
    ui.set_viewport(S as f32, S as f32);
    ui.set_physics(Box::new(Diorama::new()));
    ui
}

struct Tape(Vec<f64>);

impl Tape {
    fn new() -> Tape {
        Tape(vec![0.0, ps::CMD_TAPE as f64, 0.0])
    }
    fn create(mut self, id: u32, kind: u32, params: &[(u32, f64)]) -> Tape {
        self.0.extend_from_slice(&[ds::OP_CREATE as f64, (2 + params.len() * 2) as f64, id as f64, kind as f64]);
        for &(k, v) in params {
            self.0.extend_from_slice(&[k as f64, v]);
        }
        self
    }
    fn command(mut self, id: u32, cmd: u32, args: &[f64]) -> Tape {
        self.0.extend_from_slice(&[ds::OP_COMMAND as f64, (2 + args.len()) as f64, id as f64, cmd as f64]);
        self.0.extend_from_slice(args);
        self
    }
    fn image(mut self, index: u32, handle: i32) -> Tape {
        self.0.extend_from_slice(&[ds::OP_IMAGE as f64, 2.0, index as f64, handle as f64]);
        self
    }
    fn send(self, ui: &mut Ui) {
        ui.physics_apply(&self.0);
    }
}

fn solid(ui: &mut Ui, w: u32, h: u32, c: [u8; 4]) -> i32 {
    let bytes: Vec<u8> = (0..w * h).flat_map(|_| c).collect();
    ui.upload_texture(&bytes, w, h, spec::psm::PSM_8888)
}

fn render(ui: &mut Ui) -> Vec<u8> {
    let words = ui.draw().words.clone();
    let mut fb = vec![0u8; (S * S * 4) as usize];
    pocket_raster::render(&*ui, &words, &mut fb);
    fb
}

fn px(fb: &[u8], x: u32, y: u32) -> [u8; 3] {
    let o = ((y * S + x) * 4) as usize;
    [fb[o], fb[o + 1], fb[o + 2]]
}

fn is(fb: &[u8], x: u32, y: u32, c: [u8; 4]) -> bool {
    px(fb, x, y).iter().zip(c).all(|(&a, b)| (a as i32 - b as i32).abs() <= 6)
}

fn events(ui: &mut Ui) -> Vec<[f64; ps::EVENT_WORDS]> {
    let mut out = Vec::new();
    ui.physics_take_events(&mut out);
    out.as_chunks::<{ ps::EVENT_WORDS }>().0.to_vec()
}

const CAMERA: u32 = 1;
const WORLD: u32 = 2;
const BACKDROP: u32 = 3;

/// The camera, a world without gravity and a white backdrop plate.
fn scene() -> Tape {
    let matrix = [1.0, 0.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0];
    let mut params: Vec<(u32, f64)> = matrix.iter().map(|&v| (ds::KEY_MATRIX, v)).collect();
    params.extend_from_slice(&[(ds::KEY_VIEWPORT_WIDTH, S as f64), (ds::KEY_VIEWPORT_HEIGHT, S as f64)]);
    Tape::new()
        .create(CAMERA, ds::KIND_CAMERA, &params)
        .create(WORLD, ps::KIND_WORLD, &[(ps::KEY_GRAVITY_X, 0.0), (ps::KEY_GRAVITY_Y, 0.0), (ps::KEY_GRAVITY_Z, 0.0)])
        .create(BACKDROP, ds::KIND_PLATE, &[(ds::KEY_WIDTH, 128.0), (ds::KEY_HEIGHT, 128.0), (ds::KEY_Z, -10.0)])
        .command(BACKDROP, ds::CMD_FILL, &[255.0, 255.0, 255.0])
        .command(BACKDROP, ds::CMD_COMMIT, &[])
}

/// A ballistic ball body.
fn ball(x: f64, y: f64, z: f64) -> Vec<(u32, f64)> {
    vec![
        (ps::KEY_WORLD, WORLD as f64),
        (ps::KEY_SHAPE, ps::SHAPE_CIRCLE as f64),
        (ps::KEY_RADIUS, 0.05),
        (ps::KEY_BALLISTIC, 1.0),
        (ps::KEY_X, x),
        (ps::KEY_Y, y),
        (ps::KEY_ALTITUDE, z),
        (ps::KEY_LINEAR_DAMPING, 0.0),
        (ps::KEY_MASK, 0.0),
    ]
}

#[test]
fn a_projected_actor_follows_its_body_and_draws_the_nearest_size_level() {
    let mut ui = ui();
    let near = solid(&mut ui, 8, 8, RED);
    let far = solid(&mut ui, 8, 8, GREEN);
    scene()
        .image(0, near)
        .image(1, far)
        .create(10, ps::KIND_BODY, &ball(0.0, 4.0, 0.5))
        .create(11, ds::KIND_ACTOR, &[(ds::KEY_BODY, 10.0), (ds::KEY_CAMERA, CAMERA as f64), (ds::KEY_FRAME, 0.0), (ds::KEY_FRAME, 1.0), (ds::KEY_DEPTH, 4.0), (ds::KEY_DEPTH, 8.0), (ds::KEY_Z, 5.0)])
        .send(&mut ui);
    ui.tick();
    let fb = render(&mut ui);
    // (0, 4, 0.5) → (64, 56), level 0 at 1:1: the 8 px square spans 60..68.
    assert!(is(&fb, 64, 56, RED) && is(&fb, 60, 52, RED) && is(&fb, 67, 59, RED));
    assert!(is(&fb, 59, 56, WHITE) && is(&fb, 68, 56, WHITE));
    // At depth 8 the far level, 1:1, at (64, 60).
    Tape::new().command(10, ps::CMD_TELEPORT, &[0.0, 8.0, f64::NAN]).send(&mut ui);
    ui.tick();
    let fb = render(&mut ui);
    assert!(is(&fb, 64, 60, GREEN) && is(&fb, 60, 56, GREEN) && is(&fb, 59, 60, WHITE));
    // At depth 6: nearer 8 in ratio (1.33 against 1.5), drawn at 8 / 6.
    Tape::new().command(10, ps::CMD_TELEPORT, &[0.0, 6.0, f64::NAN]).send(&mut ui);
    ui.tick();
    let fb = render(&mut ui);
    let y = (64.0 - 0.5 / 6.0 * 64.0) as u32;
    assert!(is(&fb, 64, y, GREEN));
    assert!(is(&fb, 64 - 5, y, GREEN) && is(&fb, 64 + 4, y, GREEN), "about 10.7 px across");
    assert!(is(&fb, 64 - 7, y, WHITE) && is(&fb, 64 + 7, y, WHITE));
}

#[test]
fn a_projected_shadow_sits_on_the_ground_point_and_fades_with_height() {
    let mut ui = ui();
    let dot = solid(&mut ui, 4, 4, RED);
    let shade = solid(&mut ui, 8, 4, [0, 0, 0, 255]);
    scene()
        .image(0, dot)
        .image(1, shade)
        .create(10, ps::KIND_BODY, &ball(0.0, 4.0, 0.0))
        .create(
            11,
            ds::KIND_ACTOR,
            &[
                (ds::KEY_BODY, 10.0),
                (ds::KEY_CAMERA, CAMERA as f64),
                (ds::KEY_FRAME, 0.0),
                (ds::KEY_Z, 5.0),
                (ds::KEY_SHADOW, 1.0),
                (ds::KEY_SHADOW_OPACITY, 0.8),
                (ds::KEY_SHADOW_DEPTH, 4.0),
                (ds::KEY_SHADOW_FADE, 0.5),
            ],
        )
        .command(10, ps::CMD_LOFT, &[1.0, f64::NAN, f64::NAN])
        .send(&mut ui);
    ui.tick();
    let fb = render(&mut ui);
    // The ball 1 up projects to (64, 48); its shadow on the ground at
    // (64, 64), at 0.8 · (1 − 0.5) = 0.4 opacity: white · 0.6 = 153.
    assert!(is(&fb, 64, 48, RED));
    let shadow = px(&fb, 64, 64);
    assert!((shadow[0] as i32 - 153).abs() <= 4, "{shadow:?}");
    // Down on the ground: full shadow opacity, under the ball.
    Tape::new().command(10, ps::CMD_LOFT, &[0.05, f64::NAN, f64::NAN]).send(&mut ui);
    ui.tick();
    let fb = render(&mut ui);
    // 0.8 · (1 − 0.5 · 0.05) = 0.78 opacity beside the ball: 255 · 0.22.
    let edge = px(&fb, 61, 64);
    assert!((edge[0] as i32 - 56).abs() <= 4, "{edge:?}");
}

#[test]
fn depth_sorted_layers_put_a_ball_beyond_the_net_under_it_and_a_near_ball_over_it() {
    let mut ui = ui();
    let mesh = solid(&mut ui, 32, 8, BLUE);
    let dot = solid(&mut ui, 4, 4, RED);
    scene()
        .image(0, mesh)
        .image(1, dot)
        // The net: a sprite pinned at its bottom centre on (0, 6, 0); it
        // covers screen x 48..80, y 56..64.
        .create(20, ds::KIND_ACTOR, &[(ps::KEY_TEXTURE, 0.0), (ps::KEY_X, 0.0), (ps::KEY_Y, 6.0), (ds::KEY_CAMERA, CAMERA as f64), (ds::KEY_PIN_X, 16.0), (ds::KEY_PIN_Y, 8.0), (ds::KEY_DEPTH_SORT, 1.0), (ds::KEY_Z, 100.0)])
        // Beyond the net, seen through its band: (0, 8, 0.25) → (64, 62).
        .create(10, ps::KIND_BODY, &ball(0.0, 8.0, 0.25))
        .create(11, ds::KIND_ACTOR, &[(ds::KEY_BODY, 10.0), (ds::KEY_CAMERA, CAMERA as f64), (ds::KEY_FRAME, 1.0), (ds::KEY_DEPTH_SORT, 1.0), (ds::KEY_Z, 100.0)])
        .send(&mut ui);
    ui.tick();
    ui.tick();
    let fb = render(&mut ui);
    assert!(is(&fb, 64, 62, BLUE), "the net covers the far ball: {:?}", px(&fb, 64, 62));
    // In front of the net: (0, 5, 0.2) → (64, 61.4).
    Tape::new().command(10, ps::CMD_TELEPORT, &[0.0, 5.0, f64::NAN]).command(10, ps::CMD_LOFT, &[0.2, f64::NAN, f64::NAN]).send(&mut ui);
    ui.tick();
    let fb = render(&mut ui);
    assert!(is(&fb, 64, 61, RED), "the near ball covers the net: {:?}", px(&fb, 64, 61));
    // And back: the order follows the ball again.
    Tape::new().command(10, ps::CMD_TELEPORT, &[0.0, 8.0, f64::NAN]).command(10, ps::CMD_LOFT, &[0.25, f64::NAN, f64::NAN]).send(&mut ui);
    ui.tick();
    let fb = render(&mut ui);
    assert!(is(&fb, 64, 62, BLUE));
}

#[test]
fn a_swing_strikes_the_ball_parks_it_plays_the_clip_and_feeds_back() {
    let mut ui = ui();
    let ready = solid(&mut ui, 8, 8, RED);
    let swing = solid(&mut ui, 8, 8, GREEN);
    let dot = solid(&mut ui, 4, 4, BLUE);
    scene()
        .image(0, ready)
        .image(1, swing)
        .image(2, dot)
        // The player stands at (0, 3) and hits toward +y (away from the
        // camera); the ball comes from y = 9 toward it at 6 m/s, 1 m up, on
        // the forehand line x = +0.8.
        .create(
            30,
            ps::KIND_BODY,
            &[(ps::KEY_WORLD, WORLD as f64), (ps::KEY_SHAPE, ps::SHAPE_CIRCLE as f64), (ps::KEY_RADIUS, 0.3), (ps::KEY_X, 0.0), (ps::KEY_Y, 3.0), (ps::KEY_MASK, 0.0), (ps::KEY_GRAVITY_SCALE, 0.0)],
        )
        .create(
            31,
            ds::KIND_ACTOR,
            &[
                (ds::KEY_BODY, 30.0),
                (ds::KEY_CAMERA, CAMERA as f64),
                (ds::KEY_FRAME, 0.0),
                (ds::KEY_FRAME, 1.0),
                (ds::KEY_CLIP, 0.0),
                (ds::KEY_CLIP_LOOP, 1.0),
                (ds::KEY_CLIP, 1.0),
                (ds::KEY_CLIP_FPS, 2.0),
                (ds::KEY_Z, 5.0),
            ],
        )
        .create(10, ps::KIND_BODY, &ball(0.8, 9.0, 1.0))
        .command(10, ps::CMD_VELOCITY, &[0.0, -6.0, 0.0])
        .create(
            40,
            ds::KIND_STRIKER,
            &[
                (ds::KEY_BODY, 30.0),
                (ds::KEY_TARGET, 10.0),
                (ds::KEY_ACTOR, 31.0),
                (ds::KEY_FORWARD, 1.0),
                (ds::KEY_REACH_X, 0.8),
                (ds::KEY_REACH_Z, 1.0),
                (ds::KEY_REACH_RADIUS, 0.4),
                (ds::KEY_FORE_CLIP, 1.0),
                (ds::KEY_WINDOW, 0.5),
                (ds::KEY_SWEET, 0.2),
            ],
        )
        .create(50, ds::KIND_FEEDBACK, &[(ds::KEY_RULE, ds::EVENT_STRIKE as f64), (ds::KEY_RULE_OBJECT, 40.0), (ds::KEY_TONE, 80.0), (ds::KEY_RULE_SPEED_MAX, 10.0)])
        .send(&mut ui);
    ui.tick();
    let fb = render(&mut ui);
    // The player (0, 3, 0) → (64, 64): the ready frame.
    assert!(is(&fb, 64, 62, RED));
    // The ball reaches y within 0.4 of 3 after (6 − 0.4) / 6 = 0.933 s; swing
    // 0.8 s in: it enters the reach before the sweet time (0.2 s) and stays
    // inside, so the strike comes at the sweet time.
    for _ in 0..47 {
        ui.tick();
    }
    assert!(events(&mut ui).iter().all(|e| e[0] as u32 != ds::EVENT_STRIKE));
    Tape::new().command(40, ds::CMD_SWING, &[ds::SWING_AUTO as f64]).send(&mut ui);
    let mut strike = None;
    for i in 0..20 {
        ui.tick();
        if i == 0 {
            let fb = render(&mut ui);
            assert!(is(&fb, 64, 62, GREEN), "the forehand clip plays");
        }
        if let Some(e) = events(&mut ui).into_iter().find(|e| e[0] as u32 == ds::EVENT_STRIKE) {
            strike = Some(e);
            break;
        }
    }
    let e = strike.expect("a strike");
    assert_eq!((e[1], e[2]), (40.0, 10.0), "client ids");
    assert!((e[4] - 2.9).abs() < 0.11, "contact y {}", e[4]);
    assert!((e[5] - 1.0).abs() < 1.0e-6, "height");
    assert!(e[6] >= 0.0 && e[6] < 1.0 / 60.0, "on time: {}", e[6]);
    assert!((e[7] - 6.0).abs() < 1.0e-3);
    let mut feedback = Vec::new();
    ui.physics_take_feedback(&mut feedback);
    assert_eq!(feedback, vec![ds::FEEDBACK_TONE as f32, 80.0 + 0.0 * 6.0, 0.03, 0.0], "the strike rule's tone");
    // Parked at the contact until the app sends it back.
    let y = e[4];
    ui.tick();
    ui.tick();
    let held = events(&mut ui);
    assert!(held.is_empty());
    let x = ui.physics_query(ps::QUERY_Y, handle_of_first_body(&ui, 10), 0.0, 0.0, 0.0, 0.0);
    assert!((x - y).abs() < 1.0e-6, "held at {y}, now {x}");
}

/// The physics handle of body `id`: the bodies of these tests take slots in
/// creation order, generation 0; find the one at the client id's position
/// in the creation order by querying slots 1..8.
fn handle_of_first_body(ui: &Ui, _id: u32) -> i32 {
    // The ball is the second body created (after the player).
    (2 << ps::HANDLE_KIND_SHIFT) | 2
}

#[test]
fn a_cue_runs_the_rules_of_an_application_event_and_bursts_projected_particles() {
    let mut ui = ui();
    let spark = solid(&mut ui, 2, 2, RED);
    scene()
        .image(0, spark)
        .create(60, ps::KIND_WORLD, &[(ps::KEY_GRAVITY_X, 0.0), (ps::KEY_GRAVITY_Y, 0.0)])
        .create(
            61,
            ds::KIND_PARTICLES,
            &[
                (ps::KEY_WORLD, 60.0),
                (ds::KEY_COUNT, 4.0),
                (ps::KEY_TEXTURE, 0.0),
                (ps::KEY_SPEED_MIN, 0.0),
                (ps::KEY_SPEED_MAX, 0.0),
                (ps::KEY_LIFE_MIN, 1.0),
                (ps::KEY_LIFE_MAX, 1.0),
                (ps::KEY_ALPHA_CURVE, ps::ALPHA_CURVE_CONSTANT as f64),
                (ds::KEY_CAMERA, CAMERA as f64),
                (ds::KEY_Z, 50.0),
            ],
        )
        .create(62, ds::KIND_FEEDBACK, &[(ds::KEY_RULE, 1001.0), (ds::KEY_VIBRATE_MS, 40.0), (ds::KEY_BURST, 61.0), (ds::KEY_BURST_COUNT, 4.0), (ds::KEY_RULE_SPEED_MAX, 1.0)])
        .send(&mut ui);
    ui.tick();
    // A point won at (1, 4) on the ground: the burst lands at
    // ((1/4 + 1) · 64, 64) = (80, 64).
    Tape::new().command(0, ds::CMD_CUE, &[1001.0, 1.0, 4.0, 0.0, 1.0]).send(&mut ui);
    ui.tick();
    ui.tick();
    let mut feedback = Vec::new();
    ui.physics_take_feedback(&mut feedback);
    assert_eq!(&feedback[..2], &[ds::FEEDBACK_VIBRATE as f32, 40.0]);
    let fb = render(&mut ui);
    let red = |x: u32, y: u32| is(&fb, x, y, RED);
    assert!((78..82).any(|x| (62..66).any(|y| red(x, y))), "the sparks sit on the projected point");
    assert!(!red(64, 64));
}

#[test]
fn bursts_and_fading_shadows_keep_the_draw_list_and_repaint_only_their_boxes() {
    use pocket_render::damage::{DamagePolicy, DamageTracker, DEFAULT_DAMAGE_REGIONS};
    let mut ui = ui();
    let dot = solid(&mut ui, 4, 4, RED);
    let shade = solid(&mut ui, 8, 4, [0, 0, 0, 255]);
    let spark = solid(&mut ui, 2, 2, BLUE);
    scene()
        .image(0, dot)
        .image(1, shade)
        .image(2, spark)
        .create(10, ps::KIND_BODY, &ball(0.0, 4.0, 0.05))
        .create(11, ds::KIND_ACTOR, &[(ds::KEY_BODY, 10.0), (ds::KEY_CAMERA, CAMERA as f64), (ds::KEY_FRAME, 0.0), (ds::KEY_Z, 5.0), (ds::KEY_SHADOW, 1.0), (ds::KEY_SHADOW_DEPTH, 4.0), (ds::KEY_SHADOW_FADE, 1.0)])
        .create(60, ps::KIND_WORLD, &[(ps::KEY_GRAVITY_X, 0.0), (ps::KEY_GRAVITY_Y, 0.0)])
        .create(
            61,
            ds::KIND_PARTICLES,
            &[
                (ps::KEY_WORLD, 60.0),
                (ds::KEY_COUNT, 6.0),
                (ps::KEY_TEXTURE, 2.0),
                (ps::KEY_SPEED_MIN, 20.0),
                (ps::KEY_SPEED_MAX, 30.0),
                (ps::KEY_LIFE_MIN, 0.2),
                (ps::KEY_LIFE_MAX, 0.2),
                (ps::KEY_MIN_OPACITY, 1.0 / 256.0),
                (ps::KEY_ANGLE, 0.0),
                (ds::KEY_CAMERA, CAMERA as f64),
                (ds::KEY_Z, 50.0),
            ],
        )
        .send(&mut ui);
    let mut tracker: DamageTracker<DEFAULT_DAMAGE_REGIONS> = DamageTracker::new();
    let mut fb = vec![0u8; (S * S * 4) as usize];
    let mut frame = |ui: &mut Ui| -> pocket_render::damage::DamagePlan<DEFAULT_DAMAGE_REGIONS> {
        ui.tick();
        let words = ui.draw().words.clone();
        pocket_raster::incremental::render_scaled_incremental(&*ui, &words, &mut fb, 1, &mut tracker, DamagePolicy::default()).expect("a plan")
    };
    frame(&mut ui);
    frame(&mut ui);
    // The ball rises out of its shadow's fade (1 per metre) and comes back;
    // a burst lives 0.2 s and its particles rest at 1/256.
    Tape::new().command(10, ps::CMD_LOFT, &[3.0, f64::NAN, f64::NAN]).command(61, ds::CMD_EMIT, &[0.0, 4.0, 6.0, -90.0, 360.0, 1.0]).send(&mut ui);
    for i in 0..40 {
        if i == 20 {
            Tape::new().command(10, ps::CMD_LOFT, &[0.05, f64::NAN, f64::NAN]).send(&mut ui);
        }
        let plan = frame(&mut ui);
        assert!(!plan.is_full_redraw(), "frame {i} repainted the whole screen");
    }
}
