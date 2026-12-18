//! Small word-aligned SZC1 fixtures exercise the public API with no map
//! download, PSP compiler or graphics context.
use pocket_cruise::{COLS, City, Command, LANE, Model, Overlay, ROWS, Session};
use serde_json::Value;

struct Circuit {
    map: Vec<u32>,
    english: Vec<u32>,
    english_bytes: usize,
}

fn strings(names: &[&str], base: usize) -> (Vec<u32>, Vec<u8>) {
    let mut text = Vec::new();
    let ids = names
        .iter()
        .map(|name| {
            let at = (base + text.len()) as u32;
            text.extend_from_slice(name.as_bytes());
            text.push(0);
            at
        })
        .collect();
    (ids, text)
}

fn append_bytes(words: &mut Vec<u32>, bytes: &[u8]) {
    let offset = words.len() * 4;
    words.resize(words.len() + bytes.len().div_ceil(4), 0);
    bytemuck::cast_slice_mut::<_, u8>(words)[offset..offset + bytes.len()].copy_from_slice(bytes);
}

impl Circuit {
    // Four 900 m straights, including a right angle across the lap seam.
    // Leave the sign table unchanged to keep geometry independent of arrows.
    fn square(side: f32) -> Self {
        let mut fixture = Self::new("東", "East");
        let road = fixture.map[4] as usize / 4;
        for i in 0..600 {
            let t = (i % 150) as f32 * 6.;
            let (x, y) = match i / 150 {
                0 => (0., -t),
                1 => (t, -900.),
                2 => (900., t - 900.),
                _ => (900. - t, 0.),
            };
            fixture.map[road + 5 * i] = (5000. + x * side).to_bits();
            fixture.map[road + 5 * i + 1] = (5000. + y).to_bits();
        }
        fixture
    }

    // Most samples are 6 m apart at 6 m/s. Two seconds of braking
    // precede a seven-second red light and two seconds of acceleration.
    fn new(local: &str, translated: &str) -> Self {
        let mut map = vec![0u32; 22];
        map[0] = u32::from_le_bytes(*b"SZC1");
        map[2] = 6f32.to_bits();
        map[3] = 609f32.to_bits();
        let mut section = |slot: usize, count: usize, words: &[u32]| {
            map[4 + 2 * slot] = (map.len() * 4) as u32;
            map[5 + 2 * slot] = count as u32;
            map.extend_from_slice(words);
        };
        let mut road = vec![];
        for i in 0..600 {
            let theta = i as f32 * std::f32::consts::TAU / 600.;
            let (s, c) = theta.sin_cos();
            let speed = if i == 100 { 0 } else { 600 };
            let arrival = (i + match i {
                0..=99 => 0,
                100 => 1,
                _ => 9,
            }) as f32;
            road.extend([
                (5000. + 573. * s).to_bits(),
                (5000. + 573. * c).to_bits(),
                1 | (30 << 16) | (3 << 24),
                speed << 16,
                arrival.to_bits(),
            ]);
        }
        section(0, 600, &road);
        section(1, 3, &[0, 0, 200, 2, 400, 1]);
        section(
            2,
            2,
            &[30, 1 | (90 << 16), 370, 2 | ((-64i16 as u16 as u32) << 16)],
        );
        section(3, 2, &[101, 7, 300, 0]);
        section(4, COLS * ROWS + 1, &vec![0; 2 * (COLS * ROWS + 1)]);
        section(5, 0, &[]);
        section(6, 0, &[]);
        let (names, table) = strings(&["区", local, "駅"], 0);
        section(7, 3, &names);
        section(8, table.len(), &[]);
        append_bytes(&mut map, &table);
        map[1] = (map.len() * 4) as u32;
        let (mut english, bytes) = strings(&["Ward", translated, "Station"], 12);
        let english_bytes = english.len() * 4 + bytes.len();
        append_bytes(&mut english, &bytes);
        Self {
            map,
            english,
            english_bytes,
        }
    }

    fn open<'a>(&'a self, title: &'a str, lang: &'a str) -> Option<City<'a>> {
        City::open(
            title,
            lang,
            bytemuck::cast_slice(&self.map),
            &bytemuck::cast_slice::<_, u8>(&self.english)[..self.english_bytes],
        )
    }
}

