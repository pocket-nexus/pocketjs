// @pocketjs/framework/diorama — scenes for the native diorama engine
// (contracts/spec/diorama.ts) described as data.
//
// The functions below append records to `tape`; they call no host operation.
// A host pump sends the tape to the engine once per frame and appends the
// engine's events to `inbox`: `connectDiorama()` from
// `@pocketjs/framework/diorama/host` in a guest build, `pocket_diorama::pump`
// in a native AOT program, which reads the fields `diorama_tape`,
// `diorama_inbox` and `diorama_images` of the compiled model. The module is
// written in the compiled model subset (MicroTS), so an AOT build compiles it
// with the application.
//
// Objects carry client ids from `newId()`. A record stays open after
// `create` or `command`: `key` and `arg` add to it until the next record
// starts, so a helper's defaults can be extended at the call site:
//
//   const ball = dio.ball(world, 80.0, 90.0, 13.0);
//   dio.key(K.KEY_HIT_SPEED, 60.0);
//
// Images are named by path, as in `<Image src>`; `image(name)` returns the
// index records use. The pump resolves names to texture handles.
import { idiv, len, push, clear, f64, i32 } from "@pocketjs/framework/solid/std";
import {
  CMD_ARM,
  CMD_CALIBRATE,
  CMD_COMMIT,
  CMD_CUE,
  CMD_LOFT,
  CMD_PARK,
  CMD_PLAY,
  CMD_SEEK,
  CMD_SWING,
  CMD_EMIT,
  CMD_ENABLE,
  CMD_FILL,
  CMD_GRAVITY,
  CMD_IMPULSE,
  CMD_PLACE,
  CMD_RESTORE,
  CMD_SHAKE,
  CMD_SHOW,
  CMD_STAMP,
  CMD_TELEPORT,
  CMD_TILT,
  CMD_VELOCITY,
  CMD_WAKE,
  EVENT_WORDS,
  FRAMES_ANGLE,
  FRAMES_TIME,
  KEY_ACTOR,
  KEY_ALBEDO,
  KEY_ALTITUDE,
  KEY_AUTO,
  KEY_AUTO_RANGE,
  KEY_BACK_CLIP,
  KEY_BALLISTIC,
  KEY_BODY,
  KEY_CAMERA,
  KEY_CLIP,
  KEY_CLIP_FPS,
  KEY_CLIP_FRAMES,
  KEY_CLIP_LOOP,
  KEY_CLIP_NEXT,
  KEY_CORD_KEEP,
  KEY_DEPTH,
  KEY_DEPTH_SORT,
  KEY_FORE_CLIP,
  KEY_FORWARD,
  KEY_GRAVITY_Z,
  KEY_GROUND_DAMPING,
  KEY_GROUND_FRICTION,
  KEY_GROUND_RESTITUTION,
  KEY_LANDING,
  KEY_MAGNUS,
  KEY_MATRIX,
  KEY_PIN_X,
  KEY_PIN_Y,
  KEY_REACH_RADIUS,
  KEY_REACH_X,
  KEY_REACH_Y,
  KEY_REACH_Z,
  KEY_SEEK_ACCEL,
  KEY_SEEK_MAX_X,
  KEY_SEEK_MAX_Y,
  KEY_SEEK_MIN_X,
  KEY_SEEK_MIN_Y,
  KEY_SEEK_SPEED,
  KEY_SEEK_TILT_X,
  KEY_SEEK_TILT_Y,
  KEY_SERVE_CLIP,
  KEY_SERVE_X,
  KEY_SERVE_Z,
  KEY_SHADOW_DEPTH,
  KEY_SHADOW_FADE,
  KEY_SHADOW_GROW,
  KEY_SIDE,
  KEY_SWEET,
  KEY_TARGET,
  KEY_TOP,
  KEY_TOPSPIN,
  KEY_TOPSPIN_DAMPING,
  KEY_VIEWPORT_HEIGHT,
  KEY_VIEWPORT_WIDTH,
  KEY_VZ,
  KEY_WINDOW,
  KEY_BURST,
  KEY_BURST_COUNT,
  KEY_COOLDOWN,
  KEY_COUNT,
  KEY_DIFFUSE,
  KEY_FRAME,
  KEY_FRAME_FPS,
  KEY_FRAME_MODE,
  KEY_FRAME_PERIOD,
  KEY_FRICTION,
  KEY_GRAVITY_X,
  KEY_GRAVITY_Y,
  KEY_HALF_HEIGHT,
  KEY_HALF_WIDTH,
  KEY_HEIGHT,
  KEY_IMPOSTOR,
  KEY_LINEAR_DAMPING,
  KEY_MAX_TRAVEL,
  KEY_NORMAL,
  KEY_PULL,
  KEY_RADIUS,
  KEY_RESTITUTION,
  KEY_RIM,
  KEY_RULE,
  KEY_RULE_OBJECT,
  KEY_RULE_SPEED_MAX,
  KEY_RULE_SPEED_MIN,
  KEY_SHADOW,
  KEY_SHADOW_OPACITY,
  KEY_SHADOW_X,
  KEY_SHADOW_Y,
  KEY_SHAKE,
  KEY_SHAPE,
  KEY_SINK_DARK,
  KEY_SINK_RADIUS,
  KEY_SINK_SCALE,
  KEY_SINK_SPEED,
  KEY_SINK_TIME,
  KEY_SPECULAR,
  KEY_SPHERE_RADIUS,
  KEY_SUBSTEPS,
  KEY_TEXTURE,
  KEY_TILT,
  KEY_TILT_DEADZONE,
  KEY_TILT_GAIN,
  KEY_TILT_MAX,
  KEY_TILT_SMOOTHING,
  KEY_TONE,
  KEY_TONE_MAX,
  KEY_TONE_SECONDS,
  KEY_VIBRATE_MS,
  KEY_VIBRATE_MS_MAX,
  KEY_VIBRATE_STRENGTH,
  KEY_VIBRATE_STRENGTH_MAX,
  KEY_WIDTH,
  KEY_WORLD,
  KEY_X,
  KEY_Y,
  KEY_Z,
  KIND_ACTOR,
  KIND_BODY,
  KIND_CAMERA,
  KIND_COLLIDER,
  KIND_FEEDBACK,
  KIND_PARTICLES,
  KIND_PLATE,
  KIND_STRIKER,
  KIND_WORLD,
  KIND_ZONE,
  MAX_ID,
  OP_COMMAND,
  OP_CREATE,
  OP_DESTROY,
  SHAPE_BOX,
  SHAPE_CIRCLE,
} from "./constants.ts";
import {
  CMD_BIND,
  CMD_DRIVE,
  CMD_FLASH,
  CMD_FRAME,
  CMD_LAYER,
  CMD_LIGHT,
  CMD_VALUE,
  DRIVE_SLIDE,
  DRIVE_TURN,
  FRAMES_RANGE,
  KEY_BLINK,
  KEY_CLOSED,
  KEY_CORNER,
  KEY_DECAY,
  KEY_DIGITS,
  KEY_DIGIT_STEP,
  KEY_DRIVE,
  KEY_DRIVE_ACTIVE,
  KEY_DRIVE_ANGLE,
  KEY_DRIVE_BUTTONS,
  KEY_DRIVE_REST,
  KEY_DRIVE_RETURN,
  KEY_DRIVE_SPEED,
  KEY_DRIVE_STIFFNESS,
  KEY_FLASH,
  KEY_FLASH_LEVEL,
  KEY_FLIP_TIME,
  KEY_GLOW,
  KEY_KICK,
  KEY_KICK_COOLDOWN,
  KEY_KICK_SPEED,
  KEY_LAMP,
  KEY_LAYER,
  KEY_LEADING,
  KEY_MASK,
  KEY_NUDGE,
  KEY_NUDGE_COOLDOWN,
  KEY_NUDGE_THRESHOLD,
  KEY_POINT_X,
  KEY_POINT_Y,
  KEY_RAISE_LAYER,
  KEY_RAISE_SCALE,
  KEY_RAISE_SHADOW,
  KEY_RAISE_Z,
  KEY_RANGE_FROM,
  KEY_RANGE_TO,
  KEY_REFLECT,
  KEY_REFLECT_EDGE,
  KEY_REFLECTIVITY,
  KEY_SHAPE_X,
  KEY_TO_LAYER,
  KEY_TO_MASK,
  KIND_COUNTER,
  SHAPE_CHAIN,
} from "./constants.ts";

