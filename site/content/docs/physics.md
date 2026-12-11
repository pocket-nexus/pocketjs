# Physics

`@pocketjs/framework/physics` models 2D scenes of bodies that fall, collide,
wobble and spring home: toys under gravity, letters resting in their layout
slots, a pocket with a zone that takes in the toys dropped into it. **The
simulation runs in the Rust core inside `Ui::tick`, and each tick ends by
writing every body's pose into the nodes bound to it as paint-only props.**
Painting, clipping and hit testing reuse the retained tree, and motion never
runs layout.

An app lists the feature `ui.physics`. The wasm core behind the web and
sim hosts, the Nintendo 3DS host, the iPod touch 4 host, the Nokia E7 host and
the ESP-IDF runtime archive implement it; the contract is the five
optional ops 52–56 in [Native contract](/docs/native-contract/), with every key,
command, event, query and fixed constant pinned in `contracts/spec/physics.ts`.
The wasm core and the ESP-IDF archive install the [diorama](/docs/diorama/)
engine, which wraps this one and adds baked layers driven from the same ops.

```ts
app: { /* … */ features: ["ui.physics"] }
```

## The frame contract

Application code creates objects and issues commands at interaction edges: a
launch, a hop, a stylus grab. Integration, collision, deformation, particles
and event detection run in the core every tick.

- **A world advances `substeps` semi-implicit Euler steps per core tick**
  (default 2), each `1 / (hz · substeps)` s long, so a 60 Hz realm integrates
  at 120 Hz. Contacts are resolved in three passes per step.
- **After the tick, every view carries `translateX`, `translateY`, `rotate`,
  `skewX`, `scaleX`, `scaleY` and `originY` values in its physics layer.** The
  physics layer resolves after styles, overrides and animation tracks, so the
  view's own `animate()` and `cancelAnim()` neither read nor freeze a pose.
  Those props are paint-only, so a moving body costs no relayout. Destroying
  the body clears the layer and the node shows its styled pose again.
- **Events produced by the ticks of frame N reach the app at the start of frame
  N+1**, through the service pump that runs before frame hooks. A world records
  events only while it has at least one handler (`onLand`, `onHit`, `onClear`,
  `onEnter`, `onLeave`, `onOverflow`), and the pump is registered only while
  some world has one: **a world with handlers costs one `physicsEvents`
  crossing per frame, a world without them costs none.** A world keeps at most
  128 records per tick and 8 ticks of records while nobody drains; the rest
  arrive as one `overflow` record with the dropped count, which
  `world.onOverflow` receives and `world.droppedEvents` accumulates.
- **A handler that throws does not cost the frame's other events.** The pump
  delivers every record, then rethrows the first error.
- **Randomness comes from seeded xorshift generators**: one per world, and one
  per emitter so particles do not shift the world's sequence. Trigonometry
  comes from the core's polynomial `sin`/`cos`/`tan`/`atan2`, and iteration
  follows slot order. The same parameters, commands and input tape produce the
  same bits on every host.

## Worlds and surfaces

```ts
import { createWorld } from "@pocketjs/framework/physics";
import { onCleanup } from "solid-js";

const world = createWorld({
  gravity: [0, 1450],               // px/s², +y down
  substeps: 2,
  seed: 7,
  surfaces: { primary: [0, 0], auxiliary: [40, 296] },
});
onCleanup(() => world.destroy());
```

**One world spans every UI output.** Each surface is a window placed at an
origin in world space; a view is positioned relative to the surface its root
ancestor belongs to. On the 3DS the 400×240 top screen sits at `[0, 0]` and the
320×240 bottom screen at `[40, 296]`: centred under it, past a 56 px hinge that
neither screen shows. A body bound to one node per surface is drawn by the
window it is inside, so a toy thrown off the top of the bottom screen
reappears at the bottom of the top screen. `world.toWorld(x, y, surface)`
converts a surface point, such as a stylus position, to world coordinates.

A view's position is the sum of its ancestors' layout offsets. **Ancestor
transforms are not part of it**, so bind bodies to nodes whose ancestors do not
move.

## Bodies

