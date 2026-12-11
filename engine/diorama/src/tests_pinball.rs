//! Tests of the parts a pinball table uses, end to end through `Ui` and
//! checked on the software rasterizer's pixels: a flipper actor following a
//! button-driven body, a lamp a kick flashes, a counter, an actor raised by
//! its body's layer, and a mirror ball reading its plate.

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
    let mut fb = vec![0u8; (W * H * 4) as usize];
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

fn world() -> Vec<(u32, f64)> {
    vec![(ps::KEY_GRAVITY_X, 0.0), (ps::KEY_GRAVITY_Y, 0.0), (ps::KEY_MAX_TRAVEL, 4.0)]
}

#[test]
fn a_flipper_actor_shows_the_frame_of_its_drive_angle_when_its_button_is_held() {
    let mut ui = ui();
    // Three frames: rest (red), mid (green), active (blue).
    let frames = [[255, 0, 0, 255], [0, 255, 0, 255], [0, 0, 255, 255]].map(|c| solid(&mut ui, 16, 16, c));
    Tape::new()
        .image(0, frames[0])
        .image(1, frames[1])
        .image(2, frames[2])
        .create(1, ps::KIND_WORLD, &world())
        .create(
            2,
            ps::KIND_BODY,
            &[
                (ps::KEY_WORLD, 1.0),
                (ps::KEY_SHAPE, ps::SHAPE_BOX as f64),
                (ps::KEY_HALF_WIDTH, 20.0),
                (ps::KEY_HALF_HEIGHT, 4.0),
                (ps::KEY_SHAPE_X, 20.0),
                (ps::KEY_X, 40.0),
                (ps::KEY_Y, 64.0),
                (ps::KEY_DRIVE, ps::DRIVE_TURN as f64),
                (ps::KEY_DRIVE_BUTTONS, 0x100 as f64),
                (ps::KEY_DRIVE_REST, 30.0),
                (ps::KEY_DRIVE_ACTIVE, -30.0),
                (ps::KEY_DRIVE_SPEED, 1800.0),
            ],
        )
        // The frames are drawn about the pivot: the actor sits on the body
        // position.
        .create(
            3,
            ds::KIND_ACTOR,
            &[(ds::KEY_BODY, 2.0), (ds::KEY_FRAME, 0.0), (ds::KEY_FRAME, 1.0), (ds::KEY_FRAME, 2.0), (ds::KEY_FRAME_MODE, ds::FRAMES_RANGE as f64), (ds::KEY_RANGE_FROM, 30.0), (ds::KEY_RANGE_TO, -30.0)],
        )
        .send(&mut ui);
    ui.tick();
    assert_eq!(px(&render(&mut ui), 40, 64), [255, 0, 0], "at rest");
    // The buttons channel, as the runtime sends it before a frame's ticks.
    ui.physics_input(ps::INPUT_BUTTONS, &[0x100 as f32]);
    ui.tick();
    assert_eq!(px(&render(&mut ui), 40, 64), [0, 255, 0], "half way after one tick at 1800°/s");
    ui.tick();
    assert_eq!(px(&render(&mut ui), 40, 64), [0, 0, 255], "at the active end");
    let kinds: Vec<u32> = events(&mut ui).iter().map(|e| e[0] as u32).collect();
    assert!(kinds.contains(&ps::EVENT_DRIVE), "{kinds:?}");
}