/** Records for the engine; the host pump sends and clears them each frame. */
export let tape: f64[] = [];
/** Event records from the engine, EVENT_WORDS each; the pump appends. */
export let inbox: f64[] = [];
/** Image names, by the index records use. */
export let images: string[] = [];

let nextId: i32 = 1;
/** Index in `tape` of the open record's argc, or -1. */
let open: i32 = -1;

// ---- ids, images and raw records ----------------------------------------------

/** A fresh client id, 1..MAX_ID. */
export function newId(): i32 {
  const id = nextId;
  nextId = nextId + 1;
  if (nextId > MAX_ID) {
    nextId = 1;
  }
  return id;
}

/** The index of an image name, added on first use. */
export function image(name: string): i32 {
  for (let i: i32 = 0; i < len(images); i++) {
    if (images[i] === name) {
      return i;
    }
  }
  push(images, name);
  return len(images) - 1;
}

/** Start a create record of `kind` for `id`. */
export function create(id: i32, kind: i32): i32 {
  push(tape, f64(OP_CREATE));
  open = len(tape);
  push(tape, 2.0);
  push(tape, f64(id));
  push(tape, f64(kind));
  return id;
}

/** Add a [key, value] parameter to the open create record. */
export function key(k: i32, value: f64): void {
  if (open < 0) {
    return;
  }
  push(tape, f64(k));
  push(tape, value);
  tape[open] = tape[open] + 2.0;
}

/** Start a command record. */
export function command(id: i32, cmd: i32): void {
  push(tape, f64(OP_COMMAND));
  open = len(tape);
  push(tape, 2.0);
  push(tape, f64(id));
  push(tape, f64(cmd));
}

/** Add an argument to the open command record. */
export function arg(value: f64): void {
  if (open < 0) {
    return;
  }
  push(tape, value);
  tape[open] = tape[open] + 1.0;
}