```ts
const toy = world.body({
  views: [bottomNode, topNode],     // at most 4
  shape: { circle: 20 },            // or { box: [hw, hh], corner }
  mass: 400,                        // 0 = immovable; omit for density × area
  restitution: 0.5,
  friction: 0.35,
  position: [200, 420],
  velocity: [180, -900],
  spin: 360,                        // degrees per second
  pickable: true,
});
```

A body collides as sample circles: one for a circle, eight for a rounded box
(its corners and edge midpoints, shrunk by the corner radius). Samples meet
static colliders and the exact shape of other bodies. Contacts slower than
`bounceSpeed` (110 px/s) do not bounce. `layer` and `mask` bits filter pairs:
two objects touch when each one's layer is in the other's mask.

**A contact takes the smaller restitution and the mean friction of its two
sides.** Bodies default to restitution 0.3 and friction 0.4, colliders to
restitution 1 and friction 0.55, so against a collider the body's restitution
applies.

### Anchors

An anchor holds a body at rest with damped springs. **`to: "layout"` anchors it
to the layout centre of its first view**: flexbox places the rest position and
the springs set the motion toward it.

```ts
const letter = world.body({
  views: [slot],
  shape: { box: [26, 30], corner: 8 },
  anchor: {
    to: "layout",
    angle: -5,                                   // rest tilt, degrees
    spring: { stiffness: 190, damping: 13 },
    spin: { stiffness: 230, damping: 13 },
    airGravity: 790,                             // for hops
  },
});
```

A body created with a layout anchor and no `position` starts at its rest
position once layout has placed the view; `body.home` returns that position,
or `undefined` before the first layout.

Anchored bodies still take contact impulses, so a toy dropped on a letter
pushes it down and the letter springs back when the toy rolls off. `axes`
limits the springs to some of `x`, `y` and `angle`; a body anchored only on
`angle` is a free body that turns back to its rest angle. **`free: true` gates
the springs on the body being free**: not grabbed, and 0.15 s without floor
contact. Such a body turns upright in the air and rests at whatever angle it
lands.

### Jelly

Jelly is secondary motion the core adds to the pose. Every channel is a damped
spring:

| Channel | Drives | Excited by |
|---|---|---|
| `squash` | scale across (`1 + q·across`) and along (`1 − q·along`) the squash axis | `impact` (per px/s of velocity change), `dent` (sets the squash per px/s of impact speed), `land`, `kick`, `press` |
| `lean` | `skewX`, toward `−vx · gain` degrees | horizontal speed, `lean.impact` |
| `pulse` | uniform scale, toward the `press` target | `kick`, `press` |
| `stretch` | negative squash while airborne or in flight | vertical speed |

`jelly.minSpeed` leaves the jelly unchanged for contacts slower than it (px/s):
`impact`, `lean.impact` and `dent` apply only above it. `squash.axis: "body"`
squashes the body's own vertical axis (a letter sitting on its foot);
`"impact"` squashes along the last contact normal in world space (a ball that
splats against a wall). `pivot` moves the point that rotation and squash turn
about to `pivot` px below the centre, so a letter squashes onto its baseline
instead of its middle.

**The pose written to the views is `rotate · skewX · scale`, composed about the
pivot.** An impact-axis squash is a world-space deformation composed with the
rotation; the core decomposes the product into the same three props, which
reach every 2D linear map with a positive determinant.

### Commands

| Method | Effect |
|---|---|
| `impulse(vx, vy, spin?)`, `setVelocity(…)` | change a body's velocity |
| `teleport(x, y, angle?)` | move a body without sweeping; the angle stays unless given |
| `launch({ from, to?, duration, turn?, endOffset?, arrive?, grow?, endScale?, solid? })` | a kinematic ballistic flight that arrives `duration` s later moving down at `arrive` px/s; `to` defaults to the anchor. The flight passes through free bodies unless `solid`. Arrival emits `land` and hands an anchored body back to its springs |
| `hop(up, stretch?, spin?)` | leave the anchor line under `airGravity` and land back on it |
| `kick({ squash, lean, spin, pulse })` | add to the jelly and spin velocities |
| `press(squash, pulse?)` | hold jelly targets while a finger is down; `press(0)` releases |
| `grab(x, y, { surface, mode })`, `drag(x, y, surface)`, `release()` | `"tether"` pulls the grabbed point with a force-limited soft joint; `"carry"` moves the body with the pointer and throws it with the pointer's smoothed velocity |
| `settle(vxScale, spinScale)` | damp the next floor contact once |
| `setAnchor(x, y, angle?)`, `wake()` | rest at a world point from now on; start a body created `asleep` |

