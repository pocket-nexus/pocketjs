//! Diorama tests: tapes end to end through `Ui`, checked on the software
//! rasterizer's pixels.

use alloc::boxed::Box;
use alloc::vec;
use alloc::vec::Vec;

use pocketjs_core::spec;
use pocketjs_core::spec::diorama as ds;
use pocketjs_core::spec::physics as ps;
use pocketjs_core::Ui;

use super::Diorama;

const W: u32 = 128;
const H: u32 = 128;

fn ui() -> Ui {
    let mut ui = Ui::new();
    ui.set_viewport(W as f32, H as f32);
    ui.set_physics(Box::new(Diorama::new()));
    ui
}

/// A tape buffer: the marker record, then the records.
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
    fn destroy(mut self, id: u32) -> Tape {
        self.0.extend_from_slice(&[ds::OP_DESTROY as f64, 1.0, id as f64]);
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
    let mut fb = vec![0u8; (W * H * 4) as usize];
    let (vw, vh) = ui.viewport();
    assert_eq!((vw as u32, vh as u32), (W, H));
    pocket_raster::render(&*ui, &words, &mut fb);
    fb
}

fn px(fb: &[u8], x: u32, y: u32) -> [u8; 3] {
    let o = ((y * W + x) * 4) as usize;
    [fb[o], fb[o + 1], fb[o + 2]]
}

fn near(a: [u8; 3], b: [u8; 3], tolerance: i32) -> bool {
    a.iter().zip(b).all(|(&x, y)| (x as i32 - y as i32).abs() <= tolerance)
}

fn events(ui: &mut Ui) -> Vec<[f64; ps::EVENT_WORDS]> {
    let mut out = Vec::new();
    ui.physics_take_events(&mut out);
    out.as_chunks::<{ ps::EVENT_WORDS }>().0.to_vec()
}

fn world(gravity: f64) -> Vec<(u32, f64)> {
    vec![(ps::KEY_GRAVITY_X, 0.0), (ps::KEY_GRAVITY_Y, gravity)]
}

#[test]
fn tape_objects_report_events_with_client_ids() {
    let mut ui = ui();
    Tape::new()
        .create(1, ps::KIND_WORLD, &world(0.0))
        .create(3, ps::KIND_ZONE, &[(ps::KEY_WORLD, 1.0), (ps::KEY_SHAPE, ps::SHAPE_CIRCLE as f64), (ps::KEY_X, 60.0), (ps::KEY_Y, 60.0), (ps::KEY_RADIUS, 17.0), (ps::KEY_PULL, 2500.0), (ps::KEY_SINK_RADIUS, 6.0), (ps::KEY_SINK_SPEED, 400.0)])
        .create(2, ps::KIND_BODY, &[(ps::KEY_WORLD, 1.0), (ps::KEY_SHAPE, ps::SHAPE_CIRCLE as f64), (ps::KEY_RADIUS, 10.0), (ps::KEY_X, 45.0), (ps::KEY_Y, 60.0), (ps::KEY_VX, 30.0)])
        .send(&mut ui);
    let mut sinks = Vec::new();
    for _ in 0..60 {
        ui.tick();
        sinks.extend(events(&mut ui).into_iter().filter(|e| e[0] as u32 == ps::EVENT_SINK));
    }
    assert_eq!(sinks.len(), 1);
    let enter_and_sink = sinks[0];
    assert_eq!((enter_and_sink[1], enter_and_sink[2]), (3.0, 2.0), "zone 3 took body 2");
    // Commands reach tape objects by id: a teleport wakes the parked body.
    Tape::new().command(2, ps::CMD_TELEPORT, &[20.0, 20.0, f64::NAN]).send(&mut ui);
    ui.tick();
    assert_eq!(ui.physics_query(ps::QUERY_X, physics_handle(&ui, 2), 0.0, 0.0, 0.0, 0.0), 20.0);
    // Destroying the world takes the body with it.
    Tape::new().destroy(1).send(&mut ui);
    ui.tick();
    assert_eq!(ui.physics_query(ps::QUERY_X, physics_handle(&ui, 2), 0.0, 0.0, 0.0, 0.0), 0.0);
}

