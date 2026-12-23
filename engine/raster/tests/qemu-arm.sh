#!/bin/sh
# Run from a Linux checkout with the Rust ARMv7 target, arm-linux-gnueabihf-gcc
# and Podman (or CONTAINER_ENGINE=docker). Set QEMU_ARM and QEMU_LD_PREFIX
# to use a local emulator and ARM sysroot instead of a container.
set -eu
engine=${CONTAINER_ENGINE:-podman}
image=localhost/pocket-raster-qemu-arm:ubuntu22.04

if [ "${1:-}" = --run ]; then
    mode=$2
    binary=$3
    shift 3
    runner='
        mode=$1
        name=$2
        test_bin=$3
        shift 3
        if [ "$test_bin" = - ]; then
            test_bin=/tmp/test
            cat > "$test_bin"
            chmod +x "$test_bin"
        fi
        status=0
        case $mode in
            neon) cpus="cortex-a7 cortex-a15" ;;
            portable) cpus="cortex-a9,neon=off" ;;
        esac
        for cpu in $cpus; do
            echo "QEMU $cpu ($mode)"
            run() { "${QEMU_ARM:-qemu-arm}" -cpu "$cpu" -L "${QEMU_LD_PREFIX:-/usr/arm-linux-gnueabihf}" "$test_bin" "$@"; }
            # A successful portable-only run must not mask a missing NEON build.
            case $name in
                pocket_raster-*)
                    selected=portable
                    tests=$(run --list) || { status=1; continue; }
                    case "$tests" in *::armv7a_neon::tests::*) selected=neon ;; esac
                    if [ "$selected" != "$mode" ]; then
                        echo "Expected $mode kernels, found $selected" >&2
                        status=1
                        continue
                    fi ;;
            esac
            run "$@" || status=1
        done
        exit "$status"
    '
    if [ -n "${QEMU_ARM:-}" ]; then
        exec sh -ec "$runner" sh "$mode" "${binary##*/}" "$binary" "$@"
    fi
    # Only the executable crosses the container boundary.
    exec "$engine" run --rm --network=none -i "$image" sh -ec "$runner" \
        sh "$mode" "${binary##*/}" - "$@" < "$binary"
fi

cd "$(dirname "$0")/../../.."
if [ -z "${QEMU_ARM:-}" ] && ! "$engine" image inspect "$image" >/dev/null 2>&1; then
    "$engine" build -t "$image" - <<'EOF'
FROM docker.io/library/ubuntu:22.04
RUN apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends qemu-user libc6-armhf-cross libgcc-s1-armhf-cross && rm -rf /var/lib/apt/lists/*
EOF
fi

# Keep the feature enabled for both builds to exercise Cargo feature unification.
# Only the first executable may assume NEON instructions are available.
unset CARGO_ENCODED_RUSTFLAGS
export CARGO_TARGET_ARMV7_UNKNOWN_LINUX_GNUEABIHF_LINKER="${CC_armv7_unknown_linux_gnueabihf:-arm-linux-gnueabihf-gcc}"
status=0
for mode in neon portable; do
    case $mode in
        neon) export RUSTFLAGS='-C target-feature=+neon' ;;
        portable) export RUSTFLAGS='' ;;
    esac
    export CARGO_TARGET_ARMV7_UNKNOWN_LINUX_GNUEABIHF_RUNNER="sh $PWD/engine/raster/tests/qemu-arm.sh --run $mode"
    cargo test --locked --release --target armv7-unknown-linux-gnueabihf \
        -p pocket-raster --features armv7a-neon --lib --tests --no-fail-fast "$@" || status=1
done
exit "$status"