#[test]
fn a_kick_flashes_its_lamp_which_fades_back_to_the_plate() {
    let mut ui = ui();
    let floor = solid(&mut ui, 128, 128, [40, 40, 40, 255]);
    let lit = solid(&mut ui, 16, 16, [255, 220, 0, 255]);
    Tape::new()
        .image(0, floor)
        .image(1, lit)
        .create(10, ds::KIND_PLATE, &[(ds::KEY_WIDTH, 128.0), (ds::KEY_HEIGHT, 128.0)])
        .command(10, ds::CMD_STAMP, &[0.0, 0.0, 0.0, ds::STAMP_BASE as f64, 1.0])
        .command(10, ds::CMD_COMMIT, &[])
        .create(1, ps::KIND_WORLD, &world())
        .create(4, ps::KIND_COLLIDER, &[(ps::KEY_WORLD, 1.0), (ps::KEY_SHAPE, ps::SHAPE_CIRCLE as f64), (ps::KEY_X, 64.0), (ps::KEY_Y, 64.0), (ps::KEY_RADIUS, 12.0), (ps::KEY_KICK, 400.0)])
        .create(5, ps::KIND_BODY, &[(ps::KEY_WORLD, 1.0), (ps::KEY_SHAPE, ps::SHAPE_CIRCLE as f64), (ps::KEY_RADIUS, 5.0), (ps::KEY_X, 64.0), (ps::KEY_Y, 30.0), (ps::KEY_VY, 300.0)])
        // The bumper's lit cap, at its centre.
        .create(6, ds::KIND_ACTOR, &[(ps::KEY_TEXTURE, 1.0), (ps::KEY_X, 64.0), (ps::KEY_Y, 64.0), (ds::KEY_Z, 5.0), (ds::KEY_LAMP, 1.0), (ds::KEY_DECAY, 0.25)])
        .create(7, ds::KIND_FEEDBACK, &[(ds::KEY_RULE, ps::EVENT_KICK as f64), (ds::KEY_RULE_OBJECT, 4.0), (ds::KEY_FLASH, 6.0), (ds::KEY_FLASH_LEVEL, 1.0)])
        .send(&mut ui);
    ui.tick();
    assert!(near(px(&render(&mut ui), 64, 64), [40, 40, 40], 3), "dark before the hit");
    let mut kicked = false;
    let mut brightest = 0;
    for _ in 0..12 {
        ui.tick();
        kicked |= events(&mut ui).iter().any(|e| e[0] as u32 == ps::EVENT_KICK && e[1] == 4.0 && e[2] == 5.0);
        brightest = brightest.max(px(&render(&mut ui), 64, 64)[0]);
    }
    assert!(kicked, "the bumper kicked the ball, events carry client ids");
    assert!(brightest > 200, "the lamp flashed: {brightest}");
    for _ in 0..20 {
        ui.tick();
    }
    assert!(near(px(&render(&mut ui), 64, 64), [40, 40, 40], 3), "faded back to the plate");
    // A steady light from the tape.
    Tape::new().command(6, ds::CMD_LIGHT, &[1.0, 0.0]).send(&mut ui);
    ui.tick();
    assert_eq!(px(&render(&mut ui), 64, 64), [255, 220, 0]);
}

#[test]
fn a_counter_shows_its_value_and_steps_changed_digits() {
    let mut ui = ui();
    // Digit d is a solid grey of value 20·d + 30.
    let mut tape = Tape::new();
    for d in 0..10u32 {
        let v = (20 * d + 30) as u8;
        let h = solid(&mut ui, 8, 16, [v, v, v, 255]);
        tape = tape.image(d, h);
    }
    tape.create(
        3,
        ds::KIND_COUNTER,
        &[
            (ps::KEY_X, 64.0),
            (ps::KEY_Y, 64.0),
            (ds::KEY_DIGITS, 4.0),
            (ds::KEY_DIGIT_STEP, 10.0),
            (ds::KEY_FLIP_TIME, 0.1),
            (ds::KEY_FRAME, 0.0),
            (ds::KEY_FRAME, 1.0),
            (ds::KEY_FRAME, 2.0),
            (ds::KEY_FRAME, 3.0),
            (ds::KEY_FRAME, 4.0),
            (ds::KEY_FRAME, 5.0),
            (ds::KEY_FRAME, 6.0),
            (ds::KEY_FRAME, 7.0),
            (ds::KEY_FRAME, 8.0),
            (ds::KEY_FRAME, 9.0),
        ],
    )
    .command(3, ds::CMD_VALUE, &[407.0])
    .send(&mut ui);
    for _ in 0..12 {
        ui.tick();
    }
    let fb = render(&mut ui);
    // Digit centres at 64 + (i - 1.5) · 10: 49, 59, 69, 79.
    assert!(near(px(&fb, 49, 64), [0, 0, 0], 1), "a leading blank shows nothing");
    assert_eq!(px(&fb, 59, 64), [110, 110, 110], "4");
    assert_eq!(px(&fb, 69, 64), [30, 30, 30], "0");
    assert_eq!(px(&fb, 79, 64), [170, 170, 170], "7");
    Tape::new().command(3, ds::CMD_VALUE, &[409.0]).send(&mut ui);
    // One step per 0.1 s (6 ticks): 7 → 8 → 9, the other digits stay.
    for _ in 0..3 {
        ui.tick();
    }
    let fb = render(&mut ui);
    assert_eq!(px(&fb, 79, 64), [170, 170, 170], "7 until the first step");
    assert_eq!(px(&fb, 59, 64), [110, 110, 110], "unchanged digits stay");
    for _ in 0..6 {
        ui.tick();
    }
    assert_eq!(px(&render(&mut ui), 79, 64), [190, 190, 190], "8");
    for _ in 0..6 {
        ui.tick();
    }
    assert_eq!(px(&render(&mut ui), 79, 64), [210, 210, 210], "9");
}