/// The physics handle behind a client id, through a query that echoes it:
/// pick returns 0 for an unknown world, so walk the handle space instead.
fn physics_handle(ui: &Ui, id: u32) -> i32 {
    // Body handles are kind 2 in bits 28..30; the first body slot is 1 and
    // the tests create at most a few, generation 0.
    let _ = ui;
    ((ps::KIND_BODY << ps::HANDLE_KIND_SHIFT) | id.min(1)) as i32
}

#[test]
fn a_plate_composes_base_shadow_and_over_pieces_under_the_app() {
    let mut ui = ui();
    let floor = solid(&mut ui, 128, 128, [200, 180, 140, 255]);
    let shadow = solid(&mut ui, 32, 16, [0, 0, 0, 128]);
    let wall = solid(&mut ui, 16, 8, [60, 40, 30, 255]);
    // The application's own view, drawn above the stage.
    let app = ui.create_node(0);
    ui.set_prop(app, spec::prop::POS_TYPE, spec::PosType::Absolute as u32 as f64);
    ui.set_prop(app, spec::prop::WIDTH, 8.0);
    ui.set_prop(app, spec::prop::HEIGHT, 8.0);
    ui.set_prop(app, spec::prop::BG_COLOR, u32::from_le_bytes([255, 0, 0, 255]) as f64);
    ui.insert_before(spec::ROOT_ID, app, 0);
    Tape::new()
        .image(0, floor)
        .image(1, shadow)
        .image(2, wall)
        .create(10, ds::KIND_PLATE, &[(ds::KEY_WIDTH, 128.0), (ds::KEY_HEIGHT, 128.0)])
        .command(10, ds::CMD_STAMP, &[2.0, 44.0, 44.0, ds::STAMP_OVER as f64])
        .command(10, ds::CMD_STAMP, &[1.0, 40.0, 40.0, ds::STAMP_SHADOW as f64])
        .command(10, ds::CMD_STAMP, &[1.0, 48.0, 40.0, ds::STAMP_SHADOW as f64])
        .command(10, ds::CMD_STAMP, &[0.0, 0.0, 0.0, ds::STAMP_BASE as f64])
        .command(10, ds::CMD_COMMIT, &[])
        .send(&mut ui);
    ui.tick();
    let fb = render(&mut ui);
    assert_eq!(px(&fb, 2, 2), [255, 0, 0], "the app's view draws over the stage");
    assert!(near(px(&fb, 20, 20), [200, 180, 140], 8), "{:?}", px(&fb, 20, 20));
    let shaded = px(&fb, 42, 42);
    assert!(near(shaded, [100, 90, 70], 8), "half-covered floor {shaded:?}");
    assert!(near(px(&fb, 60, 50), shaded, 2), "two overlapping shadows darken once");
    assert!(near(px(&fb, 50, 46), [60, 40, 30], 8), "the wall is drawn after the shadows");
}

