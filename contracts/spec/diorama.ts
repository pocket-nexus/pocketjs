// PocketJS diorama spec — baked scenes and natively driven actors on top of
// the physics engine (capability `ui.physics`, ops 52..56).
//
// A diorama is a stack of image layers the engine creates under one STAGE
// node, the first child of the primary surface root, so the application's
// own views draw above it. Every layer is a retained image node: PLATES are
// textures the engine composes once from baked kit pieces (a level's floor,
// walls and holes), ACTORS are image nodes that follow physics bodies and
// pick their frame, scale, opacity and shadow from the body's state every
// tick, IMPOSTORS are actors whose texture the engine shades every tick from
// baked lookup images (a rolling ball), PARTICLES are emitter pools, and
// FEEDBACK rules turn physics events into haptics, tones, particle bursts and
// actor jolts without a guest call.
//
// The application describes all of it as data on a TAPE: a flat f64 list it
// fills during its frame and the host pump sends as one `physicsApply`
// buffer that starts with the record [0, PHYSICS_CMD.tape, 0]. Objects on a
// tape carry CLIENT IDS the application assigns (1..65535), so a compiled
// model never needs a returned handle; the engine maps ids to handles and
// writes ids instead of handles into the event records of those objects.
// Images are referenced by INDEX into the application's image-name list; the
// host pump resolves names to texture handles with `image` records.
//
//   tape record: [op, argc, arg*]
//     create  [DIORAMA_OP.create, argc, id, kind, key, value, key, value, ...]
//     command [DIORAMA_OP.command, argc, id, cmd, arg*]
//     destroy [DIORAMA_OP.destroy, 1, id]
//     image   [DIORAMA_OP.image, 2, index, handle]          (host pump only)
//
// A create of a physics kind (PHYSICS_KIND) takes PHYSICS_KEY parameters; the
// keys world, ghost and owner take client ids and texture takes an image
// index. Commands on a physics object take PHYSICS_CMD. Diorama kinds take
// DIORAMA_KEY parameters and DIORAMA_CMD commands. Layers are created when
// the engine next presents, after the tick's physics step, so a layer created
// in frame N draws in frame N.
//
// Host feedback: the engine queues [kind, a, b, c] f32 records
// (DIORAMA_FEEDBACK) that the host program drains after each tick and plays
// on its haptic motor and tone generator.
//
// If you change ANY value here: run `bun contracts/spec/gen-rust.ts` and
// commit the regenerated engine/spec/src/lib.rs and
// framework/src/diorama/constants.ts.

/** Tape record operations. */
export const DIORAMA_OP = { create: 1, command: 2, destroy: 3, image: 4 } as const;

/** Largest client id; 0 is "none". */
export const DIORAMA_MAX_ID = 0xffff;

/** Object kinds created with DIORAMA_OP.create, beside PHYSICS_KIND. */
export const DIORAMA_KIND = {
  /** A texture composed from kit pieces (stamp, commit) and shown as a layer. */
  plate: 20,
  /** An image layer: static, following a body, frame sets, impostor. */
  actor: 21,
  /** A pool of image nodes driven by a physics emitter. */
  particles: 22,
  /** Event-to-output rules. */
  feedback: 23,
  /** A view-projection: actors, sprites and particles that name it place
   *  world points (x, y, altitude) on the screen through it. */
  camera: 24,
  /** A swing that strikes a ballistic body: a reach point beside a body, a
   *  time window and the actor clips of the swing. */
  striker: 25,
  /** A row of digit layers that shows a number, each changed digit stepping
   *  through the digits to its new one (a score readout from baked digit
   *  images). */
  counter: 26,
} as const;

/** Handle kind bits (PHYSICS_HANDLE_KIND_SHIFT) of every diorama object. */
export const DIORAMA_HANDLE_KIND = 6;

/**
 * Creation keys of diorama kinds. They extend PHYSICS_KEY (x, y and texture
 * keep their physics numbers). Append-only.
 */