**Getters (`x`, `y`, `angle`, `vx`, `vy`,
`spin`, `speed`, `grounded`, `airborne`, `mode`, `home`) are synchronous
queries, one host crossing each**; read them at interaction edges, not every
frame.

## Colliders, zones and emitters

```ts
const pocketWall = world.collider({
  shape: { chain: outline, radius: 6 },          // open polyline, at most 32 points
  owner: { body: pocket, squash: 0.002, spin: 0.04, minSpeed: 240 },
});
const inside = world.zone({ shape: { chain: outline, closed: true } });
inside.onEnter((body) => swallow(body));
```

- **Colliders** are static rounded boxes, circles, thick polylines, or
  `{ node }`: a node's layout box, re-read every tick. A collider with an
  `owner` passes each impact faster than `owner.minSpeed` to that body's jelly
  as squash and spin, so a shelf or a pocket squashes and rocks when hit
  without moving.
- **`ghost: collider`** on a body ignores one collider until the body's bounds
  have left it, then emits `clear`. A toy spawned inside the pocket passes
  through its walls on the way out.
- **Zones** report a body's centre entering and leaving; destroying a body
  inside a zone reports `leave`.
- **Emitters** drive a pool of up to 64 image nodes as particles: `burst(x, y,
  count, { angle, spread, speed })` and `stream(rate, x, y, w, h)`. Each
  particle takes a texture from `textures` (up to 16), and the core writes its
  translate, rotate, scale and opacity, hiding the node with opacity 0 when the
  particle ends. With the `minOpacity` key a dead particle rests at that
  opacity and a live one never goes below it, and an `angle` key sets every
  particle's starting angle: a pool with `minOpacity`, the constant scale
  curve and no spin keeps one unturned image draw per node, so a presenter
  that diffs draw lists repaints the particles' boxes and never the whole
  screen. Destroying the emitter gives every pool node its own texture
  and styled pose back. Scale curves are `constant`, `pop` and `shrink`; alpha
  curves `constant`, `fade` and `twinkle`.

Handlers: `body.onLand`, `body.onHit` (contacts at or above `hitSpeed`, at most
one per 0.12 s), `body.onClear`, `zone.onEnter`, `zone.onLeave`, and the
world-wide `world.onHit`, `world.onLand` and `world.onOverflow`. Each returns
its unsubscribe function. `world.pick(x, y, surface, slop)` returns the topmost
pickable body under a surface point; bodies grabbed last are on top.

Options past a limit (views, pool, chain points, textures) throw when the
object is created.

## Tilt, holes and fast bodies

- **`tilt: true` on a world makes gravity follow the tilt input channel**:
  acceleration samples in g that the host program sends
  (`pocket_runtime_physics_input`, `Ui::physics_input`, or an `input` command
  on handle 0). The world maps the sensor axes with `tiltAxisX/Y/Z`, smooths
  the sample at `tiltSmoothing` (1/s), takes the part of gravity in the plane
  normal to the level pose, subtracts `tiltDeadzone` (g), scales by `tiltGain`
  (px/s² per g) and clamps to `tiltMax`. The `calibrate` command makes the
  current pose level; `tilt` switches it on and off. The `gravityX` and
  `gravityY` queries read the result.
- **A zone with `pull` accelerates a body whose centre is inside it toward its
  centre; with `sinkRadius` it captures a body that comes that close slower
  than `sinkSpeed`.** The captured body parks (no integration, no contacts)
  and the zone emits `sink` (a = zone, b = body, (x, y) the body, (nx, ny)
  the centre). A motion command such as `teleport` wakes it.
- **`maxTravel` on a world bounds how far a body moves in one substep**: a
  tick whose fastest awake body would move farther runs more substeps, at most
  16, so a fast small body meets a thin wall instead of passing it.