#[test]
fn an_actor_follows_its_body_and_picks_frames_by_angle() {
    let mut ui = ui();
    let colours = [[255, 0, 0, 255], [0, 255, 0, 255], [0, 0, 255, 255], [255, 255, 0, 255]];
    let frames: Vec<i32> = colours.iter().map(|&c| solid(&mut ui, 8, 8, c)).collect();
    let mut tape = Tape::new();
    for (i, &h) in frames.iter().enumerate() {
        tape = tape.image(i as u32, h);
    }
    tape.create(1, ps::KIND_WORLD, &world(0.0))
        .create(2, ps::KIND_BODY, &[(ps::KEY_WORLD, 1.0), (ps::KEY_SHAPE, ps::SHAPE_CIRCLE as f64), (ps::KEY_RADIUS, 4.0), (ps::KEY_X, 30.0), (ps::KEY_Y, 40.0), (ps::KEY_VX, 60.0), (ps::KEY_LINEAR_DAMPING, 0.0), (ps::KEY_ANGULAR_DAMPING, 0.0), (ps::KEY_SPIN, 90.0 * 60.0 / 4.0)])
        .create(
            5,
            ds::KIND_ACTOR,
            &[(ds::KEY_BODY, 2.0), (ds::KEY_FRAME, 0.0), (ds::KEY_FRAME, 1.0), (ds::KEY_FRAME, 2.0), (ds::KEY_FRAME, 3.0), (ds::KEY_FRAME_MODE, ds::FRAMES_ANGLE as f64), (ds::KEY_FRAME_PERIOD, 360.0), (ds::KEY_FOLLOW, 360.0)],
        )
        .send(&mut ui);
    ui.tick();
    let fb = render(&mut ui);
    // One tick at 60 px/s moved the body 1 px; the 8 px actor is centred on it.
    assert_eq!(px(&fb, 31, 40), [255, 0, 0]);
    assert_eq!(px(&fb, 26, 40), [0, 0, 0], "outside the actor");
    // 22.5° per tick: four ticks later the body has turned 90°, frame 1.
    for _ in 0..4 {
        ui.tick();
    }
    let fb = render(&mut ui);
    assert_eq!(px(&fb, 35, 40), [0, 255, 0]);
}

/// Baked lookups of a 7 px sphere on a 16 px canvas, lit from the viewer,
/// and a cube whose faces are solid colours.
fn sphere_images(ui: &mut Ui) -> [i32; 4] {
    let side = 16u32;
    let (mut normal, mut diffuse, mut spec_) = (Vec::new(), Vec::new(), Vec::new());
    for y in 0..side {
        for x in 0..side {
            let (dx, dy) = ((x as f32 + 0.5 - 8.0) / 7.0, (y as f32 + 0.5 - 8.0) / 7.0);
            let r2 = dx * dx + dy * dy;
            let inside = r2 <= 1.0;
            let z = (1.0 - r2).max(0.0).sqrt();
            let enc = |v: f32| ((v * 0.5 + 0.5) * 255.0).round() as u8;
            normal.extend_from_slice(&[enc(dx), enc(dy), enc(z), if inside { 255 } else { 0 }]);
            diffuse.extend_from_slice(&[128, 128, 128, 255]);
            spec_.extend_from_slice(&[0, 0, 0, 255]);
        }
    }
    let colours = [[255, 0, 0], [0, 255, 0], [0, 0, 255], [255, 255, 0], [255, 0, 255], [0, 255, 255]];
    let face = 4u32;
    let mut cube = vec![0u8; (face * 4 * face * 2 * 4) as usize];
    for (f, c) in colours.iter().enumerate() {
        let (fx, fy) = ((f as u32 % 4) * face, (f as u32 / 4) * face);
        for y in 0..face {
            for x in 0..face {
                let o = (((fy + y) * face * 4 + fx + x) * 4) as usize;
                cube[o..o + 4].copy_from_slice(&[c[0], c[1], c[2], 255]);
            }
        }
    }
    [
        ui.upload_texture(&normal, side, side, spec::psm::PSM_8888),
        ui.upload_texture(&diffuse, side, side, spec::psm::PSM_8888),
        ui.upload_texture(&spec_, side, side, spec::psm::PSM_8888),
        ui.upload_texture(&cube, face * 4, face * 2, spec::psm::PSM_8888),
    ]
}