#[test]
fn a_ball_on_a_raised_layer_draws_over_the_ramp_and_under_it_otherwise() {
    let mut ui = ui();
    let ball = solid(&mut ui, 8, 8, [255, 255, 255, 255]);
    let ramp = solid(&mut ui, 64, 128, [0, 120, 255, 255]);
    Tape::new()
        .image(0, ball)
        .image(1, ramp)
        .create(1, ps::KIND_WORLD, &world())
        // The ramp entrance zone lifts bodies to layer 2.
        .create(4, ps::KIND_ZONE, &[(ps::KEY_WORLD, 1.0), (ps::KEY_SHAPE, ps::SHAPE_BOX as f64), (ps::KEY_X, 100.0), (ps::KEY_Y, 64.0), (ps::KEY_HALF_WIDTH, 8.0), (ps::KEY_HALF_HEIGHT, 64.0), (ps::KEY_TO_LAYER, 2.0), (ps::KEY_TO_MASK, 2.0)])
        .create(2, ps::KIND_BODY, &[(ps::KEY_WORLD, 1.0), (ps::KEY_SHAPE, ps::SHAPE_CIRCLE as f64), (ps::KEY_RADIUS, 4.0), (ps::KEY_X, 20.0), (ps::KEY_Y, 64.0), (ps::KEY_VX, 60.0), (ps::KEY_LINEAR_DAMPING, 0.0)])
        .create(5, ds::KIND_ACTOR, &[(ds::KEY_BODY, 2.0), (ds::KEY_FRAME, 0.0), (ds::KEY_Z, 10.0), (ds::KEY_RAISE_LAYER, 2.0), (ds::KEY_RAISE_Z, 30.0), (ds::KEY_RAISE_SCALE, 1.5)])
        // The ramp overlay between the two orders.
        .create(6, ds::KIND_ACTOR, &[(ps::KEY_TEXTURE, 1.0), (ps::KEY_X, 60.0), (ps::KEY_Y, 64.0), (ds::KEY_Z, 20.0)])
        .send(&mut ui);
    // Under the ramp (x 28..92) the overlay hides the ball.
    for _ in 0..40 {
        ui.tick();
    }
    let x = ui.physics_query(ps::QUERY_X, (ps::KIND_BODY << ps::HANDLE_KIND_SHIFT | 1) as i32, 0.0, 0.0, 0.0, 0.0);
    assert!((55.0..65.0).contains(&x), "{x}");
    assert!(near(px(&render(&mut ui), x as u32, 64), [0, 120, 255], 2), "under the ramp");
    // Through the entrance zone the ball is raised; send it back over the ramp.
    for _ in 0..60 {
        ui.tick();
    }
    Tape::new().command(2, ps::CMD_VELOCITY, &[-120.0, 0.0, 0.0]).send(&mut ui);
    for _ in 0..30 {
        ui.tick();
    }
    let x = ui.physics_query(ps::QUERY_X, (ps::KIND_BODY << ps::HANDLE_KIND_SHIFT | 1) as i32, 0.0, 0.0, 0.0, 0.0);
    assert!((50.0..70.0).contains(&x), "{x}");
    let fb = render(&mut ui);
    assert_eq!(px(&fb, x as u32, 64), [255, 255, 255], "over the ramp");
    // Scaled 1.5: 12 px across.
    assert_eq!(px(&fb, x as u32 + 5, 64), [255, 255, 255]);
}