/** Destroy an object; a world takes its bodies, colliders and zones. */
export function destroy(id: i32): void {
  push(tape, f64(OP_DESTROY));
  push(tape, 1.0);
  push(tape, f64(id));
  open = -1;
}

// ---- physics --------------------------------------------------------------------

/** A world with fixed gravity (px/s², +y down). `maxTravel` > 0 adds
 *  substeps so no body moves farther than that in one. */
export function world(gravityX: f64, gravityY: f64, substeps: i32, maxTravel: f64): i32 {
  const id = create(newId(), KIND_WORLD);
  key(KEY_GRAVITY_X, gravityX);
  key(KEY_GRAVITY_Y, gravityY);
  key(KEY_SUBSTEPS, f64(substeps));
  key(KEY_MAX_TRAVEL, maxTravel);
  return id;
}

/** On an open world record: gravity follows the tilt input. */
export function tiltGravity(gain: f64, deadzone: f64, smoothing: f64, max: f64): void {
  key(KEY_TILT, 1.0);
  key(KEY_TILT_GAIN, gain);
  key(KEY_TILT_DEADZONE, deadzone);
  key(KEY_TILT_SMOOTHING, smoothing);
  key(KEY_TILT_MAX, max);
}

/** The current pose becomes level. */
export function calibrate(world: i32): void {
  command(world, CMD_CALIBRATE);
}

/** Turn tilt gravity on or off. */
export function tilt(world: i32, on: boolean): void {
  command(world, CMD_TILT);
  arg(on ? 1.0 : 0.0);
}

/** Set fixed gravity. */
export function gravity(world: i32, x: f64, y: f64): void {
  command(world, CMD_GRAVITY);
  arg(x);
  arg(y);
}

/** A circle body. */
export function ball(world: i32, x: f64, y: f64, radius: f64): i32 {
  const id = create(newId(), KIND_BODY);
  key(KEY_WORLD, f64(world));
  key(KEY_SHAPE, f64(SHAPE_CIRCLE));
  key(KEY_RADIUS, radius);
  key(KEY_X, x);
  key(KEY_Y, y);
  return id;
}

/** A static box collider centred at (x, y). */
export function wall(world: i32, x: f64, y: f64, halfWidth: f64, halfHeight: f64): i32 {
  const id = create(newId(), KIND_COLLIDER);
  key(KEY_WORLD, f64(world));
  key(KEY_SHAPE, f64(SHAPE_BOX));
  key(KEY_X, x);
  key(KEY_Y, y);
  key(KEY_HALF_WIDTH, halfWidth);
  key(KEY_HALF_HEIGHT, halfHeight);
  return id;
}

/** A static circle collider. */
export function post(world: i32, x: f64, y: f64, radius: f64): i32 {
  const id = create(newId(), KIND_COLLIDER);
  key(KEY_WORLD, f64(world));
  key(KEY_SHAPE, f64(SHAPE_CIRCLE));
  key(KEY_X, x);
  key(KEY_Y, y);
  key(KEY_RADIUS, radius);
  return id;
}

/** A circle zone that reports bodies entering and leaving. */
export function zone(world: i32, x: f64, y: f64, radius: f64): i32 {
  const id = create(newId(), KIND_ZONE);
  key(KEY_WORLD, f64(world));
  key(KEY_SHAPE, f64(SHAPE_CIRCLE));
  key(KEY_X, x);
  key(KEY_Y, y);
  key(KEY_RADIUS, radius);
  return id;
}

/** A hole: a circle zone that pulls bodies over it toward its centre and
 *  captures those that reach `captureRadius` slower than `captureSpeed`. */
export function sink(world: i32, x: f64, y: f64, radius: f64, pull: f64, captureRadius: f64, captureSpeed: f64): i32 {
  const id = zone(world, x, y, radius);
  key(KEY_PULL, pull);
  key(KEY_SINK_RADIUS, captureRadius);
  key(KEY_SINK_SPEED, captureSpeed);
  return id;
}

/** On an open body or collider record. */
export function material(restitution: f64, friction: f64): void {
  key(KEY_RESTITUTION, restitution);
  key(KEY_FRICTION, friction);
}

/** On an open body record: velocity loss per second. */
export function damping(perSecond: f64): void {
  key(KEY_LINEAR_DAMPING, perSecond);
}

/** Move a body, clear its velocity and wake it. */
export function teleport(body: i32, x: f64, y: f64): void {
  command(body, CMD_TELEPORT);
  arg(x);
  arg(y);
  arg(0.0 / 0.0);
}

export function velocity(body: i32, vx: f64, vy: f64): void {
  command(body, CMD_VELOCITY);
  arg(vx);
  arg(vy);
  arg(0.0);
}

export function impulse(body: i32, vx: f64, vy: f64): void {
  command(body, CMD_IMPULSE);
  arg(vx);
  arg(vy);
  arg(0.0);
}

export function wake(body: i32): void {
  command(body, CMD_WAKE);
}

// ---- layers -----------------------------------------------------------------------

/** A composed layer `width × height` (powers of two) with its top-left at
 *  (x, y). Queue pieces with `stamp`, then `commit`. */