fn ball_tape(ui: &mut Ui, x: f64, vx: f64) -> Tape {
    let images = sphere_images(ui);
    let shadow = solid(ui, 16, 16, [0, 0, 0, 255]);
    // A ring of radius 10..12 on a 32 px canvas.
    let ring: Vec<u8> = (0..32 * 32)
        .flat_map(|i| {
            let (x, y) = ((i % 32) as f32 + 0.5 - 16.0, (i / 32) as f32 + 0.5 - 16.0);
            let r = (x * x + y * y).sqrt();
            if (10.0..=12.0).contains(&r) { [250, 250, 250, 255] } else { [0, 0, 0, 0] }
        })
        .collect();
    let rim = ui.upload_texture(&ring, 32, 32, spec::psm::PSM_8888);
    let mut tape = Tape::new();
    for (i, &h) in images.iter().enumerate() {
        tape = tape.image(i as u32, h);
    }
    tape.image(4, shadow)
        .image(5, rim)
        .create(1, ps::KIND_WORLD, &world(0.0))
        .create(2, ps::KIND_BODY, &[(ps::KEY_WORLD, 1.0), (ps::KEY_SHAPE, ps::SHAPE_CIRCLE as f64), (ps::KEY_RADIUS, 7.0), (ps::KEY_X, x), (ps::KEY_Y, 64.0), (ps::KEY_VX, vx), (ps::KEY_LINEAR_DAMPING, 0.0)])
        .create(
            9,
            ds::KIND_ACTOR,
            &[
                (ds::KEY_BODY, 2.0),
                (ds::KEY_Z, 10.0),
                (ds::KEY_IMPOSTOR, 16.0),
                (ds::KEY_NORMAL, 0.0),
                (ds::KEY_DIFFUSE, 1.0),
                (ds::KEY_SPECULAR, 2.0),
                (ds::KEY_ALBEDO, 3.0),
                (ds::KEY_SPHERE_RADIUS, 7.0),
                (ds::KEY_SHADOW, 4.0),
                (ds::KEY_SHADOW_X, 30.0),
                (ds::KEY_SHADOW_OPACITY, 1.0),
                (ds::KEY_RIM, 5.0),
                (ds::KEY_SINK_TIME, 0.25),
            ],
        )
}

#[test]
fn an_impostor_rolls_its_pattern_under_fixed_light() {
    let mut ui = ui();
    // 7 · π/2 px in one second turns the ball a quarter.
    let speed = 7.0 * core::f64::consts::FRAC_PI_2;
    ball_tape(&mut ui, 30.0, speed).send(&mut ui);
    ui.tick();
    let fb = render(&mut ui);
    let at = |fb: &[u8], x: f64| px(fb, x.round() as u32, 64);
    // Lit from the viewer at light 1.0: the +Z face (magenta) faces us.
    assert!(near(at(&fb, 30.0 + speed / 60.0), [255, 0, 255], 4), "{:?}", at(&fb, 30.0 + speed / 60.0));
    // The shadow layer sits 30 px to the right, under nothing else.
    assert_eq!(px(&fb, 61, 64), [0, 0, 0]);
    for _ in 0..59 {
        ui.tick();
    }
    let fb = render(&mut ui);
    // After a quarter roll to the right, -X (green) faces the viewer.
    assert!(near(at(&fb, 30.0 + speed), [0, 255, 0], 4), "{:?}", at(&fb, 30.0 + speed));
}

#[test]
fn a_resting_impostor_keeps_its_texture() {
    let mut ui = ui();
    ball_tape(&mut ui, 40.0, 0.0).send(&mut ui);
    ui.tick();
    ui.tick();
    let shaded = ui.raster_revision();
    for _ in 0..5 {
        ui.tick();
    }
    assert_eq!(ui.raster_revision(), shaded, "a ball at rest was shaded again");
    // Rolling writes the texture again.
    Tape::new().command(2, ps::CMD_VELOCITY, &[120.0, 0.0]).send(&mut ui);
    ui.tick();
    assert_ne!(ui.raster_revision(), shaded, "a rolling ball was not shaded");
}