#[test]
fn right_angles_preserve_depth_lane_normals_and_traffic_heading() {
    for side in [-1., 1.] {
        let src = Circuit::square(side);
        let cities = [src.open("Test", "ja").unwrap()];
        let mut game = Session::new(&cities);
        for start in [147, 597] {
            game.seek(start);
            let f = game.frame();
            let entry = f.section(0.);
            let apex = f.section(18.);
            let exit = f.section(36.);
            assert!(entry.yaw().abs() < 0.001);
            assert!((apex.yaw().to_degrees() - side * 45.).abs() < 0.01);
            assert!((exit.yaw().to_degrees() - side * 90.).abs() < 0.01);
            assert!((exit.center.x - side * 18.).abs() < 0.001);
            assert!((exit.center.y - 18.).abs() < 0.001);
            let lane = exit.offset(LANE);
            assert!((lane.x - exit.center.x).abs() < 0.001);
            assert!((lane.y - exit.center.y + side * LANE).abs() < 0.001);
            let mut seen = false;
            f.traffic(|car| {
                if car.lateral * side > 8. {
                    assert!((car.yaw - exit.yaw()).abs() < 0.001);
                    assert!((car.ahead - exit.center.y).abs() <= LANE + 0.001);
                    seen = true;
                }
            });
            assert!(seen);
        }
    }
}

#[test]
fn car_turns_before_the_chase_view_and_steering_unwinds_on_exit() {
    for side in [-1., 1.] {
        let src = Circuit::square(side);
        let cities = [src.open("Test", "ja").unwrap()];
        let mut game = Session::new(&cities);
        game.seek(150);
        let apex = game.frame().ego();
        assert!((apex.yaw.to_degrees() - side * 45.).abs() < 0.01);
        assert!(apex.steer * side > 0.1);
        game.advance(2_000_000);
        let exit = game.frame().ego();
        assert!((exit.yaw.to_degrees() - side * 90.).abs() < 0.01);
        assert!(exit.steer.abs() < 0.001);
        game.command(Command::Pause);
        game.advance(5_000_000);
        assert_eq!(game.frame().ego().yaw, exit.yaw);
        game.command(Command::Pause);
        game.advance(3_000_000);
        assert!(game.frame().ego().yaw.abs() < 0.001);
    }
}

#[test]
fn pack_rejects_bad_spans_ids_timestamps_and_catalogs() {
    let mut src = Circuit::new("福田", "Futian");
    let valid = src.open("Shenzhen", "zh").unwrap();
    assert_eq!(valid.length(), 3600.);
    assert_eq!(valid.sample(-1).arrival, 608.);
    assert_eq!(valid.sample(600).arrival, 0.);
    assert_eq!(valid.name(1, true), "Futian");
    assert!(valid.tile(COLS * ROWS).0.is_empty());
    let road = src.map[4] as usize / 4;
    let lights = src.map[10] as usize / 4;
    let stops = src.map[6] as usize / 4;
    let tiles = src.map[12] as usize / 4;
    for (index, word) in [
        (0, 0),
        (1, 4),
        (2, f32::NAN.to_bits()),
        (3, 0),
        (4, 89),
        (5, u32::MAX),
        (7, 1),
        (road + 2, 0xffff_ffff),
        (road + 9, 0),
        (road, f32::NAN.to_bits()),
        (stops + 2, 0),
        (lights, 0),
        (lights, 98),
        (tiles + 2, 2),
    ] {
        let old = std::mem::replace(&mut src.map[index], word);
        assert!(src.open("Test", "zh").is_none(), "accepted field {index}");
        src.map[index] = old;
    }
    src.english[0] = 8;
    assert!(src.open("Test", "zh").is_none());
}

#[test]
fn speed_and_brake_lights_follow_the_signal_timeline() {
    let src = Circuit::new("東", "East");
    let cities = [src.open("Kyoto", "ja").unwrap()];
    let mut session = Session::new(&cities);
    session.seek(99);
    assert!(session.frame().braking());
    session.advance(1_000_000);
    let middle = session.frame();
    assert_eq!(middle.mps, 3.);
    assert_eq!(middle.part, 0.75);
    session.advance(1_000_000);
    let stopped = session.frame();
    assert!(stopped.red && stopped.ego().brake);
    assert_eq!(
        (stopped.wait, stopped.speed(), stopped.to_signal),
        (7., 0, 6.)
    );
    session.advance(6_999_999);
    assert_eq!(session.frame().distance, stopped.distance);
    session.advance(1);
    assert!(!session.frame().red);
    session.advance(2_000_000);
    let moving = session.frame();
    assert_eq!((moving.at, moving.mps), (101, 6.));
    assert!(!moving.ego().brake);
    let mut count = 0;
    moving.traffic(|v| {
        assert_ne!(v.model, Model::Fastback);
        assert!(v.lateral.is_finite() && v.ahead.is_finite() && v.yaw.is_finite());
        count += 1;
    });
    assert!((1..=5).contains(&count));
}