export const DIORAMA_KEY = {
  // -- every layer --------------------------------------------------------------
  z: 200, //            draw order inside the stage; equal z keeps creation order [0]
  width: 201, //        node size, px [texture width]; plates: texture width (pow2)
  height: 202, //       [texture height]
  opacity: 203, //      [1]
  // -- actor ----------------------------------------------------------------------
  body: 204, //         client id of the body the actor follows [0 = fixed at x, y]
  offsetX: 205, //      px added to the followed position [0]
  offsetY: 206, //      [0]
  frame: 207, //        image index of one frame (repeatable, in order)
  frameMode: 208, //    DIORAMA_FRAMES [fixed]
  framePeriod: 209, //  angle mode: degrees the frame set covers [360]
  frameFps: 210, //     time mode: frames per second [12]
  levelTurn: 211, //    angle mode: degrees per tick at which a blur level
  //                    starts (repeatable, one per level, the first 0)
  levelFrames: 212, //  frames of each level, in the order of levelTurn
  follow: 213, //       angle mode: degrees per tick up to which the shown
  //                    phase follows the angle exactly [20]
  reach: 214, //        degrees per tick the phase may gain beyond follow [26]
  ease: 215, //         degrees per tick over which that gain approaches reach [50]
  rotate: 216, //       1 = the node turns with the body's angle [0]
  shadow: 217, //       image index of a shadow layer drawn under the actor
  shadowX: 218, //      shadow offset from the actor, px [0]
  shadowY: 219, //      [0]
  shadowOpacity: 220, // [1]
  shadowZ: 221, //      draw order of the shadow [z - 1]
  impostor: 222, //     side of the shaded texture, px, a power of two [0 = no]
  normal: 223, //       image index: normal lookup (rgb = n·0.5+0.5, x right,
  //                    y down, z toward the viewer; a = coverage)
  diffuse: 224, //      image index: diffuse light for white albedo (rgb = light/2)
  specular: 225, //     image index: additive highlight (rgb, display space)
  albedo: 226, //       image index: surface pattern as a cube map, six square
  //                    faces in a 4×2 grid (DIORAMA_CUBE_FACE order)
  sphereRadius: 227, // sphere radius, px; the actor rolls without slipping
  sinkTime: 228, //     seconds of the fall into a sink [0.45]
  sinkScale: 229, //    scale at the end of the fall [0.55]
  sinkDark: 230, //     brightness at the end of the fall [0.25]
  rim: 231, //          image index of a rim layer shown above the actor while
  //                    it falls, centred on the sink
  rimZ: 232, //         [z + 1]
  // -- particles ------------------------------------------------------------------
  count: 233, //        pool size, at most PHYSICS_MAX_POOL [16]; every
  //                    PHYSICS_KEY of an emitter applies
  // -- feedback -------------------------------------------------------------------
  rule: 234, //         PHYSICS_EVENT or DIORAMA_EVENT type; starts a rule, and
  //                    the keys below set that rule
  ruleObject: 235, //   client id the event's first object must have [0 = any]
  ruleSpeedMin: 236, // event speed below which the rule does nothing [0]
  ruleSpeedMax: 237, // speed at which outputs reach their maximum [1000]
  vibrateMs: 238, //    motor pulse at ruleSpeedMin, ms [0 = none]
  vibrateMsMax: 239, // at ruleSpeedMax [vibrateMs]
  vibrateStrength: 240, // motor strength 0..100 at ruleSpeedMin [50]
  vibrateStrengthMax: 241, // at ruleSpeedMax [vibrateStrength]
  tone: 242, //         MIDI note at ruleSpeedMin [0 = none]
  toneMax: 243, //      MIDI note at ruleSpeedMax [tone]
  toneSeconds: 244, //  [0.03]
  shake: 245, //        jolt of the event's actors at ruleSpeedMax, px [0]
  burst: 246, //        particles client id to burst at the event position [0]
  burstCount: 247, //   particles at ruleSpeedMax [8]
  cooldown: 248, //     seconds before the rule fires again [0.06]
  // -- camera ---------------------------------------------------------------------
  matrix: 249, //       16 repeated values: row-major view-projection
  viewportWidth: 250, // px the clip space maps to
  viewportHeight: 251,
  // -- projected layers (actors, sprites, particles with a camera) ----------------
  camera: 252, //       client id of a camera: the layer's (x, y) and its body's
  //                    position are world points, drawn where the camera
  //                    projects them (with the body's height and `altitude`)
  pinX: 253, //         canvas px of the frames that lands on the projected
  pinY: 254, //         point [canvas centre]; the layer scales about it
  depth: 255, //        camera depth (clip w) a size level was baked at
  //                    (repeatable, one per level); frames are grouped by
  //                    level in this order, and the level nearest the point's
  //                    depth is drawn at depth(level) / depth [one level, 1:1]
  depthSort: 256, //    1 = draw order follows the ground depth: the layer and
  //                    its shadow sort at z - depth of (x, y, 0) [0]
  shadowGrow: 257, //   projected shadow: scale gained per unit of height [0]
  shadowFade: 258, //   projected shadow: opacity lost per unit of height [0]
  shadowDepth: 259, //  camera depth at which the shadow image is 1:1 [first depth]
  clip: 260, //         first frame of a clip within a level; starts a clip
  //                    (repeatable), the keys below set it. Clip 0 plays at start
  clipFrames: 261, //   [1]
  clipFps: 262, //      [12]
  clipLoop: 263, //     1 = loops [0]
  clipNext: 264, //     clip that follows the last frame of a clip that does
  //                    not loop [0]
  // -- striker --------------------------------------------------------------------
  target: 265, //       client id of the ballistic body it strikes
  reachX: 266, //       reach point of a forehand: side · reachX across, [0.8]
  reachY: 267, //       forward · reachY along, reachZ up from the body [0, 1]
  reachZ: 268,
  reachRadius: 269, //  the target strikes while its centre is this close to
  //                    the reach point [0.7]
  serveX: 270, //       reach point of a serve: side · serveX across, serveZ up
  serveZ: 271, //       [0.3, 2.6]
  window: 272, //       seconds a swing can strike [0.35]
  sweet: 273, //        seconds from the swing's start to the ideal contact [0.15]
  side: 274, //         world x sign of the forehand side [1]
  forward: 275, //      world y sign the striker hits toward [-1]
  foreClip: 276, //     clips of the striker's actor per swing [1, 2, 3]
  backClip: 277,
  serveClip: 278,
  auto: 279, //         1 = swings by itself when the target comes within
  //                    autoRange of a reach point, moving toward the striker [0]
  autoRange: 280, //    [1.6]
  actor: 281, //        client id of the actor that plays the swing clips [0]
  // -- actor, frames by range ---------------------------------------------------
  rangeFrom: 282, //    FRAMES_RANGE: body angle, degrees, of the first frame [0]
  rangeTo: 283, //      body angle of the last frame [90]
  // -- actor, raised --------------------------------------------------------------
  raiseLayer: 284, //   collision layer bits of the followed body that raise
  //                    the actor (a ball on a ramp) [0 = never]
  raiseZ: 285, //       draw order while raised [z]
  raiseScale: 286, //   scale while raised [1]
  raiseShadow: 287, //  multiplier of the shadow offset while raised [1]
  // -- actor, lamp ------------------------------------------------------------------
  lamp: 288, //         1 = a lamp: the layer's opacity is its light level, the
  //                    larger of its steady level and a fading flash [0]
  glow: 289, //         steady light level 0..1 [0]
  decay: 290, //        seconds a flash takes to fade to the steady level [0.3]
  blink: 291, //        blinks per second of the steady level; 0 = steady [0]
  // -- impostor, mirror ---------------------------------------------------------
  reflect: 292, //      client id of a plate the ball mirrors: each covered
  //                    pixel's reflected ray meets the floor (z = 0) and
  //                    reads the plate there [0 = none]
  reflectivity: 293, // share of the mirrored floor where the surface faces
  //                    the viewer [0.35]
  reflectEdge: 294, //  share at the rim, where the ray grazes [0.9]
  // -- counter --------------------------------------------------------------------
  digits: 295, //       digit layers; the frames are digits 0..9, an
  //                    optional 11th is a blank [6]
  digitStep: 296, //    px between digit centres [frame width]
  flipTime: 297, //     seconds per step of a changing digit, which steps
  //                    forward through the digits between [0.12]
  leading: 298, //      1 = leading zeros show; 0 = blank or hidden [0]
  // -- feedback, flash ------------------------------------------------------------
  flash: 299, //        lamp client id the rule flashes [0]
  flashLevel: 300, //   light level of that flash [1]
} as const;