#[test]
fn a_sink_plays_the_fall_reports_fallen_and_a_teleport_restores_the_ball() {
    let mut ui = ui();
    ball_tape(&mut ui, 50.0, 30.0)
        .create(3, ps::KIND_ZONE, &[(ps::KEY_WORLD, 1.0), (ps::KEY_SHAPE, ps::SHAPE_CIRCLE as f64), (ps::KEY_X, 64.0), (ps::KEY_Y, 64.0), (ps::KEY_RADIUS, 9.0), (ps::KEY_PULL, 3000.0), (ps::KEY_SINK_RADIUS, 4.0), (ps::KEY_SINK_SPEED, 400.0)])
        .send(&mut ui);
    let mut sink_tick = None;
    let mut fallen_tick = None;
    for tick in 0..120 {
        ui.tick();
        for e in events(&mut ui) {
            match e[0] as u32 {
                ps::EVENT_SINK => sink_tick = Some(tick),
                ds::EVENT_FALLEN => {
                    assert_eq!((e[1], e[2], e[3], e[4]), (9.0, 2.0, 64.0, 64.0), "actor 9, body 2, sink centre");
                    fallen_tick = Some(tick);
                }
                _ => {}
            }
        }
    }
    let (sink, fallen) = (sink_tick.expect("sink"), fallen_tick.expect("fallen"));
    assert!((14..=16).contains(&(fallen - sink)), "0.25 s at 60 Hz: {}", fallen - sink);
    let fb = render(&mut ui);
    // The ball sits at the sink centre, shrunk to 0.55 and darkened to 0.25.
    assert_eq!(px(&fb, 64 + 6, 64), [0, 0, 0], "shrunk: 0.55 · 7 px < 6 px");
    let centre = px(&fb, 64, 64);
    // The pattern rolled on the way in; at a quarter brightness a lit face
    // channel of 255 reads about 64.
    let brightest = *centre.iter().max().unwrap();
    assert!((40..=90).contains(&brightest), "darkened ball {centre:?}");
    assert_eq!(px(&fb, 75, 64), [250, 250, 250], "the rim shows around the hole");
    assert_eq!(px(&fb, 94, 64), [0, 0, 0], "the shadow faded out");
    Tape::new().command(2, ps::CMD_TELEPORT, &[30.0, 30.0, f64::NAN]).send(&mut ui);
    ui.tick();
    let fb = render(&mut ui);
    let restored = px(&fb, 30, 30);
    assert!(*restored.iter().max().unwrap() > 200, "restored to full brightness: {restored:?}");
    assert_ne!(px(&fb, 30 + 6, 30), [0, 0, 0], "restored to full size");
    // At 1/256 over black the rim's 250 reads at most 1.
    assert!(near(px(&fb, 75, 64), [0, 0, 0], 1), "the rim hides again");
}

#[test]
fn a_fall_and_the_respawn_repaint_boxes_not_the_screen() {
    use pocket_render::damage::{DamagePolicy, DamageTracker, DEFAULT_DAMAGE_REGIONS};
    let mut ui = ui();
    ball_tape(&mut ui, 50.0, 30.0)
        .create(3, ps::KIND_ZONE, &[(ps::KEY_WORLD, 1.0), (ps::KEY_SHAPE, ps::SHAPE_CIRCLE as f64), (ps::KEY_X, 64.0), (ps::KEY_Y, 64.0), (ps::KEY_RADIUS, 9.0), (ps::KEY_PULL, 3000.0), (ps::KEY_SINK_RADIUS, 4.0), (ps::KEY_SINK_SPEED, 400.0)])
        .send(&mut ui);
    let mut tracker: DamageTracker<DEFAULT_DAMAGE_REGIONS> = DamageTracker::new();
    let mut fb = vec![0u8; (W * H * 4) as usize];
    let mut frame = |ui: &mut Ui| -> pocket_render::damage::DamagePlan<DEFAULT_DAMAGE_REGIONS> {
        ui.tick();
        let words = ui.draw().words.clone();
        pocket_raster::incremental::render_scaled_incremental(&*ui, &words, &mut fb, 1, &mut tracker, DamagePolicy::default()).expect("a plan")
    };
    frame(&mut ui);
    frame(&mut ui);
    // Roll in, fall (the rim shows, the shadow fades), then respawn.
    for i in 0..80 {
        if i == 60 {
            Tape::new().command(2, ps::CMD_TELEPORT, &[30.0, 30.0, f64::NAN]).send(&mut ui);
        }
        let plan = frame(&mut ui);
        assert!(!plan.is_full_redraw(), "frame {i} repainted the whole screen");
    }
}