export function plate(width: i32, height: i32, x: f64, y: f64, z: f64): i32 {
  const id = create(newId(), KIND_PLATE);
  key(KEY_WIDTH, f64(width));
  key(KEY_HEIGHT, f64(height));
  key(KEY_X, x);
  key(KEY_Y, y);
  key(KEY_Z, z);
  return id;
}

export function fill(plate: i32, r: i32, g: i32, b: i32): void {
  command(plate, CMD_FILL);
  arg(f64(r));
  arg(f64(g));
  arg(f64(b));
}

/** Queue a piece with its top-left at (x, y); `mode` is STAMP_BASE,
 *  STAMP_SHADOW or STAMP_OVER. */
export function stamp(plate: i32, image: i32, x: f64, y: f64, mode: i32, alpha: f64): void {
  command(plate, CMD_STAMP);
  arg(f64(image));
  arg(x);
  arg(y);
  arg(f64(mode));
  arg(alpha);
}

/** Compose the queued pieces and show the plate. */
export function commit(plate: i32): void {
  command(plate, CMD_COMMIT);
}

/** An image layer centred at (x, y). */
export function sprite(image: i32, x: f64, y: f64, z: f64): i32 {
  const id = create(newId(), KIND_ACTOR);
  key(KEY_TEXTURE, f64(image));
  key(KEY_X, x);
  key(KEY_Y, y);
  key(KEY_Z, z);
  return id;
}

/** An actor that follows `body`; add frames with `frame` and a mode with
 *  `angleFrames` or `timeFrames`. */
export function actor(body: i32, z: f64): i32 {
  const id = create(newId(), KIND_ACTOR);
  key(KEY_BODY, f64(body));
  key(KEY_Z, z);
  return id;
}

/** On an open actor record. */
export function frame(image: i32): void {
  key(KEY_FRAME, f64(image));
}

/** On an open actor record: frames by the body's angle over `period`°. */
export function angleFrames(period: f64): void {
  key(KEY_FRAME_MODE, f64(FRAMES_ANGLE));
  key(KEY_FRAME_PERIOD, period);
}

/** On an open actor record: frames looping at `fps`. */
export function timeFrames(fps: f64): void {
  key(KEY_FRAME_MODE, f64(FRAMES_TIME));
  key(KEY_FRAME_FPS, fps);
}

/** A rolling sphere drawn from baked lookups on a `size` px canvas. */
export function impostor(body: i32, size: i32, normal: i32, diffuse: i32, specular: i32, albedo: i32, radius: f64, z: f64): i32 {
  const id = actor(body, z);
  key(KEY_IMPOSTOR, f64(size));
  key(KEY_NORMAL, f64(normal));
  key(KEY_DIFFUSE, f64(diffuse));
  key(KEY_SPECULAR, f64(specular));
  key(KEY_ALBEDO, f64(albedo));
  key(KEY_SPHERE_RADIUS, radius);
  return id;
}

/** On an open actor record: a shadow layer under it. */
export function shadow(image: i32, dx: f64, dy: f64, opacity: f64): void {
  key(KEY_SHADOW, f64(image));
  key(KEY_SHADOW_X, dx);
  key(KEY_SHADOW_Y, dy);
  key(KEY_SHADOW_OPACITY, opacity);
}

/** On an open actor record: how it falls into a sink. `rim` < 0 for none. */
export function fall(seconds: f64, scale: f64, brightness: f64, rim: i32): void {
  key(KEY_SINK_TIME, seconds);
  key(KEY_SINK_SCALE, scale);
  key(KEY_SINK_DARK, brightness);
  if (rim >= 0) {
    key(KEY_RIM, f64(rim));
  }
}

export function show(id: i32, on: boolean): void {
  command(id, CMD_SHOW);
  arg(on ? 1.0 : 0.0);
}

/** Move a fixed actor. */
export function place(actor: i32, x: f64, y: f64): void {
  command(actor, CMD_PLACE);
  arg(x);
  arg(y);
}

/** End a fall early. */
export function restore(actor: i32): void {
  command(actor, CMD_RESTORE);
}

/** A pool of `count` particles; add images with `particleImage` and emitter
 *  keys (KEY_LIFE_MIN, KEY_SPEED_MAX, ...) with `key`. */
export function particles(world: i32, count: i32, z: f64): i32 {
  const id = create(newId(), KIND_PARTICLES);
  key(KEY_WORLD, f64(world));
  key(KEY_COUNT, f64(count));
  key(KEY_Z, z);
  return id;
}

export function particleImage(image: i32): void {
  key(KEY_TEXTURE, f64(image));
}

export function emit(particles: i32, x: f64, y: f64, count: i32, angle: f64, spread: f64): void {
  command(particles, CMD_EMIT);
  arg(x);
  arg(y);
  arg(f64(count));
  arg(angle);
  arg(spread);
  arg(1.0);
}

// ---- feedback -----------------------------------------------------------------------

/** A set of feedback rules; add them with `rule` and its outputs. */
export function feedback(): i32 {
  return create(newId(), KIND_FEEDBACK);
}

/** On an open feedback record: a rule for `event` from `object` (0 = any),
 *  scaled over [speedMin, speedMax]. */