/** Commands on diorama objects (DIORAMA_OP.command). Append-only. */
export const DIORAMA_CMD = {
  /** plate: (r, g, b) fill the whole texture, 0..255. */
  fill: 64,
  /** plate: (image, x, y, mode, alpha) queue a kit piece; (x, y) is where the
   *  piece's top-left lands. DIORAMA_STAMP orders the passes. */
  stamp: 65,
  /** plate: () compose the queued pieces into the texture and show it. */
  commit: 66,
  /** any layer: (on) show or hide. */
  show: 67,
  /** actor: (x, y) move a fixed actor. */
  place: 68,
  /** actor: () end a fall and restore scale, brightness and the body's view. */
  restore: 69,
  /** feedback: (sound, haptics) enable the outputs, 1 or 0 [1, 1]. */
  enable: 70,
  /** feedback, or id 0: (px) shake the whole stage now (every layer
   *  moves: each frame of the 0.12 s decay repaints the full stage). */
  shake: 71,
  /** particles: (x, y, count, angle°, spread°, speedScale) burst. */
  emit: 72,
  /** actor: (clip, restart) play a clip; restart 0 keeps a clip already
   *  playing. */
  play: 73,
  /** striker: (kind) DIORAMA_SWING: open the strike window and play the
   *  swing's clip; the auto kind picks forehand or backhand from the side the
   *  target will pass. */
  swing: 74,
  /** striker: (on) strikes and auto swings allowed [1]. */
  arm: 75,
  /** id 0: (event, x, y, altitude, speed) run the feedback rules of `event`
   *  as if the engine had reported it. Numbers from 1000 up are free for
   *  applications. */
  cue: 76,
  /** lamp: (level, blink) steady light level 0..1 and blinks per second. */
  light: 77,
  /** lamp: (level) flash now; it fades over `decay`. */
  flash: 78,
  /** counter: (n) show the whole number n; changed digits step to it. */
  value: 79,
  /** actor: (index) show frame `index` of a fixed-mode frame set. */
  frame: 80,
} as const;

