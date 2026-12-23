# Rasterizer SIMD backends

`pocket-raster` defaults to portable scalar and SWAR loops. Architecture-specific
span backends are opt-in Cargo features under `engine/raster/src/span/`.

## ARMv7-A NEON (`armv7a-neon`)

Targets little-endian ARMv7-A with NEON enabled. `build.rs` verifies the
target architecture, endianness, and `neon` target feature (including
`-C target-feature=+neon`/`-neon` overrides in `CARGO_ENCODED_RUSTFLAGS`).

Accelerated operations:

- Translucent fills (8-pixel blocks)
- RGBA8888 and ARGB8888 blending (8-pixel blocks)
- A8 coverage blending (8-pixel blocks)
- Color and alpha modulation in place or from contiguous RGBA8 texels (`MIN_MODULATE = 16` pixels)
- RGB565/BGR565 expansion, translucent constant-color RGB565 fills and
  RGBA8-over-RGB565 blending (8-pixel blocks)
- Banded nearest-neighbor RGBA8 table gather
- Two-pixel RGBA8 horizontal and bilinear quad sampling
- Bilinear RGBA8 triangle sampling in four-pixel groups, including rotated textures
- Exact-magic Gouraud triangle spans with fused RGBA8888 and ARGB8888 blending

Native RGB565 fills keep the repeated-pair cache. For changing backgrounds,
the exact blender processes complete eight-pixel blocks with NEON. The
`fast` feature and `RasterQuality::Fast` remain independent of NEON.
On byte surfaces and coverage spans, the portable path can share a lookup
table across 192 or more pixels. NEON prefers direct blending for rows of
at least 16 pixels. Shorter rows keep the portable table policy.

Clipping, palette lookup and the direct RGB565 triangle writer remain portable.
Nearest RGBA8 gather requires at least four rows and 16 pixels per band. Each
four-pixel group must fit in an eight-texel window. Bilinear quads keep the
mixed-row cache for vertical magnification. Linear triangle sampling
uses the rasterizer's 64-pixel span size, with 512 bytes of tap storage.

### Verification

From a Linux checkout with Podman (or `CONTAINER_ENGINE=docker`) and
`arm-linux-gnueabihf-gcc` on `PATH`, run the span comparisons on the host and
under QEMU. Omit the filter for the full raster suite.

```sh
cargo test -p pocket-raster --release --lib span::tests
rustup target add armv7-unknown-linux-gnueabihf
sh engine/raster/tests/qemu-arm.sh -- span::
sh engine/raster/tests/qemu-arm.sh
```

For a local emulator, set `QEMU_ARM` to the absolute path of `qemu-arm` and
`QEMU_LD_PREFIX` to the ARM sysroot. Set `CC_armv7_unknown_linux_gnueabihf`
to select a cross-linker outside `PATH`.

Both builds enable `armv7a-neon` to exercise Cargo feature unification. QEMU
runs the accelerated build on Cortex-A7 and Cortex-A15 and the portable build
on Cortex-A9 with NEON disabled. The script checks backend selection and
reports failure after all configurations have run. The `span::` filter covers
kernel comparisons only. Run without a filter to include full-frame differential
and driver tests.

### Threshold timing

Run `span_timing` on target hardware to compare portable loops and the
selected backend in one binary (median nanoseconds per pixel). It covers
`fill`, `blend`, and `modulate` to validate their crossover thresholds.

```sh
RUSTFLAGS='-C target-feature=+neon' cargo test --release -p pocket-raster \
    --features armv7a-neon --lib span_timing -- --ignored --nocapture
```

For nearest and bilinear quads, linear triangles and translucent Gouraud
triangles, run `sampling_and_gouraud_timing` with `--ignored --nocapture`
on the same hardware with and without `--features armv7a-neon`. Keep the
same compiler flags. Each workload checks the rendered pixels against the
reference before reporting median nanoseconds per draw.

## Adding a span backend

1. Declare an opt-in Cargo feature. In `engine/raster/build.rs`, verify the
   target and emit the backend and operation `cfg` flags.
2. Register the module in `engine/raster/src/span.rs`. Keep instruction-specific
   code, block widths, and minimum lengths together under
   `engine/raster/src/span/`. Each kernel consumes complete blocks from the
   front and returns the pixel count; portable loops handle short spans and
   trailing pixels.
3. Run the shared `src/span/tests.rs` comparisons with and without acceleration.
   Measure crossover thresholds on target hardware with identical compiler flags.
