//! Hot-buffer microbenchmark for choosing span thresholds on real hardware.
extern crate std;

use crate::{
    blend_rgba_colors_portable, blend_rgba_fill_portable, blend_rgba_fill_span,
    blend_rgba_span_colors, modulate_color, modulate_span,
};
use core::{fmt::Debug, hint::black_box};
use std::{println, time::Instant, vec};

fn measure<T: Copy + Debug + PartialEq>(
    input: &[T],
    expected: &[T],
    mut run: impl FnMut(&mut [T]),
) -> f64 {
    let mut buf = input.to_vec();
    run(&mut buf);
    assert_eq!(buf, expected);
    let count = 8192 / buf.len();
    let mut samples = [0; 7];
    for sample in &mut samples {
        buf.copy_from_slice(input);
        let start = Instant::now();
        for _ in 0..count {
            run(black_box(&mut buf));
        }
        *sample = start.elapsed().as_nanos();
        black_box(&buf);
    }
    samples.sort_unstable();
    samples[3] as f64 / (count * buf.len()) as f64
}

fn compare<T: Copy + Debug + PartialEq>(
    name: &str,
    input: &[T],
    mut portable: impl FnMut(&mut [T]),
    dispatched: impl FnMut(&mut [T]),
) {
    let mut expected = input.to_vec();
    portable(&mut expected);
    let baseline = measure(input, &expected, portable);
    let dispatch = measure(input, &expected, dispatched);
    println!("{name},{},{baseline:.3},{dispatch:.3}", input.len());
}

#[test]
#[ignore = "timing on hardware with the selected SIMD backend"]
fn span_timing() {
    println!("op,pixels,portable,dispatch");
    for len in (1..=17).chain([23, 24, 32, 48, 64, 128, 256]) {
        let pixels = vec![[17, 61, 233, 125]; len];
        let (r, g, b, a) = black_box((25, 76, 211, 123));
        compare(
            "fill",
            &pixels,
            |dst| blend_rgba_fill_portable::<true>(dst.as_flattened_mut(), r, g, b, a),
            |dst| blend_rgba_fill_span::<true>(dst.as_flattened_mut(), r, g, b, a),
        );
        let mut colors = vec![0u32; len];
        for pattern in [
            "transparent",
            "opaque",
            "sparse",
            "alternating",
            "dense",
            "random",
        ] {
            for (i, c) in colors.iter_mut().enumerate() {
                let x = (i as u32 + 1).wrapping_mul(0x9e3779b9);
                let alpha = match pattern {
                    "transparent" => 0,
                    "opaque" => 255,
                    "sparse" => {
                        if i % 8 == 0 {
                            128
                        } else {
                            0
                        }
                    }
                    "alternating" => (i as u32 & 1) * 255,
                    "dense" => 128,
                    _ => x >> 24,
                };
                *c = (x & 0xffffff) | (alpha << 24);
            }
            compare(
                pattern,
                &pixels,
                |dst| blend_rgba_colors_portable::<true>(dst.as_flattened_mut(), &colors),
                |dst| blend_rgba_span_colors::<true>(dst.as_flattened_mut(), &colors),
            );
        }
        for (name, tint) in [
            ("alpha", [255, 255, 255, 127]),
            ("rgba", [97, 216, 35, 127]),
        ] {
            let tint = black_box(tint);
            compare(
                name,
                &colors,
                |dst| dst.iter_mut().for_each(|c| *c = modulate_color(*c, tint)),
                |dst| modulate_span(dst, tint),
            );
        }
    }
}