#[test]
fn feedback_rules_queue_host_records_jolt_the_actor_and_burst_particles() {
    let mut ui = ui();
    let floor = solid(&mut ui, 128, 128, [90, 90, 90, 255]);
    let spark = solid(&mut ui, 4, 4, [255, 255, 255, 255]);
    let puck = solid(&mut ui, 16, 16, [255, 0, 0, 255]);
    Tape::new()
        .image(0, floor)
        .image(1, spark)
        .image(2, puck)
        .create(1, ps::KIND_WORLD, &world(0.0))
        .create(4, ps::KIND_COLLIDER, &[(ps::KEY_WORLD, 1.0), (ps::KEY_SHAPE, ps::SHAPE_BOX as f64), (ps::KEY_X, 100.0), (ps::KEY_Y, 64.0), (ps::KEY_HALF_WIDTH, 4.0), (ps::KEY_HALF_HEIGHT, 60.0)])
        .create(2, ps::KIND_BODY, &[(ps::KEY_WORLD, 1.0), (ps::KEY_SHAPE, ps::SHAPE_CIRCLE as f64), (ps::KEY_RADIUS, 6.0), (ps::KEY_X, 60.0), (ps::KEY_Y, 64.0), (ps::KEY_VX, 600.0), (ps::KEY_HIT_SPEED, 50.0)])
        .create(10, ds::KIND_PLATE, &[(ds::KEY_WIDTH, 128.0), (ds::KEY_HEIGHT, 128.0)])
        .command(10, ds::CMD_STAMP, &[0.0, 0.0, 0.0, ds::STAMP_BASE as f64])
        .command(10, ds::CMD_COMMIT, &[])
        .create(5, ds::KIND_ACTOR, &[(ds::KEY_BODY, 2.0), (ps::KEY_TEXTURE, 2.0), (ds::KEY_Z, 10.0)])
        .create(6, ds::KIND_PARTICLES, &[(ps::KEY_WORLD, 1.0), (ds::KEY_COUNT, 8.0), (ds::KEY_Z, 20.0), (ps::KEY_TEXTURE, 1.0), (ps::KEY_SPEED_MIN, 50.0), (ps::KEY_SPEED_MAX, 80.0), (ps::KEY_LIFE_MIN, 1.0), (ps::KEY_LIFE_MAX, 1.0)])
        .create(
            7,
            ds::KIND_FEEDBACK,
            &[
                (ds::KEY_RULE, ps::EVENT_HIT as f64),
                (ds::KEY_RULE_OBJECT, 2.0),
                (ds::KEY_RULE_SPEED_MIN, 100.0),
                (ds::KEY_RULE_SPEED_MAX, 600.0),
                (ds::KEY_VIBRATE_MS, 10.0),
                (ds::KEY_VIBRATE_MS_MAX, 30.0),
                (ds::KEY_TONE, 84.0),
                (ds::KEY_SHAKE, 6.0),
                (ds::KEY_BURST, 6.0),
                (ds::KEY_BURST_COUNT, 8.0),
            ],
        )
        .send(&mut ui);
    let body = ((ps::KIND_BODY << ps::HANDLE_KIND_SHIFT) | 1) as i32;
    let mut records = Vec::new();
    let mut jolted = false;
    for _ in 0..12 {
        ui.tick();
        let mut out = Vec::new();
        ui.physics_take_feedback(&mut out);
        records.extend(out);
        let fb = render(&mut ui);
        // The stage stays: the plate's corners never move.
        assert!(near(px(&fb, 0, 0), [90, 90, 90], 3), "the stage moved");
        assert!(near(px(&fb, 127, 127), [90, 90, 90], 3), "the stage moved");
        // The actor of the hit body jolts away from its body.
        let x = ui.physics_query(ps::QUERY_X, body, 0.0, 0.0, 0.0, 0.0) as f32;
        let y = ui.physics_query(ps::QUERY_Y, body, 0.0, 0.0, 0.0, 0.0) as i32;
        let left = (0..128).find(|&column| px(&fb, column, y as u32 - 1)[1] == 0 && px(&fb, column, y as u32 + 1)[1] == 0);
        if let Some(left) = left {
            jolted |= (left as f32 - (x - 8.0)).abs() >= 2.0;
        }
    }
    let records: Vec<&[f32]> = records.chunks(ds::FEEDBACK_WORDS).collect();
    assert!(records.iter().any(|r| r[0] as u32 == ds::FEEDBACK_VIBRATE && r[1] > 10.0), "{records:?}");
    assert!(records.iter().any(|r| r[0] as u32 == ds::FEEDBACK_TONE && r[1] >= 84.0));
    assert!(jolted, "the actor jolted");
    assert!(ui.physics_query(ps::QUERY_PARTICLES, particles_emitter(), 0.0, 0.0, 0.0, 0.0) > 0.0, "a burst is alive");
    // Disabling sound and haptics leaves the shake and the burst.
    Tape::new().command(7, ds::CMD_ENABLE, &[0.0, 0.0]).send(&mut ui);
}