## Heights, nets and seeking

The 2.5D additions serve ball and throwing games seen through a baked
camera ([dioramas](/docs/diorama/#projected-layers)). Lengths are world
units: a game in metres sets gravity and speeds in metres.

- **A body created with `ballistic: 1` has a height above a ground plane at
  z = 0.** It keeps its 2D motion and adds the height of its centre
  (`altitude`, at least its radius), a vertical velocity `vz` and a
  `topspin` (degrees per second about the horizontal axis across its motion,
  positive when its top turns forward). Each substep vz falls by the world's
  `gravityZ` plus `magnus · topspin · |v|` (topspin in rad/s), and loses
  `linearDamping` like the horizontal velocity; topspin loses
  `topspinDamping` per second.
- **A body that comes down to its radius bounces.** vz returns
  `groundRestitution` of the impact speed. A friction impulse acts on the
  slip `|v| − topspin · r` of the bottom point, at most
  `groundFriction · (1 + restitution) · impact`, with the inertia of a thin
  shell (I = 2/3 m r²): it slows the body and spins it up, so a topspin ball
  keeps more of its speed and a backspin ball checks. A rebound that would
  rise less than **5 % of the radius** ends the bouncing: the body rolls at
  z = r and loses `groundDamping` of its speed per second until a `loft`.
- **`bounce`** reports the touchdown: a = body, (x, y) the point where it
  touched, interpolated inside the substep, (nx, ny) the horizontal velocity
  after the bounce, speed = the vertical impact speed, and b = the zone of
  highest `landing` priority that contains the point (0 = none). Landing
  zones make line calls native: a court's halves at priority 1 and its
  service boxes at 2 report a box where they overlap.
- **A collider with a `top` is a wall of that height for ballistic
  bodies.** A body whose bottom is above the top passes over it. A body
  whose centre is above the top but whose bottom is below it grazes the top
  once: it keeps `cordKeep` of its horizontal speed, the lost share lifts it
  (`vz` gains 0.3 of the lost speed), it passes over, and the collider
  reports `graze` (a = body, b = collider, nx = the height, speed = the
  horizontal speed before). A lower body meets the collider in 2D and
  reports `hit` as usual: a net stops it. Body pairs do not compare heights.
- **`loft (z, vz, topspin)`** sets the height state (NaN keeps a value) and
  wakes the body; **`park`** stops any body where it is, velocities and
  height state cleared, until a motion command; `teleport` clears vz and
  topspin and keeps the height. The `altitude`, `vz` and `topspin` queries
  read the state; `Physics::body_height` gives it to a wrapping engine.
- **A body with `seekSpeed` moves itself to the target of its last `seek
  (x, y)` command.** Each substep it wants the velocity toward the target at
  min(seekSpeed, √(2 · seekAccel · d), d / h) for a distance d and substep
  h, and its velocity moves toward that by at most `seekAccel · h`, so it
  arrives at rest without overshoot. The target moves by the world's
  gravity times (`seekTiltX`, `seekTiltY`) and is clamped to
  `seekMinX`..`seekMaxX`, `seekMinY`..`seekMaxY`: with tilt gravity,
  tilting the device shifts where the body stands without a guest call.
  `seek` with NaN x brakes it to rest.

## Drives, kicks, layers and nudges

These parts make a pinball table; each is a key or command any world can use.

- **A body with `drive` is a kinematic part moved toward a target, not by
  forces**: `turn` rotates it about its position between `driveRest` and
  `driveActive` degrees, `slide` moves it along `driveAngle` between
  `driveRest` and `driveActive` px. It is at the active end while one of its
  `driveButtons` bits is held in the **`buttons` input channel** or the
  `drive` command holds it, and returns to rest otherwise; `bind` changes
  the bits. Each substep the position moves at `driveStiffness` × distance,
  capped by `driveSpeed` toward the active end and `driveReturn` toward
  rest (stiffness 0: always at the cap), and never past the target.
- **The runtime sends the held buttons before every frame's ticks**
  (`Runtime::advance`, both guest and AOT builds; the simulator does the
  same), so a flipper bound to a key moves in the frame the key is read,
  with no guest call. A guest that wants a part under its own control sends
  `drive` commands instead.
- **A driven body hands its contact-point velocity to what it meets**: a
  contact reads v + ω × (point − position) for a driven body, and the body
  is immovable (no mass). `shapeX`/`shapeY` place the shape off the point it
  turns about (a flipper's capsule beside its pivot). A circle meets a driven
  body's exact shape, not its sample circles.
- **A turning drive counts toward `maxTravel`** with the sweep of its
  farthest point (drive speed × reach): a flipper swinging at 1500 °/s with a
  52 px reach splits a 60 Hz tick into 6 substeps, so a ball cannot pass
  through it.
- Edges of a drive's input emit **`drive`** (speed 1) and **`release`**
  (speed = the share of the stroke reached, a plunger's pull).
- **A collider with `kick` adds that velocity along the contact normal** to a
  body meeting it at `kickSpeed` or faster, at most once per `kickCooldown`,
  and emits **`kick`** (a = collider, b = body, (x, y) contact, (nx, ny)
  normal, speed = approach speed): bumpers, slingshots and targets.
- **A zone with `toLayer`/`toMask` gives a body whose centre is inside it
  that collision layer and mask**, checked every substep: a ramp's entrance
  moves the ball to the ramp's colliders and its exit back. The `layer`
  command sets them from a model; the `layer` query reads them.
- **A world with `nudge` turns jolts of the tilt channel into impulses**: the
  latest sample minus a slow average (`nudgeSmoothing`, 1/s), in the board
  plane, past `nudgeThreshold` g and at most once per `nudgeCooldown`, gives
  every awake body with mass −`nudge` × jolt px/s and emits **`nudge`**
  (a = world, (nx, ny) the impulse direction, speed = jolt in g). Nudges work
  with or without tilt gravity.

## Contract index

`contracts/spec/physics.ts` holds the numbers; the framework's
`@pocketjs/framework/physics` and the diorama helpers write them by name.
Keys past the base set, grouped by the object that reads them:

| Object | Keys |
|---|---|
| World | `maxTravel`, `tilt`, `tiltGain`, `tiltDeadzone`, `tiltSmoothing`, `tiltMax`, `tiltAxisX/Y/Z`, `gravityZ`, `nudge`, `nudgeThreshold`, `nudgeCooldown`, `nudgeSmoothing` |
| Body | `ballistic`, `altitude`, `vz`, `groundRestitution`, `groundFriction`, `groundDamping`, `topspin`, `magnus`, `topspinDamping`, `seekSpeed`, `seekAccel`, `seekTiltX/Y`, `seekMinX`, `seekMaxX`, `seekMinY`, `seekMaxY`, `drive`, `driveButtons`, `driveRest`, `driveActive`, `driveSpeed`, `driveReturn`, `driveStiffness`, `driveAngle`, `shapeX`, `shapeY` |
| Collider | `ownerSpeed`, `top`, `cordKeep`, `kick`, `kickSpeed`, `kickCooldown` |
| Zone | `pull`, `sinkRadius`, `sinkSpeed`, `landing`, `toLayer`, `toMask` |
| Emitter | `minOpacity` (and `angle` as the starting angle) |

| Table | Entries |
|---|---|
| Commands | `impulse`, `velocity`, `teleport`, `launch`, `hop`, `kick`, `grab`, `drag`, `release`, `press`, `settle`, `gravity`, `burst`, `stream`, `anchor`, `wake`, `listen`, `calibrate`, `tilt`, `input`, `tape`, `loft`, `park`, `seek`, `drive`, `bind`, `layer` |
| Events | `land`, `hit`, `enter`, `leave`, `clear`, `overflow`, `sink`, `bounce`, `graze`, `kick`, `drive`, `release`, `nudge` |
| Queries | `pick`, `x`, `y`, `angle`, `vx`, `vy`, `spin`, `speed`, `grounded`, `airborne`, `mode`, `particles`, `anchorX`, `anchorY`, `gravityX`, `gravityY`, `altitude`, `vz`, `topspin`, `layer` |
| Input channels | `tilt` (three values, g), `buttons` (the host's button bits) |

**Tables are append-only, and code names the generated constants, not the
numbers.**

## Fixed behaviour

These constants are part of the contract, not parameters:

| Behaviour | Value |
|---|---|
| Contact passes per substep | 3 |
| Penetration corrected per contact | 70% body–body, 100% body–collider |
| `hit` cooldown per body | 0.12 s |
| `launch` grow | over the first 0.2 s, overshoot 1.9; flight stretch at 40% of `stretch.gain` |
| `launch` arrival on an anchor | keeps 10% of the horizontal speed, 30% of `arrive` downward and 12% of the spin; jelly lands at 85% of `arrive`, the speed `land` reports |
| Hop landing rebound | 8% |
| Carried body released onto its anchor | lands within 5% of its size, faster than 60% of its size per second |
| `tether` | grab point at 75% of the offset from the centre, 28.8 /s error gain, limit 40000·strength px/s², spin damping 4.3 /s |
| `carry` pointer smoothing | 41.6 /s |
| Impact caps | squash kick 5.5 per contact, lean kick 172 °/s, dents below 0.035 ignored |
| `anchor.free` grace | 0.15 s without floor contact |
| Ballistic roll | a rebound under 5 % of the radius ends the bouncing |
| Ballistic bounce inertia | thin shell, I = 2/3 m r² |
| Graze lift | vz gains 0.3 of the horizontal speed the graze takes |

## The 3DS Pocket Nexus scene

`apps/nexus` is the pocket.nexus homepage on the 3DS, built from these
primitives. The letters are anchored jelly bodies whose homes are flexbox
slots on the top screen, with a second view on the bottom screen for the part
of their flight below the hinge. The pocket is an immovable jelly body
anchored to its layout box that owns its outline collider, and a zone inside
it swallows toys the stylus has touched. `apps/nexus/gen-art.ts` bakes the
homepage's canvas art into the sprites.

```sh
bun apps/nexus/gen-art.ts      # re-bake the sprites (headless Chrome)
bun tools/pocket.ts compile --config apps/nexus/pocket.host.config.ts \
  --project-root . --output .pocket-build/nexus.pkb
```

## The touch Pocket Nexus scene

`apps/nexus-touch` is the same homepage on one portrait touch screen, built
as a standalone app for the iPod touch 4 (320×480) and the Nokia E7 (360×640). Both scenes build their letters,
pocket, shelf, emitters and toys from `apps/nexus/homepage.ts` and
`apps/nexus/toys.ts`, and supply their own geometry and input. **The touch
bake (`apps/nexus-touch/gen-art.ts`) opens the homepage document at 320×480
with its top bar and button hidden, so the page's own `layout()` places the
wordmark, the lede and the hint; it measures that layout and captures the
page's text and sky at device scale 2.** The same bake opens the document at
360×640 for the E7 and captures it at scale 1 into `apps/nexus-touch/e7/`;
`touchScene(w, h, fs)` in `scene.ts` derives the floor, the pocket and every
sprite side from the screen size, so one `app.tsx` places both layouts. Beyond
the 3DS scene it carries the
homepage's letter handling:

- **A tapped letter hops** (`hop`) and may answer in a speech bubble.
- **A dragged letter is carried** (`grab` with `mode: "carry"`) and springs
  home when released.
- **A letter dropped over the pocket's mouth is swallowed**: a `launch` into
  the mouth, a `setAnchor` below the screen while the pocket chews, and a
  `launch` from the mouth back to its slot. A second view of each letter,
  drawn behind the pocket's front, shows it inside the pocket.

Per-frame JS moves the O's eyes and the pocket's pupils toward the finger,
from positions the input already reports and from the spill's launch
parabolas. It reads one pose per frame for each speech bubble riding a toy,
at most two, which it keeps upright and on screen.

The maintained demo lives in `apps/nexus-touch`. **The iPod touch and Symbian
programs use the host contracts and native recipes in this repository.**
Compile the demo against the selected program's host config, then
pass its bundle (`.pkb`) to the native build. Artwork can be regenerated
with `bun apps/nexus-touch/gen-art.ts`.
