# Dioramas

`@pocketjs/framework/diorama` draws 3D-looking scenes on devices that do not
rasterize triangles: **every lit surface is an image baked offline with
Blender Cycles, and the native diorama engine composes, poses and shades those
images every core tick.** A level is TypeScript data. The application
describes the scene once (walls, holes, a ball, the pieces of its floor) and
reacts to a few events; gravity from the accelerometer, collisions, the
rolling ball, the fall into a hole, sounds, motor pulses and particles run in
Rust without a guest call.

The engine is `pocket-diorama` (`engine/diorama`). It implements the core's
physics port by wrapping `pocket-physics`, so it is the [physics](/docs/physics/)
engine of a host that installs it, and an app lists the same feature:

```ts
app: { /* … */ features: ["ui.physics"] }
```

The wasm core behind the web and sim hosts, the ESP-IDF runtime archive
(`pocket_runtime`, which builds `pocket-archive` with its `physics` feature)
and MicroTS AOT programs that install it with `Runtime::set_physics` provide
it. The wire contract is `contracts/spec/diorama.ts` on top of
`contracts/spec/physics.ts`.

## Components

| Component | Language | Does |
|---|---|---|
| `contracts/spec/physics.ts`, `contracts/spec/diorama.ts` | TypeScript (data) | Every kind, key, command, event, query and input number. `bun run gen` writes them to `engine/spec/src/lib.rs` (Rust) and `framework/src/diorama/constants.ts` (TypeScript); code names the constants only. The ESP-IDF runtime's `pocket/physics.h` declares the input channels and feedback record kinds a C host uses |
| `pocket-physics` (`engine/physics`) | Rust | Worlds, bodies, colliders, zones, emitters; tilt gravity, sinks, adaptive substeps; ballistic heights, net tops, landing zones, seeking bodies; drives, kicks, layer zones, nudges; event records |
| `pocket-diorama` (`engine/diorama`) | Rust | The core's physics port over `pocket-physics`; decodes the tape; plates, actors, sphere and mirror impostors, lamps, counters, particles over emitters, feedback rules, cameras and projected layers, clips, strikers; poses the layers in the retained tree every tick |
| `pocket-raster`, `pocket-render` | Rust | Draw the stage's images (an unscaled RGB565 plate as row copies, RGBA8888 and T8 texels classified by alpha) and plan the repainted boxes (the damage tracker) |
| `@pocketjs/framework/diorama` (`framework/src/diorama/diorama.ts`) | TypeScript | Helpers that write tape records and read the event inbox. It calls no host operation, so MicroTS compiles it with an AOT application |
| `@pocketjs/framework/diorama/host` | TypeScript | The guest pump: binds image names, sends the tape, drains the events |
| `pocket_diorama::pump` | Rust | The same pump for a MicroTS AOT program |
| `tools/diorama` (`blender/diorama_bake.py`, `pack.ts`) | Python (Blender), TypeScript | The offline bake of kit pictures, impostor lookups and cameras, and their packing |
| The host program | C (ESP-IDF) | Sends accelerometer samples (`pocket_runtime_physics_input`); the runtime sends the held buttons; plays the engine's motor and tone records |

### The Rust and TypeScript boundary

**The model writes records when something changes and reads events; every
per-tick and per-substep step runs in Rust.** A frame crosses the boundary
with at most one `physicsApply` (the tape, when the model wrote records)
and one `physicsEvents` (empty unless the ticks reported events). Motion,
collisions, tilt, drives from the keys, falls, impostor shading, lamp
fades, counter flips, clips, strikes, particles and the motor and tone
records of feedback rules need no guest call. The model decides what
follows an event: a respawn, a score, the outgoing shot after a strike.

### New content in TypeScript only

- **A new level** is data: the `wall`, `post`, `sink`, `zone`, `stamp`,
  `flipper`, `kicker`, `area`, `landing`, … records a model writes at load.
  It needs no bake and ships in a new bundle.