#[test]
fn pause_help_seek_and_city_controls_are_independent() {
    use Command::*;
    let src = Circuit::new("東", "East");
    let cities = [
        src.open("Kyoto", "ja").unwrap(),
        src.open("Shenzhen", "zh").unwrap(),
    ];
    let mut game = Session::new(&cities);
    game.command(Rate);
    game.command(Rate);
    game.command(Language);
    game.command(Theme);
    game.command(Overview);
    game.command(Zoom);
    assert!(!game.settings().overview);
    for _ in 0..3 {
        game.command(Zoom);
        game.command(Camera);
    }
    assert_eq!((game.settings().zoom, game.settings().camera), (0, 0));
    game.command(Pause);
    game.command(Next);
    assert_eq!(game.frame().at, 200);
    game.command(Help);
    game.command(CityBack);
    game.command(Pause);
    game.advance(50_000_000);
    assert_eq!(game.frame().at, 200);
    assert_eq!(game.frame().city_index, 0);
    game.command(Help);
    assert!(!game.playing());
    game.command(Previous);
    assert_eq!(game.frame().at, 0);
    game.command(Pause);
    game.advance(500_000);
    assert_eq!(game.frame().at, 6);
    game.command(Previous);
    assert_eq!(game.frame().at, 0);
    game.command(Previous);
    assert_eq!(game.frame().at, 400);
    game.command(Next);
    assert_eq!(game.frame().lap, 2);
    let prefs = game.settings();
    game.command(CityBack);
    assert_eq!(
        (game.frame().city_index, game.frame().lap, game.frame().at),
        (1, 1, 0)
    );
    assert_eq!(game.settings(), prefs);
    game.command(CityNext);
    assert_eq!(game.frame().city_index, 0);
}

#[test]
fn day_long_replay_wraps_exactly_at_each_rate() {
    let src = Circuit::new("東", "East");
    let cities = [src.open("Kyoto", "ja").unwrap()];
    for rate in [1, 4, 12] {
        let mut game = Session::new(&cities);
        while game.settings().rate != rate {
            game.command(Command::Rate);
        }
        let mut remaining = 86_400_000_000u64;
        for interval in [16_683, 28_513, 417_000, 480_119, 2_731_519]
            .into_iter()
            .cycle()
        {
            if remaining == 0 {
                break;
            }
            let step = remaining.min(interval);
            game.advance(step as u32);
            remaining -= step;
        }
        let real_seconds = 86_400 * u32::from(rate);
        assert_eq!(game.frame().lap, 1 + real_seconds / 609);
        assert!((game.frame().seconds - (real_seconds % 609) as f32).abs() < 0.001);
        let at = game.frame().at;
        game.command(Command::CityNext);
        assert_eq!(game.frame().at, at);
    }
}

#[test]
fn overlay_reports_changes_and_invalidates_reused_ids_across_locales() {
    let cn = Circuit::new("福田", "Fu \"Tian\"");
    let jp = Circuit::new("東山", "Higashiyama");
    let cities = [
        cn.open("Shenzhen", "zh").unwrap(),
        jp.open("Kyoto", "ja").unwrap(),
    ];
    let mut game = Session::new(&cities);
    let mut channel = Overlay::default();
    assert!(!channel.open(b"bad-service"));
    assert!(channel.open(b"pocket.overlay"));
    let read = |channel: &mut Overlay, game: &Session<'_>| {
        let mut value: Value = serde_json::from_str(channel.poll(&game.frame()).unwrap()).unwrap();
        assert_eq!(value["type"], "state");
        assert_eq!(value["value"]["t"].as_array().unwrap().len(), 13);
        value["value"].take()
    };
    let first = read(&mut channel, &game);
    assert_eq!(first["road"], "福田");
    assert_eq!(first["cities"], 2);
    channel.send(&mut game, br#""unknown""#);
    assert!(channel.poll(&game.frame()).is_none());
    channel.send(&mut game, br#""language""#);
    let translated = read(&mut channel, &game);
    assert_eq!(translated["road"], "Fu \"Tian\"");
    assert!(translated.get("city").is_none());
    channel.send(&mut game, br#""cityNext""#);
    let switched = read(&mut channel, &game);
    assert_eq!(switched["city"], "Kyoto");
    assert_eq!(switched["language"], "ja");
    assert_eq!(switched["turn"], "Higashiyama");
    assert_eq!(switched["english"], true);
    channel.send(&mut game, br#""language""#);
    assert_eq!(read(&mut channel, &game)["road"], "東山");
    game.advance(5_000_000);
    let delta = read(&mut channel, &game);
    assert!(delta.get("road").is_none() && delta.get("rate").is_none());
    channel.open(b"pocket.overlay");
    assert_eq!(read(&mut channel, &game)["city"], "Kyoto");
}
