//! `num` and `math` against the results of a JavaScript engine.

mod support;

use microts::{math, num};
use support::{Item, Row, Value, check, check_with};

#[test]
fn numbers_equal_javascript() {
    check(fixture!("num.tsv"), |row| {
        match row.op.split_once(':') {
            Some((op, ty)) => match ty {
                "i8" => integer::<i8>(op, row),
                "i16" => integer::<i16>(op, row),
                "i32" => integer::<i32>(op, row),
                "i64" => integer::<i64>(op, row),
                "u8" => integer::<u8>(op, row),
                "u16" => integer::<u16>(op, row),
                "u32" => integer::<u32>(op, row),
                "u64" => integer::<u64>(op, row),
                // The guest's usize has 32 bits, and no result of these operations wraps.
                "usize" => integer::<usize>(op, row),
                _ => panic!("unknown type {ty}"),
            },
            None => match row.op.as_str() {
                "num.parseInt" => num::parse_int(&row.arg::<String>(0), row.arg(1)).value(),
                "num.fromString" => num::from_string(&row.arg::<String>(0)).value(),
                "num.parseFloat" => num::parse_float(&row.arg::<String>(0)).value(),
                _ => either_float(row),
            },
        }
    });
}

fn integer<T: num::Int + Item>(op: &str, row: &Row) -> Value {
    let (a, b) = (row.arg::<T>(0), || row.arg::<T>(1));
    assert!(!num::is_nan(a) && num::is_finite(a) && num::is_integer(a));
    match op {
        "num.abs" => num::abs(a),
        "num.sign" => num::sign(a),
        "num.idiv" => num::idiv(a, b()),
        "num.imod" => num::imod(a, b()),
        "num.min" => num::min(a, b()),
        "num.max" => num::max(a, b()),
        "num.clamp" => num::clamp(a, b(), row.arg(2)),
        _ => panic!("unknown operation {op}"),
    }
    .value()
}

fn either_float(row: &Row) -> Value {
    if row.try_arg::<f32>(0).is_some() {
        float::<f32>(row)
    } else {
        float::<f64>(row)
    }
}

fn float<T: math::Real + Item>(row: &Row) -> Value {
    let (x, y) = (row.arg::<T>(0), || row.arg::<T>(1));
    match row.op.as_str() {
        "num.truncToInt" => num::trunc_to_int(x).value(),
        "num.floorToInt" => num::floor_to_int(x).value(),
        "num.ceilToInt" => num::ceil_to_int(x).value(),
        "num.roundToInt" => num::round_to_int(x).value(),
        "num.isNaN" => num::is_nan(x).value(),
        "num.isFinite" => num::is_finite(x).value(),
        "num.isInteger" => num::is_integer(x).value(),
        "num.abs" => num::abs(x).value(),
        "num.sign" => num::sign(x).value(),
        "num.min" => num::min(x, y()).value(),
        "num.max" => num::max(x, y()).value(),
        "num.clamp" => num::clamp(x, y(), row.arg(2)).value(),
        "math.floor" => math::floor(x).value(),
        "math.ceil" => math::ceil(x).value(),
        "math.round" => math::round(x).value(),
        "math.trunc" => math::trunc(x).value(),
        "math.sqrt" => math::sqrt(x).value(),
        "math.cbrt" => math::cbrt(x).value(),
        "math.sin" => math::sin(x).value(),
        "math.cos" => math::cos(x).value(),
        "math.tan" => math::tan(x).value(),
        "math.asin" => math::asin(x).value(),
        "math.acos" => math::acos(x).value(),
        "math.atan" => math::atan(x).value(),
        "math.exp" => math::exp(x).value(),
        "math.log" => math::log(x).value(),
        "math.log2" => math::log2(x).value(),
        "math.log10" => math::log10(x).value(),
        "math.atan2" => math::atan2(x, y()).value(),
        "math.pow" => math::pow(x, y()).value(),
        "math.hypot" => math::hypot(x, y()).value(),
        op => panic!("unknown operation {op}"),
    }
}

/// ECMAScript leaves the last digits of these functions to the engine. The results of the
/// engine and of `libm` are this many representable values apart at most.
fn tolerance(op: &str) -> u64 {
    if op == "math.tan" { 3 } else { 1 }
}

#[test]
fn elementary_functions_equal_javascript_within_the_last_place() {
    check_with(
        fixture!("math-approximate.tsv"),
        either_float,
        |row, actual| match (actual, row.expected()) {
            // Special values are exact, and so is the sign of a zero.
            (Value::F64(a), Value::F64(b))
                if a.is_finite() && b.is_finite() && (*a != 0.0 || *b != 0.0) =>
            {
                ordinal(a.to_bits() as i64, i64::MIN)
                    .abs_diff(ordinal(b.to_bits() as i64, i64::MIN))
                    <= tolerance(&row.op)
            }
            (Value::F32(a), Value::F32(b))
                if a.is_finite() && b.is_finite() && (*a != 0.0 || *b != 0.0) =>
            {
                let bits = |x: &f32| ordinal(i64::from(x.to_bits() as i32), i64::from(i32::MIN));
                bits(a).abs_diff(bits(b)) <= tolerance(&row.op)
            }
            _ => actual == row.expected(),
        },
    );
}

/// Maps the bits of a float to an integer that counts representable values from zero.
fn ordinal(bits: i64, sign: i64) -> i64 {
    if bits < 0 { sign - bits } else { bits }
}