export function rule(event: i32, object: i32, speedMin: f64, speedMax: f64): void {
  key(KEY_RULE, f64(event));
  key(KEY_RULE_OBJECT, f64(object));
  key(KEY_RULE_SPEED_MIN, speedMin);
  key(KEY_RULE_SPEED_MAX, speedMax);
}

/** The rule's motor pulse, ms and strength 0..100 at speedMin and speedMax. */
export function vibrate(ms: f64, msMax: f64, strength: f64, strengthMax: f64): void {
  key(KEY_VIBRATE_MS, ms);
  key(KEY_VIBRATE_MS_MAX, msMax);
  key(KEY_VIBRATE_STRENGTH, strength);
  key(KEY_VIBRATE_STRENGTH_MAX, strengthMax);
}

/** The rule's tone: MIDI notes at speedMin and speedMax. */
export function tone(midi: f64, midiMax: f64, seconds: f64): void {
  key(KEY_TONE, midi);
  key(KEY_TONE_MAX, midiMax);
  key(KEY_TONE_SECONDS, seconds);
}

/** The rule jolts the actors of the event's bodies (the ball that hit a
 *  wall) by up to `px`; their shadows and the stage stay. */
export function shake(px: f64): void {
  key(KEY_SHAKE, px);
}

export function burst(particles: i32, count: f64): void {
  key(KEY_BURST, f64(particles));
  key(KEY_BURST_COUNT, count);
}

export function cooldown(seconds: f64): void {
  key(KEY_COOLDOWN, seconds);
}

/** Turn a feedback set's sound and haptics on or off. */
export function enable(feedback: i32, sound: boolean, haptics: boolean): void {
  command(feedback, CMD_ENABLE);
  arg(sound ? 1.0 : 0.0);
  arg(haptics ? 1.0 : 0.0);
}

/** Shake the whole stage now. Every layer moves, so every frame of the
 *  0.12 s decay repaints the full screen: keep it for a level change, not
 *  for play. */
export function shakeStage(px: f64): void {
  command(0, CMD_SHAKE);
  arg(px);
}

// ---- events ---------------------------------------------------------------------------

/** Event records waiting in the inbox. */
export function eventCount(): i32 {
  return idiv(len(inbox), EVENT_WORDS);
}

export function eventType(i: i32): i32 {
  return i32(inbox[i * EVENT_WORDS]);
}

/** The event's first object (a client id for tape objects). */
export function eventA(i: i32): i32 {
  return i32(inbox[i * EVENT_WORDS + 1]);
}

export function eventB(i: i32): i32 {
  return i32(inbox[i * EVENT_WORDS + 2]);
}

export function eventX(i: i32): f64 {
  return inbox[i * EVENT_WORDS + 3];
}

export function eventY(i: i32): f64 {
  return inbox[i * EVENT_WORDS + 4];
}

export function eventSpeed(i: i32): f64 {
  return inbox[i * EVENT_WORDS + 7];
}

/** Drop the inbox's records once read. */
export function clearEvents(): void {
  clear(inbox);
}

export function eventNX(i: i32): f64 {
  return inbox[i * EVENT_WORDS + 5];
}

export function eventNY(i: i32): f64 {
  return inbox[i * EVENT_WORDS + 6];
}

// ---- heights (2.5D) ---------------------------------------------------------------

/** On an open world record: downward acceleration of ballistic heights. */
export function gravityZ(g: f64): void {
  key(KEY_GRAVITY_Z, g);
}

/** On an open body record: the body has a height `z` above the ground and
 *  bounces on it with `restitution` and `friction`. */
export function ballistic(z: f64, restitution: f64, friction: f64): void {
  key(KEY_BALLISTIC, 1.0);
  key(KEY_ALTITUDE, z);
  key(KEY_GROUND_RESTITUTION, restitution);
  key(KEY_GROUND_FRICTION, friction);
}

/** On an open ballistic body record: Magnus dip per (rad/s × unit/s), topspin
 *  loss per second, rolling loss per second. */
export function spin(magnus: f64, topspinDamping: f64, groundDamping: f64): void {
  key(KEY_MAGNUS, magnus);
  key(KEY_TOPSPIN_DAMPING, topspinDamping);
  key(KEY_GROUND_DAMPING, groundDamping);
}

/** Set a ballistic body's height, vertical velocity and topspin (degrees/s);
 *  NaN keeps one. Wakes it. */
export function loft(body: i32, z: f64, vz: f64, topspin: f64): void {
  command(body, CMD_LOFT);
  arg(z);
  arg(vz);
  arg(topspin);
}

/** Stop a body where it is until a motion command. */
export function park(body: i32): void {
  command(body, CMD_PARK);
}

/** On an open collider record: a wall `height` high for ballistic bodies;
 *  a grazing body keeps `keep` of its horizontal speed. */
export function top(height: f64, keep: f64): void {
  key(KEY_TOP, height);
  key(KEY_CORD_KEEP, keep);
}


// ---- table parts: drives, kicks, layers, nudges, lamps, counters ------------
//
// A drive moves a kinematic body toward a target natively (PHYSICS_KEY.
// drive): its buttons are read from the runtime's input before every tick,
// so a flipper or a plunger answers a key in the same frame without a guest
// call. The model only sets strengths, angles and bindings.

