# Ocean Atlas on M5Stack StopWatch

The ESP32-S3 runs the [same PocketJS TSX page](../../native/mote/OceanAtlas.tsx)
and [Three.js scene](app/mote.json) as the [SF32LB57 program](../../sifli/mote/README.md).
The build host runs Three.js and packs the skeleton, mesh, camera and animation
into the application bundle. On the watch, Mote draws a **256×256 BGR565 texture**
and the PocketJS software renderer composes the **352×264 viewport** and controls
on a **466×466 RGB565 surface**. Core 1 runs QuickJS, Mote and composition.
Core 0 transfers changed windows to the CO5300 through two 32-row DMA buffers.

Drag the scene to orbit, tap the scene to reset the camera and animation,
and tap Pause or Resume to control playback.

## Build

Use an ESP-IDF 6.x environment with the Xtensa Rust toolchain installed as
`esp` and Bun dependencies installed in both PocketJS and pocket-mote.
The tested sources are ESP-IDF `188e3e55bb2`,
[pocket-mote](https://github.com/pocket-nexus/pocket-mote) `7ac2a4b` and
[the M5Stack StopWatch BSP](https://github.com/pocket-nexus/m5stack-firmware) `705564d`.
The BSP comes from `platforms/esp-idf/m5_bsp_stopwatch` in that checkout.
PocketJS components come from this tree. From the PocketJS root, run

```sh
source ~/export-esp.sh
source /path/to/esp-idf/export.sh
export POCKET_MOTE_ROOT=/path/to/pocket-mote
export M5STACK_ROOT=/path/to/m5stack-firmware
bash programs/esp-idf/mote-stopwatch/build.sh
```

The output is `.pocket-build/mote-stopwatch/idf/mote_stopwatch.bin`.
For a StopWatch with a matching [partition table](partitions.csv), a working
bootloader and a backup, select the USB Serial/JTAG port by MAC and write
the **factory application at 0x10000**. This leaves the bootloader, partition
table, NVS and FAT storage in place.

```sh
python -m serial.tools.list_ports -v
python -m esptool --chip esp32s3 -p "$PORT" read-mac
python -m esptool --chip esp32s3 -p "$PORT" -b 921600 write-flash 0x10000 \
  .pocket-build/mote-stopwatch/idf/mote_stopwatch.bin
```

## Measure

Keep playback active and leave the touch surface clear for the sample.
Use the USB serial number in colon-separated MAC form.

```sh
python programs/esp-idf/mote-stopwatch/verify.py "$MAC" --runs 5 --gestures
```

Each run drains the presenter and LCD DMA before starting and after the last
of **90 updates**. FPS counts completed LCD frames over wall time. A valid
active run has 90 scene draws and 90 LCD frames. The `ui`, `draw`, `upload`
and `present` values are mean microseconds on the app core. The last value
includes software composition and queue submission. LCD transfers overlap
work on the next frame. The driver reports `late` and `unsynced` per run.

The script exports one checksummed full repaint outside the timed loop.
`--gestures` injects contacts through the input API, checks that pause stops
both drawing and LCD output, compares reset and rotated frames, and resumes
playback. Logs and PNGs stay under `.pocket-build/validation/mote-stopwatch/`.