/// A 16 px sphere canvas (radius 7) with flat grey light and no highlight.
fn grey_sphere(ui: &mut Ui) -> [i32; 4] {
    let side = 16u32;
    let (mut normal, mut diffuse, mut spec_) = (Vec::new(), Vec::new(), Vec::new());
    for y in 0..side {
        for x in 0..side {
            let (dx, dy) = ((x as f32 + 0.5 - 8.0) / 7.0, (y as f32 + 0.5 - 8.0) / 7.0);
            let r2 = dx * dx + dy * dy;
            let z = (1.0 - r2).max(0.0).sqrt();
            let enc = |v: f32| ((v * 0.5 + 0.5) * 255.0).round() as u8;
            normal.extend_from_slice(&[enc(dx), enc(dy), enc(z), if r2 <= 1.0 { 255 } else { 0 }]);
            diffuse.extend_from_slice(&[128, 128, 128, 255]);
            spec_.extend_from_slice(&[0, 0, 0, 255]);
        }
    }
    let cube = vec![90u8; 16 * 8 * 4];
    [
        ui.upload_texture(&normal, side, side, spec::psm::PSM_8888),
        ui.upload_texture(&diffuse, side, side, spec::psm::PSM_8888),
        ui.upload_texture(&spec_, side, side, spec::psm::PSM_8888),
        ui.upload_texture(&cube, 16, 8, spec::psm::PSM_8888),
    ]
}

#[test]
fn a_mirror_ball_reflects_the_plate_beside_it() {
    let mut ui = ui();
    let [n, d, s, c] = grey_sphere(&mut ui);
    // A plate: blue on the left half, red on the right.
    let blue = solid(&mut ui, 64, 128, [0, 0, 255, 255]);
    let red = solid(&mut ui, 64, 128, [255, 0, 0, 255]);
    let mut tape = Tape::new().image(0, n).image(1, d).image(2, s).image(3, c).image(4, blue).image(5, red);
    tape = tape
        .create(10, ds::KIND_PLATE, &[(ds::KEY_WIDTH, 128.0), (ds::KEY_HEIGHT, 128.0)])
        .command(10, ds::CMD_STAMP, &[4.0, 0.0, 0.0, ds::STAMP_BASE as f64, 1.0])
        .command(10, ds::CMD_STAMP, &[5.0, 64.0, 0.0, ds::STAMP_BASE as f64, 1.0])
        .command(10, ds::CMD_COMMIT, &[])
        .create(1, ps::KIND_WORLD, &world())
        .create(2, ps::KIND_BODY, &[(ps::KEY_WORLD, 1.0), (ps::KEY_SHAPE, ps::SHAPE_CIRCLE as f64), (ps::KEY_RADIUS, 7.0), (ps::KEY_X, 64.0), (ps::KEY_Y, 64.0)])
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
                (ds::KEY_REFLECT, 10.0),
                (ds::KEY_REFLECTIVITY, 0.2),
                (ds::KEY_REFLECT_EDGE, 0.95),
            ],
        );
    tape.send(&mut ui);
    ui.tick();
    ui.tick();
    let fb = render(&mut ui);
    let left = px(&fb, 58, 64);
    let right = px(&fb, 69, 64);
    let centre = px(&fb, 64, 64);
    assert!(left[2] as i32 > left[0] as i32 + 60, "the left rim mirrors blue: {left:?}");
    assert!(right[0] as i32 > right[2] as i32 + 60, "the right rim mirrors red: {right:?}");
    assert!(near(centre, [90, 90, 90], 12), "the centre faces the room: {centre:?}");
}