/** A flipper: a capsule `length` px long, `radius` px thick, turning about
 *  its pivot (x, y) between `rest` and `active` degrees (0 points right, 90
 *  down) while one of `buttons` (spec.ts BTN bits) is held. `speed` and
 *  `returnSpeed` are deg/s. */
export function flipper(world: i32, x: f64, y: f64, length: f64, radius: f64, rest: f64, active: f64, buttons: i32, speed: f64, returnSpeed: f64): i32 {
  const id = create(newId(), KIND_BODY);
  key(KEY_WORLD, f64(world));
  key(KEY_SHAPE, f64(SHAPE_BOX));
  key(KEY_HALF_WIDTH, length * 0.5);
  key(KEY_HALF_HEIGHT, radius);
  key(KEY_CORNER, radius);
  key(KEY_SHAPE_X, length * 0.5);
  key(KEY_X, x);
  key(KEY_Y, y);
  key(KEY_DRIVE, f64(DRIVE_TURN));
  key(KEY_DRIVE_BUTTONS, f64(buttons));
  key(KEY_DRIVE_REST, rest);
  key(KEY_DRIVE_ACTIVE, active);
  key(KEY_DRIVE_SPEED, speed);
  key(KEY_DRIVE_RETURN, returnSpeed);
  return id;
}

/** A plunger tip: a box (halfWidth, halfHeight) at (x, y) that slides
 *  `pull` px along `angle` degrees at `pullSpeed` px/s while `buttons` are
 *  held, and springs back at `stiffness` × distance px/s, at most `maxSpeed`:
 *  the farther it was pulled, the faster it hits the ball. */
export function plunger(world: i32, x: f64, y: f64, halfWidth: f64, halfHeight: f64, angle: f64, pull: f64, buttons: i32, pullSpeed: f64, stiffness: f64, maxSpeed: f64): i32 {
  const id = create(newId(), KIND_BODY);
  key(KEY_WORLD, f64(world));
  key(KEY_SHAPE, f64(SHAPE_BOX));
  key(KEY_HALF_WIDTH, halfWidth);
  key(KEY_HALF_HEIGHT, halfHeight);
  key(KEY_X, x);
  key(KEY_Y, y);
  key(KEY_DRIVE, f64(DRIVE_SLIDE));
  key(KEY_DRIVE_ANGLE, angle);
  key(KEY_DRIVE_REST, 0.0);
  key(KEY_DRIVE_ACTIVE, pull);
  key(KEY_DRIVE_SPEED, pullSpeed);
  key(KEY_DRIVE_RETURN, maxSpeed);
  key(KEY_DRIVE_STIFFNESS, stiffness);
  key(KEY_DRIVE_BUTTONS, f64(buttons));
  return id;
}

/** Hold a drive at its active end (with its buttons), or let it go. */
export function drive(body: i32, on: boolean): void {
  command(body, CMD_DRIVE);
  arg(on ? 1.0 : 0.0);
}

/** The input bits that push a drive; 0 for none. */
export function bind(body: i32, buttons: i32): void {
  command(body, CMD_BIND);
  arg(f64(buttons));
}

/** A body's collision layer and mask. */
export function layer(body: i32, bits: i32, mask: i32): void {
  command(body, CMD_LAYER);
  arg(f64(bits));
  arg(f64(mask));
}

/** On an open body, collider or zone record: collision layer and mask. */
export function layers(bits: i32, mask: i32): void {
  key(KEY_LAYER, f64(bits));
  key(KEY_MASK, f64(mask));
}

/** A static polyline collider `radius` px thick; add its vertices with
 *  `point`, at most 32. */
export function chain(world: i32, radius: f64, closed: boolean): i32 {
  const id = create(newId(), KIND_COLLIDER);
  key(KEY_WORLD, f64(world));
  key(KEY_SHAPE, f64(SHAPE_CHAIN));
  key(KEY_RADIUS, radius);
  key(KEY_CLOSED, closed ? 1.0 : 0.0);
  return id;
}

/** On an open chain record: the next vertex. */
export function point(x: f64, y: f64): void {
  key(KEY_POINT_X, x);
  key(KEY_POINT_Y, y);
}

/** A box zone centred at (x, y). */
export function area(world: i32, x: f64, y: f64, halfWidth: f64, halfHeight: f64): i32 {
  const id = create(newId(), KIND_ZONE);
  key(KEY_WORLD, f64(world));
  key(KEY_SHAPE, f64(SHAPE_BOX));
  key(KEY_X, x);
  key(KEY_Y, y);
  key(KEY_HALF_WIDTH, halfWidth);
  key(KEY_HALF_HEIGHT, halfHeight);
  return id;
}

/** On an open zone record: its priority as a `bounce` landing zone. */
export function landing(priority: f64): void {
  key(KEY_LANDING, priority);
}

// ---- seek -------------------------------------------------------------------------

/** On an open body record: it moves itself toward `seek` targets at up to
 *  `speed`, accelerating at up to `accel`. */