/** Stamp passes, composed in this order: base pieces, then the shadow mask
 *  (the darkest coverage of every shadow piece multiplies the plate once),
 *  then the pieces drawn over it. */
export const DIORAMA_STAMP = { base: 0, shadow: 1, over: 2 } as const;

/** Actor frame selection. */
export const DIORAMA_FRAMES = {
  /** The first frame. */
  fixed: 0,
  /** By the body's angle: blur level from the turn per tick, frame from a
   *  shown phase that follows the angle and advances less than it at high
   *  speed, so it never stands still or turns backwards. */
  angle: 1,
  /** Looping at frameFps. */
  time: 2,
  /** By the body's angle between rangeFrom and rangeTo, clamped: a part
   *  with a limited stroke (a flipper, a lever, a gauge needle). */
  range: 3,
} as const;

/** Swing kinds (DIORAMA_CMD.swing). */
export const DIORAMA_SWING = { auto: 0, fore: 1, back: 2, serve: 3 } as const;

/** Cube map faces of an albedo image: face i sits at column i % 4, row
 *  i / 4. For a direction d with major axis a, the face coordinates are
 *  +X (-z, y), -X (z, y), +Y (x, -z), -Y (x, z), +Z (x, y), -Z (-x, y),
 *  each divided by |d.a|, mapped from [-1, 1] to [0, side). Axes: x right,
 *  y down, z toward the viewer, in the ball's own frame. */
export const DIORAMA_CUBE_FACE = { px: 0, nx: 1, py: 2, ny: 3, pz: 4, nz: 5 } as const;

/** Events a diorama adds to the physics event stream (PHYSICS_EVENT_WORDS
 *  each). */
export const DIORAMA_EVENT = {
  /** An actor's fall into a sink ended. a = actor, b = body, (x, y) the sink
   *  centre. */
  fallen: 16,
  /** A striker hit its target, which is now parked at the contact point
   *  until a motion command. a = striker, b = target body, (x, y) the
   *  target's position, nx = its height, ny = contact time minus the
   *  swing's sweet time in seconds (negative: the target passed before the
   *  ideal moment, a late swing; positive: an early swing), speed = its
   *  speed. A target inside the reach is struck at the sweet time, or on its
   *  last tick inside the reach before it. */
  strike: 17,
  /** A swing's window closed without a strike. a = striker, b = target. */
  whiff: 18,
} as const;

/** Host feedback records, DIORAMA_FEEDBACK_WORDS f32 each. */
export const DIORAMA_FEEDBACK = {
  /** (ms, strength 0..100, 0) */
  vibrate: 1,
  /** (MIDI note, seconds, 0) */
  tone: 2,
} as const;
export const DIORAMA_FEEDBACK_WORDS = 4;
/** Records the queue keeps while the host does not drain it. */
export const DIORAMA_FEEDBACK_MAX = 32;