- **A new game on existing parts** is a TypeScript model (rules, scores,
  HUD) over the helpers below, with feedback rules for its sounds and
  pulses.
- **A new look** is a new kit: a Blender recipe built on
  `diorama_bake.py`, `pack.ts`, and the image list the views name (an AOT
  build embeds the images its views name; a guest build embeds every image
  path literal of the app's modules).
- **Rust is needed only for a new per-tick behaviour**: a key appended to a
  contract table, its implementation and tests in `pocket-physics` or
  `pocket-diorama`, a helper in `diorama.ts`, and `bun run gen`.

## What runs where

| Work | Where | When |
|---|---|---|
| Level layout, rules, timer, scores, HUD text | TypeScript model | At level load and at events |
| Tilt → gravity: axis map, low-pass, dead zone, gain, clamp, calibration | `pocket-physics` (`tilt.rs`) | Every tick |
| Collisions, substeps for fast bodies, hole pull and capture | `pocket-physics` | Every substep |
| Ballistic heights, bounces, net tops, landing zones, seeking players | `pocket-physics` (`height.rs`, `steer.rs`) | Every substep |
| Camera projection, size levels, ground shadows, depth order | `pocket-diorama` (`projected.rs`, `present3d.rs`) | Every tick |
| Clips, swings and strikes | `pocket-diorama` (`clips.rs`, `strike.rs`) | Every tick |
| Plate composition from kit pieces | `pocket-diorama` (`compose.rs`) | Once per `commit` |
| Actor pose, frame choice, shadow, fall animation | `pocket-diorama` | Every tick |
| Sphere impostor shading | `pocket-diorama` (`impostor.rs`) | When the ball has turned a quarter pixel (a mirror ball: also moved a quarter pixel) or its fall changed it; about 530 px |
| Drives (flippers, plungers) from the held keys | `pocket-physics` (`drive.rs`) | Every substep |
| Kicks, layer zones, nudges | `pocket-physics` | Every substep / tick |
| Lamp levels, counter flips | `pocket-diorama` (`lamp.rs`, `counter.rs`) | Every tick |
| Event → motor pulse, tone, actor jolt, particles | `pocket-diorama` (`feedback.rs`) | At the event's tick |
| Motor and tone output | The host program | After each tick |

**A frame with no event costs the guest no crossing beyond one
`physicsEvents` call.** The diorama draws through the retained tree: each
layer is an image node under one stage node, posed through its physics layer
(translate, rotate, scale, opacity), so motion never runs layout and the
damage tracker repaints the boxes that changed. A texture the engine
rewrites in place (the impostor) repaints the box of its draw.

## The tape

The model module writes records into `tape`, an `f64[]`; a host pump sends
them to the engine and appends the engine's events to `inbox`. **The module
calls no host operation**, so it is admitted by the compiled model subset and
an AOT build compiles it with the application (MicroTS resolves
`@pocketjs/framework/diorama` and `/diorama/constants` to their sources).

| Build | Pump |
|---|---|
| Guest (JS) | `connectDiorama()` from `@pocketjs/framework/diorama/host`, once at mount. It runs with the service pumps before frame hooks: it binds image names, sends the tape in one `physicsApply`, and appends `physicsEvents()` to the inbox |
| MicroTS AOT | `pocket_diorama::pump::Pump`: `receive` before the model's frame, `send_resolved` after it, with the model fields `diorama_tape`, `diorama_inbox` and `diorama_images` the compiler generates |

Objects carry **client ids** from `newId()` instead of returned handles. The
engine keeps the id → handle map and writes ids into the event records of
tape objects. Images are named by path, as in `<Image src>`; `image(name)`
returns the index records use, and the pump resolves indices to texture
handles (`DIORAMA_OP.image` records). A tape buffer starts with the record
`[0, PHYSICS_CMD.tape, 0]`; a buffer without it is an ordinary
`physicsApply` buffer. The pump passes it as a `Uint8Array`, the one byte
form the ESP-IDF binding profile admits. The simulator presents that profile
with `bootBundle({ binding: "idf" })`: the ops outside `UI_IDF_OPS` are
absent and other byte forms throw, as on the board.

A record stays open after it starts, so a helper's defaults extend at the
call site:

```ts
import * as dio from "@pocketjs/framework/diorama";
import { KEY_HIT_SPEED, EVENT_SINK } from "@pocketjs/framework/diorama/constants";

const world = dio.world(0.0, 0.0, 2, 5.0);            // gravity, substeps, maxTravel
dio.tiltGravity(640.0, 0.03, 14.0, 1100.0);            // gain, dead zone, smoothing, clamp
const ball = dio.ball(world, 72.0, 86.0, 13.0);
dio.material(0.38, 0.2);
dio.key(KEY_HIT_SPEED, 40.0);
dio.sink(world, 200.0, 120.0, 17.0, 2600.0, 7.0, 330.0); // a hole
dio.calibrate(world);
dio.tilt(world, true);
```

### Helpers

Each helper starts a record (and returns its client id) or adds keys to the
open one. `create`, `key`, `command`, `arg` and `destroy` write any record of
the contracts.

| Area | Helpers |
|---|---|
| Ids, images, raw records | `newId`, `image`, `create`, `key`, `command`, `arg`, `destroy` |
| Worlds and bodies | `world`, `tiltGravity`, `calibrate`, `tilt`, `gravity`, `ball`, `material`, `damping`, `teleport`, `velocity`, `impulse`, `wake` |
| Colliders and zones | `wall`, `post`, `chain`, `point`, `zone`, `area`, `sink`, `landing`, `toLayer`, `kicker`, `top` |
| Heights | `gravityZ`, `ballistic`, `spin`, `loft`, `park` |
| Seeking | `seeker`, `seekTilt`, `seek`, `stopSeek` |
| Drives, layers, nudges | `flipper`, `plunger`, `drive`, `bind`, `layer`, `layers`, `nudges` |
| Plates | `plate`, `fill`, `stamp`, `commit` |
| Actors | `sprite`, `actor`, `frame`, `angleFrames`, `timeFrames`, `rangeFrames`, `showFrame`, `impostor`, `mirror`, `shadow`, `fall`, `raise`, `show`, `place`, `restore` |
| Lamps and counters | `lamp`, `light`, `flash`, `counter`, `value` |
| Particles | `particles`, `particleImage`, `emit` |
| Feedback | `feedback`, `rule`, `vibrate`, `tone`, `shake`, `burst`, `flashLamp`, `cooldown`, `enable`, `shakeStage` |
| Cameras and projected layers | `camera`, `project`, `depth`, `depthSort`, `shadowHeight`, `clip`, `play` |
| Strikers and cues | `striker`, `reach`, `facing`, `swingClips`, `autoSwing`, `swing`, `arm`, `cue` |
| Events | `eventCount`, `eventType`, `eventA`, `eventB`, `eventX`, `eventY`, `eventNX`, `eventNY`, `eventSpeed`, `clearEvents` |

Events arrive as `EVENT_WORDS` (8) numbers each, read with `eventCount`,
`eventType(i)`, `eventA(i)`, `eventB(i)`, `eventX(i)`, `eventY(i)`,
`eventSpeed(i)` and dropped with `clearEvents()`.

## Physics additions

These keys and commands extend the physics contract for every host:

| Key or command | Effect |
|---|---|
| `maxTravel` (world) | A tick whose fastest awake body would move farther than this in one substep runs more substeps, **at most 16**. A ball at 900 px/s with `maxTravel` 5 runs 4 substeps per 60 Hz tick (15 px per tick) |
| `tilt`, `tiltGain`, `tiltDeadzone`, `tiltSmoothing`, `tiltMax`, `tiltAxisX/Y/Z` (world) | Gravity from the tilt input channel, see below |
| `calibrate`, `tilt` (world commands) | The current sample becomes level; tilt on or off |
| `pull`, `sinkRadius`, `sinkSpeed` (zone) | A hole: acceleration toward the centre of a body whose centre is inside, and capture within `sinkRadius` below `sinkSpeed` |
| `input` (command on handle 0) | One sample of a native input channel, for hosts |
| `sink` event | A zone captured a body: a = zone, b = body, (x, y) body, (nx, ny) zone centre |
| `gravityX`, `gravityY` (queries) | The gravity the last tick applied |

**Tilt.** The host sends acceleration samples in g in its sensor axes; the
world maps them to board axes (x right, y down, z out of the screen) with
`tiltAxisX/Y/Z` (1, 2, 3, negative to reverse). Each tick the sample passes a
one-pole low-pass at `tiltSmoothing` (1/s); gravity is its negation, and its
component in the plane normal to the level pose (the sample `calibrate`
captured, the screen normal before the first calibration) is expressed in
that plane's x and y directions. `tiltDeadzone` (g) is subtracted from the
length, the rest is multiplied by `tiltGain` (px/s² per g) and clamped to
`tiltMax`. Hosts send samples through `pocket_runtime_physics_input`
(`pocket/physics.h`), `Ui::physics_input` or `pocket_diorama::pump::tilt`.

**A captured body parks**: it stops integrating and colliding until a motion
command such as `teleport` wakes it.

Ballistic heights, bounces with spin, colliders with a `top` (a net),
landing zones and seeking bodies are documented with the physics engine:
[Heights, nets and seeking](/docs/physics/#heights-nets-and-seeking).

## Layers

All layers are children of the stage, the first child of the primary root,
**in `z` order, equal `z` in creation order**. The application's views draw
above the stage.

### Plates

A plate is one PSM_5650 texture of power-of-two sides, composed from kit
pieces when the tape sends `commit`, and shown as an image node with its
top-left at (x, y). `stamp(plate, image, x, y, mode, alpha)` queues a piece
with its top-left at (x, y); composition runs three passes whatever the queue
order:

1. `STAMP_BASE` pieces, drawn over the `fill` colour.
2. `STAMP_SHADOW` pieces add their alpha into a coverage mask in which **the
   darkest piece wins where two overlap**, so crossing shadows darken once;
   the mask multiplies the plate once.
3. `STAMP_OVER` pieces, drawn over the shaded plate.

Pieces blend with straight alpha. Sources may be PSM_8888, PSM_5650,
PSM_4444 or PSM_T8 images; each distinct piece is decoded once per commit.
A 512 × 512 plate takes **512 KiB**; composing it decodes the largest piece
once more for the duration of the commit.

### Actors

An actor is an image node centred on a body (`actor(body, z)`) or on a fixed
point (`sprite(image, x, y, z)`). Per tick the engine:

- positions it at the body plus (`offsetX`, `offsetY`) and turns it with the
  body when `rotate` is set;
- picks a frame of its frame set: fixed, looping at `frameFps`
  (`timeFrames`), or by the body's angle (`angleFrames(period)`);
- poses its `shadow` layer at (`shadowX`, `shadowY`) from it with
  `shadowOpacity`;
- plays the fall when the physics engine reports `sink` for its body.

**Angle frame sets** cover `period` degrees (the angle after which the object
looks the same) in one or more blur levels (`levelTurn`, `levelFrames`): a
level holds frames blurred over a turn rate and is entered when the turn per
tick reaches half its blur, left 15 % below that. The shown phase follows the
angle up to `follow` degrees per tick and advances
`follow + reach · (1 − e^((follow − turn) / ease))` beyond it, which stays
under `follow + reach`: with that sum below half the period the picture turns
forward at every speed and never stands still at a multiple of the period
per tick.

**The fall** lasts `sinkTime`. The actor moves to the sink centre on an
ease-out curve, its scale goes to `sinkScale` and its brightness to
`sinkDark`, its shadow fades, the `rim` layer shows around the hole above it,
and an impostor's coverage outside the hole's opening fades over the first
40 % of the fall. Between falls the rim stays drawn at opacity 1/256 where
the last fall left it, so a fall changes the rim's box, not the draw list. When it ends the engine emits `DIORAMA_EVENT.fallen`
(a = actor, b = body, (x, y) sink centre). A body that moves again (a
`teleport` wakes it) ends the fall and restores the actor.

### Sphere impostors

`impostor(body, size, normal, diffuse, specular, albedo, radius, z)` draws a
ball on a `size` × `size` PSM_8888 texture the engine rewrites when the
picture changes.
The bake supplies three lookup images of the sphere on that canvas under the
scene's lights:

| Image | Encoding |
|---|---|
| normal | rgb = n · 0.5 + 0.5 in view axes (x right, y down, z toward the viewer), a = coverage |
| diffuse | rgb = diffuse light for a white surface, linear, halved (255 = 2.0) |
| specular | rgb added in display space |

The `albedo` image is the surface pattern as a cube map of six square faces
in a 4 × 2 grid (`DIORAMA_CUBE_FACE`). Each tick the orientation quaternion
integrates the angular velocity of rolling without slipping,
**ω = (vy / r, −vx / r, spin)** in the right-handed frame x right, y down, z
into the screen. A pixel's colour is the pattern at its normal rotated into
the ball frame, times the diffuse light, plus the specular light; the
lighting stays fixed while the pattern rolls. **No triangle is drawn**: the
work is one chain of lookups per covered pixel, and at the baked size
without a fall only the covered texels are visited. **A ball that has turned
less than a quarter pixel at its rim since the last shading, with the same
scale, brightness and clip, keeps its texture**: no shading, no texture
revision and no repaint of its box.

### Mirror balls

An impostor with `reflect` set to a plate's client id shades a steel ball
(`impostor.rs` `shade_mirror`). The pattern rolls and is lit as above; over
it each covered pixel mirrors the floor. The view looks straight down, so a
normal n (z toward the viewer) reflects the view ray to
r = (2·nz·nx, 2·nz·ny, 2·nz² − 1). Where r points down it leaves the surface
at height radius·(1 + nz) and meets the floor plane at radius·(nx, ny) +
t·(rx, ry) from the centre (t = height / −rz, at most eight radii); the plate's
pixel there mixes in at `reflectivity` + (`reflectEdge` − `reflectivity`) ·
(1 − nz)³. Where r points up the pixel keeps its own shading. **The
reflection follows the normal and the ball's position, not its turn**: a ball
beside a pink bumper shows pink at that rim. The specular lookup adds the
lamps' highlights last. A ball shaded this way costs one plate read more per
covered pixel than a rolling one.

### Lamps

An actor with `lamp` is a light: its image is the lit picture of a part
baked over the unlit one in the plate, and its opacity is the light level,
the larger of a steady level (`glow`, or the `light` command, blinking
square-wave at `blink` per second) and a flash (the `flash` command, or a
feedback rule's `flash` output) that fades to 0 over `decay` seconds.
**A flash's level rounds up to quarters**, so a fade repaints the lamp's box
four times; a steady or blinking lamp repaints when it toggles.

### Counters

`DIORAMA_KIND.counter` is a row of `digits` image layers `digitStep` px apart,
centred at (x, y), whose frames are the digits 0 to 9 and an optional blank.
The `value` command sets the number; a digit that changes steps forward
through the digits between, one every `flipTime` seconds, as a split-flap
or reel readout does (7, 8, 9, 0, 1). A step swaps the layer's texture and
nothing else, so the digit repaints its own box. Leading zeros show the
blank, or nothing, unless `leading` is set. A score readout is a counter of
baked digit pictures, so the number changes without text layout.

### Frames by range and raised actors

- `FRAMES_RANGE` picks the frame of the body's angle between `rangeFrom` (the
  first frame) and `rangeTo` (the last), clamped: a flipper's stroke in
  eleven frames. The `frame` command shows one frame of a fixed-mode set.
- `raiseLayer` draws the actor at `raiseZ`, scaled by `raiseScale` and with
  its shadow offset times `raiseShadow`, while the followed body's collision
  layer has one of those bits: a ball on a wire ramp draws above the ramp's
  overlay, and below it on the playfield. The actor has a second node at
  `raiseZ` showing the same picture; the two swap opacities, so the draw
  order never changes. The shadow stays at its own order, under the ramp.

### Particles and feedback

`particles(world, count, z)` creates `count` (at most 64) image nodes and a
physics emitter over them; every emitter key applies and `emit` bursts.

`feedback()` holds rules. `rule(event, object, speedMin, speedMax)` matches an
event type; a nonzero `object` limits it to the events whose first object it
is (the body of a `hit`, the zone of an `enter` or `sink`). An event slower than
`speedMin` does nothing; outputs interpolate from their `speedMin` value to
their `speedMax` value:

| Output | Result |
|---|---|
| `vibrate(ms, msMax, strength, strengthMax)` | A host record `[1, ms, strength, 0]` |
| `tone(midi, midiMax, seconds)` | A host record `[2, midi, seconds, 0]` |
| `shake(px)` | The actors of the event's bodies jolt by up to `px` with a 0.12 s decay; their shadows and the stage stay |
| `burst(particles, count)` | A burst at the event position |
| `flashLamp(lamp, level)` | The lamp flashes to `level` and fades over its decay |

A rule fires at most once per `cooldown` (0.06 s). `enable(feedback, sound,
haptics)` switches the host records. The engine keeps **at most 32 host
records** until the host drains them with `pocket_runtime_physics_feedback`
(C) or `Ui::physics_take_feedback`.

### Cameras

`DIORAMA_KIND.camera` stores a row-major view-projection and a viewport, the
format the bake exports (`export_camera`, `viewProjection`; `pack.ts` emits
it as `KIT_CAMERA_VIEW_PROJECTION`). `camera::Camera::project` maps a world
point (x, y, z) to screen pixels and the clip-space w, the camera depth.

## Projected layers

An actor, sprite or particles object that names a `camera` places world
points instead of screen points. Its point is its body's (x, y) — its own
(x, y) when it follows no body — at the body's height when the body is
[ballistic](/docs/physics/#heights-nets-and-seeking), plus `altitude`. With
a static picture of the scene baked through the same camera, the layers
move over it in perspective and **no triangle is drawn**.

| Key | Effect |
|---|---|
| `camera` | Client id of the camera |
| `pinX`, `pinY` | Canvas pixel of the frames that lands on the projected point [canvas centre]; the layer scales about it |
| `depth` (repeatable) | Camera depth one size level was baked at. Frames are grouped by level in this order |
| `depthSort` | The layer and its shadow take the draw order z − w of their ground point (x, y, 0) |
| `shadowDepth`, `shadowGrow`, `shadowFade` | The shadow image is 1:1 at camera depth `shadowDepth`, grows by `shadowGrow` and loses `shadowFade` of its opacity per unit of height |

Per tick the engine projects the point and its ground point, and:

- **draws the size level whose bake depth is nearest the point's depth in
  ratio**, scaled by depth(level) / w about the pin. With levels √2 apart
  the drawn scale stays within **±19 %** of the bake, so a far ball is not a
  magnified near ball. A scale within **7 %** of 1 is drawn at 1 and
  translation is whole pixels, so a picture near its bake depth keeps its
  texels and stays on the rasterizer's unscaled paths (see the frame
  budget below): bake levels about 14 % apart and a layer is always drawn
  1:1;
- picks the frame within the level from its clip, its time frames, or its
  angle frames — the angle of a ballistic body is its accumulated topspin,
  so a ball's seam turns with its spin;
- places the shadow on the ground point under the body;
- with `depthSort`, moves the layer in the stage when its order changes.
  **A layer's node is reinserted only when its order among the stage's
  layers changes**, so a ball crossing the net costs one reinsertion. A net
  is a sprite at (0, 0, 0) cropped to its box: a ball beyond it sorts under
  it and is covered, a ball in front of it sorts over it.

A projected particles object bursts where the camera shows the event: at
the ground for `bounce`, at the event's height (`nx`) for `strike`, `graze`
and cues; burst speeds scale with depth through its first `depth`.

### Clips

`clip` (repeatable) starts a clip at a frame within a size level;
`clipFrames`, `clipFps`, `clipLoop` and `clipNext` set it. An actor starts
in clip 0. `play (clip, restart)` switches clips; **a clip that does not
loop holds its last frame for one frame time and hands over to its
`clipNext`**, so a swing returns to the ready pose without a guest call.

### Strikers

`DIORAMA_KIND.striker` hits a ballistic `target` from beside a `body`:

| Key | Effect |
|---|---|
| `body`, `target`, `actor` | The striking body, the ballistic body it strikes, the actor whose clips play |
| `reachX`, `reachY`, `reachZ`, `reachRadius` | Forehand reach point: side · reachX across, forward · reachY along, reachZ up from the body; the strike radius [0.8, 0, 1, 0.7] |
| `serveX`, `serveZ` | Serve reach point [0.3, 2.6] |
| `side`, `forward` | World x sign of the forehand, world y sign it hits toward [1, −1] |
| `window`, `sweet` | Seconds a swing can strike, and of its ideal contact [0.35, 0.15] |
| `foreClip`, `backClip`, `serveClip` | The actor's clip per swing [1, 2, 3] |
| `auto`, `autoRange` | Swing by itself once an approaching target comes within `autoRange` of a reach point [0, 1.6] |

`swing (kind)` (`DIORAMA_SWING`: auto, fore, back, serve) opens the window
and plays the swing's clip; `auto` picks forehand or backhand from where the
target will cross the body's y along its velocity. While the window is open
and the striker is armed (`arm`), a target inside the reach that moves
toward the striker (any target, for a serve) **is struck at the sweet time,
or earlier on its last tick inside the reach**. The target parks at the
contact; `strike` reports a = striker, b = target, (x, y) and nx = the
contact point and height, ny = contact time minus sweet time (negative: a
late swing, the ball passed first; positive: an early one), speed = the
target's speed. A window without a strike reports `whiff`. The model
answers a strike with `loft` and `velocity`: **the outgoing shot is the
application's**, the timing of the contact is the engine's.

### Cues

`cue (event, x, y, altitude, speed)` on id 0 runs the feedback rules of an
application event (numbers from 1000 up) as if the engine had reported it
at that world point, so a point won or a game feeds back through the same
table of rules as a strike or a bounce.

## Frame budget on a microcontroller

The StopWatch (ESP32-S3 at 240 MHz, 466 × 466 RGB565 in PSRAM) shows the
costs. **A frame repaints the boxes whose layers changed; anything that moves
every layer repaints all 217,156 pixels.** A full repaint of a maze stage
with a 512 px glass cover (27 % of its texels translucent) over a plate drawn
through the per-pixel path measured 152–168 ms of raster on the board. Rules for a diorama that holds its frame rate:

- **No full-screen effect during play.** `shakeStage`, moving the stage,
  fading a full-screen layer or animating a large translucent layer repaints
  the whole stage on every frame it lasts; a 4 px stage shake lasts 0.44 s
  (26 frames at 60 Hz, more as the slow frames stretch it). Keep it for a
  level change. Feedback rules jolt the struck actor (`shake(px)`) instead.
- **Static translucent layers belong in the plate.** Glass, vignettes and
  light pools are `STAMP_OVER` pieces composed once per `commit`, not
  sprites: the plate is opaque RGB565, which an RGB565 frame copies row by
  row. The copy path needs a PSM_5650 texture drawn 1:1 (node size = texture
  size, no scale or rotation), nearest sampling and opacity 1; the position
  may be any integer.
- **An overlay above moving objects is cropped to its content** and drawn
  1:1. On an RGB565 frame every PSM_8888 or PSM_T8 texel is classified as
  it is read: transparent texels are skipped, opaque ones stored, and only
  those with partial alpha read and blend the frame. Keep partial alpha to
  the edges; a large field of partial alpha costs a read-modify-write per
  pixel.
- **HUD text changes at most 10 times a second, in a box of fixed size.** A
  readout in an absolute box with `w-[…] h-[…]` re-measures its own text
  only; a clock with hundredths shown at 60 Hz repaints and re-lays-out its
  box every frame.
- **A shown layer keeps its draw operation.** The ESP-IDF presenter diffs
  the draw list operation by operation and repaints the whole screen when
  the operations' count, kinds or order change. Opacity 0 and scale 0 drop
  a node's operation and a rotated or scaled image draws as other
  operations, so the engine floors shown layers at opacity 1/256: an unlit
  lamp, a faded actor or shadow, a blank counter digit and an idle particle
  of a pool with `minOpacity` stay in the list. Counters step their digits
  by texture swaps, and a raised actor swaps the opacities of two nodes.
  Particles that should not repaint the screen use `minOpacity`, the
  constant scale curve and a fixed `angle` without spin.
- **Nothing in the guest per frame without a change.** The engine runs
  motion, falls and feedback; the model handles events and writes the HUD
  when a shown value changes. The board's accelerometer reaches the engine
  through `m5_pocket_app_set_motion` in m5stack-firmware, not through the
  device bridge.

The `strip_timing` test of `pocket-raster` (`cargo test -p pocket-raster
--release --test strip_timing -- --ignored --nocapture`) times a 466 × 466
plate and a plate with a 512 px glass cover on the host; host times rank the
paths and do not predict the board.

## The bake

`tools/diorama/` holds the offline pipeline. `blender/diorama_bake.py` is a
Python module for Blender 4 scripts: scene reset, Cycles settings, an
orthographic top-down camera at **one Blender unit per output pixel**, a
light rig, `render_piece` (an object on a transparent power-of-two canvas,
supersampled), `render_shadow` (a piece's cast shadow and ambient occlusion
on a shadow catcher, into alpha), `render_passes` (normal, diffuse and glossy
passes for impostor lookups) and `export_camera`. `pack.ts` checks every
image is a power of two, writes the app's `images.json` formats and the kit
manifest `kit.json` (`pocket-diorama-kit/1`: pieces with image, size,
anchor and role; a kit seen through a perspective camera has `unit: "m"`
and a `depth` list per frame set), and generates a constants module. A game keeps its recipe
next to its app and runs it with Blender in background mode; see
`tools/diorama/README.md`.

## The StopWatch games

The games of the StopWatch in
[m5stack-firmware](https://github.com/pocket-nexus/m5stack-firmware) use
these parts. In the simulator, which renders every frame through the damage
tracker as the board's presenter does, the maze repaints the whole screen
only when it builds a level, the pinball table at the start card and the
game-over card, and the tennis game on **0.2 % of its frames** (pictures
entering or leaving the draw list at the screen's edge and at point calls).

The StopWatch pinball table (`apps/stopwatch-pinball`) uses the parts
above: flippers and a plunger as drives bound to the two keys, kicking
bumpers, slingshots and targets, a wire ramp on its own collision layer with
overlay tiles, a mirror ball, lamps flashed by feedback rules and a counter
for the score.

The StopWatch tilt maze (`apps/stopwatch-maze`) is built from these parts: 8 × 8 hand-made and generated mazes, a 512 px plate
composed from 10 kit pieces, an agate marble impostor of 32 px, holes with falls, a goal
gem with 16 angle frames, sparkles and feedback rules.

The StopWatch tennis game (`apps/stopwatch-tennis`) is the 2.5D set: a
court picture baked through a perspective camera, a net sprite sorted at
its ground depth, a ballistic ball in 5 size levels with a ground shadow,
two rackets with 19 frames per level in four clips following seeking
players, two strikers (one swung by swipes, one automatic), landing zones
for line calls and feedback rules for strikes, bounces, the tape and
points. Its model runs at strikes and bounces only.
