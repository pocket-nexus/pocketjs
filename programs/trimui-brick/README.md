# TrimUI Brick program

This program runs one bundle on the TrimUI Brick (Allwinner A133P, PowerVR GE8300) as a NextUI Tools pak: **the 1024×768 panel rendered by the GPU through TrimUI's SDL2 (GLES 2.0), the gamepad as buttons through evdev, `audio.pcm` through ALSA and a package worker's `net.http` over HTTPS.** The host contract is 512×384 points at raster density 2.

**The Brick has no KMS output.** `/dev/dri/card0` belongs to the PowerVR driver and the panel is fbdev (`/dev/fb0`); there is no `libgbm`. TrimUI's SDL 2.30.8 in `/usr/trimui/lib` has a `mali` video backend that sets up PowerVR's EGL on fb0. `src/sdl.rs` opens one fullscreen SDL2 window with a GLES 2.0 context and renders with `pocket-gles2`; a flush is `SDL_GL_SwapWindow`. `--cpu` renders with the CPU raster into fbdev instead: **about 21 frames/s at 100% of one core, against 60 frames/s at 13% on the GPU.** `--vsync` sets swap interval 1; the default is 0 and the tick schedule paces frames. The cross build sets RUNPATH `/usr/trimui/lib`, so the binary also starts from an adb shell without `LD_LIBRARY_PATH`.

The gamepad (`TRIMUI Player1`) gets its own key table. Face buttons arrive by position with Xbox codes: A (305, right) is CIRCLE, the framework's focus press; B (304) is CROSS; X (308) is TRIANGLE; Y (307) is SQUARE. L1/R1 (310/311) are LTRIGGER/RTRIGGER; Select and Start arrive as 317/318. The D-pad is a hat; **L2/R2 are the axes ABS_Z/ABS_RZ**, read as the buttons ZL/ZR past the middle of their range. Menu (316) quits on release, except when Vol-/Vol+ (114/115) went down while it was held: NextUI's `keymon` uses Menu+Vol for brightness.

`src/audio.rs` mixes up to four guest streams to 44.1 kHz s16 stereo. A `SCHED_RR` thread writes 512-frame blocks to ALSA `default` and keeps **about 100 ms** queued; `default` passes through NextUI's software volume and dmix. TrimUI's SDL runs its audio thread at nice 0 and refills only after a whole 21.3 ms dmix period, which underran under GPU load. The device opens with an app's first stream.

`src/net.rs` serves a package worker's `io.http` with `ureq` and rustls with bundled webpki roots: **the Brick has no CA bundle.** Requests go to the `--allow-host` hosts only, and the worker cannot set transport headers such as `host`.

With `--features aot`, `src/aot.rs` links a MicroTS-compiled app (`TRIMUI_BRICK_AOT_GENERATED`) as the runtime's guest: no package and no QuickJS.

The host contract (`pocket.host.json`) is compiled into the binary: `build.rs` copies the `pocket_profile.rs` named by `POCKETJS_PROFILE_RS`. Cross-compiling needs `cargo-zigbuild`, zig, `adb` and the Brick's libraries for the linker. `pak --package` admits the bundle with a build for this computer, which links its own SDL2, GLESv2 and ALSA.

```sh
bun tools/trimui-brick.ts libs     # adb pull libSDL2, libGLESv2 and libasound into .pocket-build/trimui-brick/libs
bun tools/trimui-brick.ts build    # .pocket-build/trimui-brick/cargo/aarch64-unknown-linux-gnu/release/pocket-trimui-brick
bun tools/pocket.ts compile --config programs/trimui-brick/hello/pocket.host.config.ts --output "$PWD/.pocket-build/trimui-brick/hello.pkb"
bun tools/trimui-brick.ts pak --package .pocket-build/trimui-brick/hello.pkb --out .pocket-build/trimui-brick/PocketJS.pak
bun tools/trimui-brick.ts pak --aot apps/solid-aot-lab/trimui-brick.host.config.ts --out ".pocket-build/trimui-brick/MicroTS Lab.pak"
adb push .pocket-build/trimui-brick/PocketJS.pak /mnt/SDCARD/Tools/tg5040/
```

NextUI on the Brick exposes a root adb shell over USB and lists the pak under Tools. `launch.sh` finds the gamepad by name in `/proc/bus/input/devices`, appends the contents of `args.txt` (for example `--cpu`) to the arguments, passes each host in `hosts.txt` as `--allow-host`, and writes `log.txt` beside the binary.

`--check` admits the bundle against the compiled profile without opening devices. `--package` names the bundle; the default is `/usr/share/pocketjs/app.pkb`.