#[test]
fn lamps_counters_raised_balls_and_bursts_keep_the_draw_list() {
    // A presenter that diffs draw lists (pocket-render's damage tracker)
    // repaints the whole screen when the operations' count or order
    // changes. Every part here changes only its own box.
    use pocket_render::damage::{DamagePolicy, DamageTracker, DEFAULT_DAMAGE_REGIONS};
    let mut ui = ui();
    let floor = solid(&mut ui, 128, 128, [40, 40, 40, 255]);
    let lit = solid(&mut ui, 16, 16, [255, 220, 0, 255]);
    let ball = solid(&mut ui, 8, 8, [255, 255, 255, 255]);
    let spark = solid(&mut ui, 4, 4, [255, 0, 255, 255]);
    let mut tape = Tape::new().image(0, floor).image(1, lit).image(2, ball).image(3, spark);
    for d in 0..10u32 {
        let v = (20 * d + 30) as u8;
        let h = solid(&mut ui, 8, 16, [v, v, v, 255]);
        tape = tape.image(10 + d, h);
    }
    let mut counter = vec![(ps::KEY_X, 64.0), (ps::KEY_Y, 100.0), (ds::KEY_DIGITS, 4.0), (ds::KEY_DIGIT_STEP, 10.0), (ds::KEY_FLIP_TIME, 0.1)];
    for d in 0..10 {
        counter.push((ds::KEY_FRAME, (10 + d) as f64));
    }
    tape.create(10, ds::KIND_PLATE, &[(ds::KEY_WIDTH, 128.0), (ds::KEY_HEIGHT, 128.0)])
        .command(10, ds::CMD_STAMP, &[0.0, 0.0, 0.0, ds::STAMP_BASE as f64, 1.0])
        .command(10, ds::CMD_COMMIT, &[])
        .create(1, ps::KIND_WORLD, &world())
        .create(4, ps::KIND_ZONE, &[(ps::KEY_WORLD, 1.0), (ps::KEY_SHAPE, ps::SHAPE_BOX as f64), (ps::KEY_X, 90.0), (ps::KEY_Y, 40.0), (ps::KEY_HALF_WIDTH, 6.0), (ps::KEY_HALF_HEIGHT, 40.0), (ps::KEY_TO_LAYER, 2.0), (ps::KEY_TO_MASK, 2.0)])
        .create(2, ps::KIND_BODY, &[(ps::KEY_WORLD, 1.0), (ps::KEY_SHAPE, ps::SHAPE_CIRCLE as f64), (ps::KEY_RADIUS, 4.0), (ps::KEY_X, 20.0), (ps::KEY_Y, 40.0), (ps::KEY_VX, 90.0), (ps::KEY_LINEAR_DAMPING, 0.0)])
        .create(5, ds::KIND_ACTOR, &[(ds::KEY_BODY, 2.0), (ds::KEY_FRAME, 2.0), (ds::KEY_Z, 10.0), (ds::KEY_RAISE_LAYER, 2.0), (ds::KEY_RAISE_Z, 30.0), (ds::KEY_RAISE_SCALE, 1.5)])
        .create(6, ds::KIND_ACTOR, &[(ps::KEY_TEXTURE, 1.0), (ps::KEY_X, 30.0), (ps::KEY_Y, 90.0), (ds::KEY_Z, 5.0), (ds::KEY_LAMP, 1.0), (ds::KEY_DECAY, 0.2)])
        .create(7, ds::KIND_COUNTER, &counter)
        .create(8, ds::KIND_PARTICLES, &[(ps::KEY_WORLD, 1.0), (ds::KEY_COUNT, 6.0), (ps::KEY_TEXTURE, 3.0), (ps::KEY_LIFE_MIN, 0.2), (ps::KEY_LIFE_MAX, 0.2), (ps::KEY_SPEED_MIN, 20.0), (ps::KEY_SPEED_MAX, 30.0), (ps::KEY_MIN_OPACITY, 1.0 / 256.0), (ps::KEY_ANGLE, 0.0), (ds::KEY_Z, 50.0)])
        .command(7, ds::CMD_VALUE, &[7.0])
        .send(&mut ui);
    let mut tracker: DamageTracker<DEFAULT_DAMAGE_REGIONS> = DamageTracker::new();
    let mut fb = vec![0u8; (W * H * 4) as usize];
    let mut frame = |ui: &mut Ui| -> pocket_render::damage::DamagePlan<DEFAULT_DAMAGE_REGIONS> {
        ui.tick();
        let words = ui.draw().words.clone();
        pocket_raster::incremental::render_scaled_incremental(&*ui, &words, &mut fb, 1, &mut tracker, DamagePolicy::default()).expect("a plan")
    };
    for _ in 0..12 {
        frame(&mut ui);
    }
    let mut raised = false;
    for i in 0..60 {
        match i {
            2 => Tape::new().command(6, ds::CMD_FLASH, &[1.0]).send(&mut ui),
            20 => Tape::new().command(6, ds::CMD_LIGHT, &[1.0, 6.0]).send(&mut ui),
            30 => Tape::new().command(7, ds::CMD_VALUE, &[1250.0]).send(&mut ui),
            36 => Tape::new().command(8, ds::CMD_EMIT, &[64.0, 64.0, 6.0, -90.0, 360.0, 1.0]).send(&mut ui),
            45 => Tape::new().command(6, ds::CMD_LIGHT, &[0.0, 0.0]).command(7, ds::CMD_VALUE, &[3.0]).send(&mut ui),
            _ => {}
        }
        let plan = frame(&mut ui);
        raised |= ui.physics_query(ps::QUERY_LAYER, (ps::KIND_BODY << ps::HANDLE_KIND_SHIFT | 1) as i32, 0.0, 0.0, 0.0, 0.0) == 2.0;
        assert!(!plan.is_full_redraw(), "frame {i} repainted the whole screen");
    }
    assert!(raised, "the ball crossed onto the raised layer during the run");
}