export function seeker(speed: f64, accel: f64): void {
  key(KEY_SEEK_SPEED, speed);
  key(KEY_SEEK_ACCEL, accel);
}

/** On an open seeker record: world gravity (tilt) times (x, y) moves the
 *  target, kept inside the bounds. */
export function seekTilt(x: f64, y: f64, minX: f64, maxX: f64, minY: f64, maxY: f64): void {
  key(KEY_SEEK_TILT_X, x);
  key(KEY_SEEK_TILT_Y, y);
  key(KEY_SEEK_MIN_X, minX);
  key(KEY_SEEK_MAX_X, maxX);
  key(KEY_SEEK_MIN_Y, minY);
  key(KEY_SEEK_MAX_Y, maxY);
}

export function seek(body: i32, x: f64, y: f64): void {
  command(body, CMD_SEEK);
  arg(x);
  arg(y);
}

/** Stop seeking: the body brakes to rest. */
export function stopSeek(body: i32): void {
  command(body, CMD_SEEK);
  arg(0.0 / 0.0);
  arg(0.0);
}

// ---- cameras and projected layers ---------------------------------------------------

/** A camera from a row-major view-projection (16 values, the bake's
 *  `viewProjection`) over a `width` × `height` viewport. */
export function camera(matrix: f64[], width: f64, height: f64): i32 {
  const id = create(newId(), KIND_CAMERA);
  for (let i: i32 = 0; i < 16; i++) {
    key(KEY_MATRIX, matrix[i]);
  }
  key(KEY_VIEWPORT_WIDTH, width);
  key(KEY_VIEWPORT_HEIGHT, height);
  return id;
}

/** On an open actor, sprite or particles record: positions are world points
 *  seen through camera `view`, `altitude` above the followed point; the canvas
 *  pixel (pinX, pinY) lands on it. */
export function project(view: i32, altitude: f64, pinX: f64, pinY: f64): void {
  key(KEY_CAMERA, f64(view));
  key(KEY_ALTITUDE, altitude);
  key(KEY_PIN_X, pinX);
  key(KEY_PIN_Y, pinY);
}

/** On an open projected record: the camera depth of the next size level. */
export function depth(w: f64): void {
  key(KEY_DEPTH, w);
}

/** On an open projected record: draw order follows the ground depth. */
export function depthSort(): void {
  key(KEY_DEPTH_SORT, 1.0);
}

/** On an open projected actor record: its shadow is 1:1 at camera depth
 *  `atDepth`, grows by `grow` and fades by `fade` per unit of height. */
export function shadowHeight(atDepth: f64, grow: f64, fade: f64): void {
  key(KEY_SHADOW_DEPTH, atDepth);
  key(KEY_SHADOW_GROW, grow);
  key(KEY_SHADOW_FADE, fade);
}

/** On an open actor record: a clip of `frames` frames from `start` (within a
 *  size level) at `fps`; a clip that does not loop hands over to `next`. */
export function clip(start: i32, frames: i32, fps: f64, loops: boolean, next: i32): void {
  key(KEY_CLIP, f64(start));
  key(KEY_CLIP_FRAMES, f64(frames));
  key(KEY_CLIP_FPS, fps);
  key(KEY_CLIP_LOOP, loops ? 1.0 : 0.0);
  key(KEY_CLIP_NEXT, f64(next));
}

export function play(actor: i32, index: i32, restart: boolean): void {
  command(actor, CMD_PLAY);
  arg(f64(index));
  arg(restart ? 1.0 : 0.0);
}

// ---- strikers -------------------------------------------------------------------------

/** A striker: `body` swings at `target`, playing clips on `actor`. */
export function striker(body: i32, target: i32, actor: i32): i32 {
  const id = create(newId(), KIND_STRIKER);
  key(KEY_BODY, f64(body));
  key(KEY_TARGET, f64(target));
  key(KEY_ACTOR, f64(actor));
  return id;
}

/** On an open striker record: forehand reach point (side · x across,
 *  forward · y along, z up), strike radius, serve reach point. */
export function reach(x: f64, y: f64, z: f64, radius: f64, serveX: f64, serveZ: f64): void {
  key(KEY_REACH_X, x);
  key(KEY_REACH_Y, y);
  key(KEY_REACH_Z, z);
  key(KEY_REACH_RADIUS, radius);
  key(KEY_SERVE_X, serveX);
  key(KEY_SERVE_Z, serveZ);
}

/** On an open striker record: which way it faces and its swing timing. */
export function facing(side: f64, forward: f64, window: f64, sweet: f64): void {
  key(KEY_SIDE, side);
  key(KEY_FORWARD, forward);
  key(KEY_WINDOW, window);
  key(KEY_SWEET, sweet);
}

/** On an open striker record: the actor's clips of each swing. */
export function swingClips(fore: i32, back: i32, serve: i32): void {
  key(KEY_FORE_CLIP, f64(fore));
  key(KEY_BACK_CLIP, f64(back));
  key(KEY_SERVE_CLIP, f64(serve));
}

/** On an open striker record: swing by itself within `range` of a reach
 *  point. */
export function autoSwing(range: f64): void {
  key(KEY_AUTO, 1.0);
  key(KEY_AUTO_RANGE, range);
}