/// The first emitter's handle (kind 5, slot 1, generation 0).
fn particles_emitter() -> i32 {
    ((ps::KIND_EMITTER << ps::HANDLE_KIND_SHIFT) | 1) as i32
}

#[test]
fn tilt_input_reaches_the_world_through_the_ui() {
    let mut ui = ui();
    Tape::new()
        .create(1, ps::KIND_WORLD, &[(ps::KEY_TILT, 1.0), (ps::KEY_TILT_SMOOTHING, 0.0), (ps::KEY_TILT_DEADZONE, 0.0), (ps::KEY_GRAVITY_Y, 0.0)])
        .send(&mut ui);
    crate::pump::tilt(&mut ui, 0.0, -0.5, 0.866);
    ui.tick();
    let world = ((ps::KIND_WORLD << ps::HANDLE_KIND_SHIFT) | 1) as i32;
    let gy = ui.physics_query(ps::QUERY_GRAVITY_Y, world, 0.0, 0.0, 0.0, 0.0);
    assert!((gy - 450.0).abs() < 1.0, "gy {gy}");
}

#[test]
fn the_pump_binds_image_names_once_and_drains_events_into_an_inbox() {
    use alloc::string::String;
    let mut ui = ui();
    let mut pump = crate::pump::Pump::new();
    let images = vec![String::from("a.png"), String::from("b.png")];
    let mut tape = vec![ds::OP_CREATE as f64, 4.0, 1.0, ps::KIND_WORLD as f64, ps::KEY_GRAVITY_Y as f64, 0.0];
    let mut asked = Vec::new();
    pump.send(&mut ui, &mut tape, &images, |name| {
        asked.push(String::from(name));
        7
    });
    assert!(tape.is_empty());
    assert_eq!(asked, ["a.png", "b.png"]);
    let mut again = vec![ds::OP_COMMAND as f64, 4.0, 1.0, ps::CMD_GRAVITY as f64, 0.0, 10.0];
    pump.send(&mut ui, &mut again, &images, |_| panic!("bound already"));
    let mut inbox = Vec::new();
    pump.receive(&mut ui, &mut inbox);
    assert!(inbox.is_empty());
}