/** Swing: SWING_AUTO, SWING_FORE, SWING_BACK or SWING_SERVE. */
export function swing(id: i32, kind: i32): void {
  command(id, CMD_SWING);
  arg(f64(kind));
}

/** Allow or forbid a striker's strikes and auto swings. */
export function arm(id: i32, on: boolean): void {
  command(id, CMD_ARM);
  arg(on ? 1.0 : 0.0);
}

/** Run the feedback rules of an application event (1000 and up) at a world
 *  point, as if the engine had reported it. */
export function cue(event: i32, x: f64, y: f64, z: f64, speed: f64): void {
  command(0, CMD_CUE);
  arg(f64(event));
  arg(x);
  arg(y);
  arg(z);
  arg(speed);
}
/** On an open zone record: a body whose centre is inside takes this layer
 *  and mask (a ramp entrance or exit). */
export function toLayer(bits: i32, mask: i32): void {
  key(KEY_TO_LAYER, f64(bits));
  key(KEY_TO_MASK, f64(mask));
}

/** On an open collider record: a bumper or slingshot that adds `kick` px/s
 *  along the contact normal to a body meeting it at `minSpeed` or faster,
 *  at most once per `cooldown` seconds. */
export function kicker(kick: f64, minSpeed: f64, cooldown: f64): void {
  key(KEY_KICK, kick);
  key(KEY_KICK_SPEED, minSpeed);
  key(KEY_KICK_COOLDOWN, cooldown);
}

/** On an open world record: a jolt of the tilt input past `threshold` g
 *  gives the bodies −gain × jolt px/s, at most once per `cooldown`. */
export function nudges(gain: f64, threshold: f64, cooldown: f64): void {
  key(KEY_NUDGE, gain);
  key(KEY_NUDGE_THRESHOLD, threshold);
  key(KEY_NUDGE_COOLDOWN, cooldown);
}

/** On an open actor record: frames by the body's angle from `from` (the
 *  first frame) to `to` (the last). */
export function rangeFrames(from: f64, to: f64): void {
  key(KEY_FRAME_MODE, f64(FRAMES_RANGE));
  key(KEY_RANGE_FROM, from);
  key(KEY_RANGE_TO, to);
}

/** On an open actor record: while the body's layer has a bit of `bits`, draw
 *  at `z`, scaled by `scale`, the shadow offset by `shadow` times. */
export function raise(bits: i32, z: f64, scale: f64, shadow: f64): void {
  key(KEY_RAISE_LAYER, f64(bits));
  key(KEY_RAISE_Z, z);
  key(KEY_RAISE_SCALE, scale);
  key(KEY_RAISE_SHADOW, shadow);
}

/** On an open impostor record: the ball mirrors `plate`, at `reflectivity`
 *  where it faces the viewer and `edge` at its rim. */
export function mirror(plate: i32, reflectivity: f64, edge: f64): void {
  key(KEY_REFLECT, f64(plate));
  key(KEY_REFLECTIVITY, reflectivity);
  key(KEY_REFLECT_EDGE, edge);
}

/** Show frame `index` of a fixed-mode actor. */
export function showFrame(actor: i32, index: i32): void {
  command(actor, CMD_FRAME);
  arg(f64(index));
}

/** A lamp: the lit picture `image` centred at (x, y), whose opacity is its
 *  light level. Flashes fade over `decay` seconds. */
export function lamp(image: i32, x: f64, y: f64, z: f64, decay: f64): i32 {
  const id = sprite(image, x, y, z);
  key(KEY_LAMP, 1.0);
  key(KEY_GLOW, 0.0);
  key(KEY_DECAY, decay);
  return id;
}

/** A lamp's steady level 0..1, blinking `blink` times a second (0 steady). */
export function light(lamp: i32, level: f64, blink: f64): void {
  command(lamp, CMD_LIGHT);
  arg(level);
  arg(blink);
}

/** Flash a lamp to `level`; it fades back over its decay. */
export function flash(lamp: i32, level: f64): void {
  command(lamp, CMD_FLASH);
  arg(level);
}

/** On an open feedback rule: the rule flashes `lamp` to `level`. */
export function flashLamp(lamp: i32, level: f64): void {
  key(KEY_FLASH, f64(lamp));
  key(KEY_FLASH_LEVEL, level);
}

/** A number readout of `digits` digit layers centred at (x, y), `step` px
 *  apart, each flipping over `flipTime` s when it changes. Add the digit
 *  images 0..9 (and an optional blank) with `frame`. */
export function counter(x: f64, y: f64, z: f64, digits: i32, step: f64, flipTime: f64, leading: boolean): i32 {
  const id = create(newId(), KIND_COUNTER);
  key(KEY_X, x);
  key(KEY_Y, y);
  key(KEY_Z, z);
  key(KEY_DIGITS, f64(digits));
  key(KEY_DIGIT_STEP, step);
  key(KEY_FLIP_TIME, flipTime);
  key(KEY_LEADING, leading ? 1.0 : 0.0);
  return id;
}

/** Show `n` on a counter. */
export function value(counter: i32, n: f64): void {
  command(counter, CMD_VALUE);
  arg(n);
}

