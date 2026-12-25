# Worker resources

**A worker has its own QuickJS runtime and owner task.** The UI continues to
receive frames. Resource completions, received bytes, channel records and timer
deadlines wake the worker. The owner waits on a notification or the next deadline
when there is no work. **An `app.worker` declaration needs `runtime.worker`
and the capability of each node kind**; the build resolver refuses it with
`capability.unavailable` when the target's host contract lacks one.

## Application entry

The `worker` field of the application's `app` section declares the worker
entry and its node names. Its entry is relative to the config file, as
`app.entry` is; the plan records both relative to the project root.

```ts
// apps/sensors/pocket.host.config.ts
app: {
  entry: "main.tsx",
  framework: "solid",
  viewport: { logical: [320, 240], presentation: "native" },
  worker: {
    entry: "worker.ts",
    nodes: [{ name: "i2c0", kind: "i2c" }],
    channels: [{
      name: "rtc",
      kind: "snapshot",
      direction: "worker-to-ui",
      recordBytes: 7,
      capacity: 1,
    }],
  },
}
```

The resource table in `contracts/spec/worker.ts` names the capability each
node kind implies: `io.i2c`, `io.uart`, `net.http` and `net.mqtt`. The
application does not list them in `features`; the plan records them as `true`.
**Node and channel counts are host facts**: a host contract's `worker.nodes` table
bounds each kind, and the worker protocol bounds a worker to **8** nodes and
**8** channels.
**Channel sizes are host facts**: every host holds records of **1024 bytes** in
rings of **8**; a host contract's `worker.channels` states a larger channel, up
to **64 KiB** records and rings of **256**. A size the application states must fit
the target's (`worker.channelSize`); `"host"` takes the target's. The plan
records numbers, the core allocates each channel at its declared size, and the
UI bridge mirrors that many records of that many bytes each frame. A
UI-to-worker record arrives as one fact, so a host whose records exceed its
realm's per-turn bytes (`max_bytes`, 8192 by default) raises them; the Linux
worker (`platforms/linux/worker`) takes 64 KiB a turn.
**HTTP and MQTT exist only as worker resources**: no UI realm has a network
module.
The resolver refuses a worker on a host without the worker runtime; a worker
that is off on some hosts, with a UI fallback ownership table, is not
implemented.

`tools/build.ts` emits a minified `<output>.worker.js` to reduce embedded parser
memory. It is a classic script with no runtime imports, exports or outer
function wrapper. The worker owns its global namespace; omitting the wrapper
avoids a retained whole-bundle function source copy in QuickJS.
**Package section 8 contains the NUL-terminated worker bundle.** The host
evaluates this section in the worker runtime. **The scheduler module
`@pocketjs/framework/worker` evaluates before the entry**: it declares the
application's channels to the host and installs the turn entry the host calls.
The application entry exports nothing. Its top-level code opens resources and
starts async functions; the first `await` returns control to the host.
**Each bundle carries its execution domain as the compile-time constant
`__POCKET_DOMAIN__`**: `"ui"` from `tools/build.ts`, `"worker"` from
`tools/build-worker.ts`. The registry in `framework/compiler/subpaths.ts` lists
the domains that resolve each `@pocketjs/framework` subpath: `worker`, `io` and
`io/i2c` resolve in the worker domain, `fs` in both, every other subpath in the
UI domain. The UI compiler rejects a worker subpath, the worker bundler rejects
a UI subpath and the UI frameworks, and `pocket check` maps each entry's imports
with the same table. The host's worker mount determines whether `fs` is
available.

```ts
import { io } from "@pocketjs/framework/io";
import { bytes, read } from "@pocketjs/framework/io/i2c";

const rtc = io.i2c("i2c0").open({ address: 0x32 });
const output = io.channel("rtc");

async function main(): Promise<void> {
  for await (const _ of io.timer(1_000_000)) {
    try {
      output.publish(await rtc.run([read(0x10, [bytes(7)])]));
    } catch (error) {
      console.log(`RTC read failed: ${error}`);
    }
  }
}
main();
```

The example transports raw RTC registers. Device drivers must validate voltage
loss, oscillator state and BCD fields before publishing a date. The Tab5
RX8130CE and BMI270 drivers in pocket-nexus/pocket-shell
(`devices/m5stack/apps/tab5-demo/drivers/`) perform device validation and unit
conversion in TypeScript.

## Resource protocol

`io.i2c(name).open(...)`, `io.uart(name).open(...)`,
`io.http(name).open(...)` and `io.mqtt(name).open(...)` create host-owned
resources. The board host validates
the node and device ownership. Open rejects an unavailable resource; readiness
arrives as a stream fact.

**`submit` reserves a request slot and result capacity before accepting work.**
It returns a positive request ID, or `-1` when no operation was accepted.
`settle(id)` from `@pocketjs/framework/worker` resolves with the completion
record in the turn that carries it: the terminal status and a retained copy of
the result. A completion that arrives before the call waits for it. `settle`
resolves whatever the status, so a caller inspects `cancelled` and `unknown`
outcomes. `I2CDevice.run(script)` combines submit and settle and resolves with
the result bytes; **it rejects with a `ResourceError` carrying the status and
request when the host accepts nothing or the transaction ends with a status
other than ok.** An executing request cancelled without proof of rollback
completes with `ResourceStatus.unknown`; a request cancelled before execution
completes with `ResourceStatus.cancelled`. Late native completion releases
storage without delivering a second terminal.

```ts
const request = rtc.submit(script);
const outcome = await Promise.race([settle(request), sleep(2_000_000)]);
if (!outcome) {
  rtc.cancel(request);
  const late = await settle(request); // cancelled, unknown or ok
}
```

I2C scripts contain ordered steps from `@pocketjs/framework/io/i2c`:
`read(register, layout)` writes the register byte and reads after a repeated
start, `write(register, ...bytes)` writes the register byte followed by the
bytes, and `receive(layout)` reads with no register phase (START, the address
with the read bit, the bytes). The register byte of a write is the first byte
on the wire, so `write(0x24, 0x00)` sends the 16-bit command `0x2400`;
devices that answer such a command on a bare read, such as the SHT3x and the
RCWL-9620, need `receive`. The native executor owns the entire transaction,
including repeated starts. Read results concatenate in script order. A host
rejects a step op it does not implement with `invalid`. Field encodings
declare byte widths and endianness. The default
transaction timeout is 100 ms, with a per-submit override. The v1 descriptor
supports 8-bit register addresses and 7-bit device addresses. Results are
bytes; applications select the scalar readers and offsets through `DataView`.
Layout-derived typed result accessors are not generated. `I2CDevice.probe()`
submits opcode 2, an address-only transaction with no register byte whose
payload is the timeout as two little-endian bytes; it resolves `true` when the
device acknowledges its address, the check an I2C scan makes.

**`observe()` on a resource is an async iterable of its stream facts**: ready,
headers, data, end, gap, error, credit and closed, in arrival order, each a
retained copy with status, offset and bytes. One loop reads a stream at a
time. A record that arrives while no loop reads the stream expires with its
turn, like the host view it was copied from. A record that arrives while the
loop is between reads is buffered; **a loop that falls 64 records behind
faults the realm**, because the host holds eight event slots and a reader that
far behind has stopped. The stream ends when the resource closes.

UART `write(bytes)` returns the accepted byte count or a negative status. The
host copies accepted bytes before returning. **Accepted bytes represent buffer
capacity, not transmission completion.** RX facts include byte offsets. A gap
fact carries the discontinuity offset and loss count; an unknown loss count
requires parser resynchronization or reopening the stream. Flow control
requires the corresponding host pins.

HTTP `open({url, method, headers, body, timeoutMs, maxBytes})` creates a request;
`submit()` starts it. The descriptor and UTF-8 request body fit within 1024
bytes. Facts deliver headers, body blocks and an end record with the final
offset through `observe()`; the completion settles the request id. A provider
streams the body under byte credits and does not allocate a complete response
body. The CardputerZero provider in Pocket Hub reaches
loopback addresses and the companion's control API; each request runs on its own
thread and queues its facts, which the owner task emits when it waits or
finishes a turn. Worker JS execution has an independent task. Cancellation can report an
unknown request outcome before native access ends. The stream's end fact remains
the boundary of the retained prefix; a consumer that needs that prefix reads to
the end fact before closing the resource. The worker of Pocket Hub's
CardputerZero screen closes the resource from the completion, which ends the
stream loop whether or not an end fact arrived.

`close()` stops admission and ends the resource's stream. Native drivers stop
production and acknowledge the end of native buffer access before storage is
freed. Worker shutdown stops resources before destroying QuickJS. A driver that
remains busy retains its storage.

## MQTT

`io.mqtt(name).open(options)` opens one **MQTT 3.1.1 or 5.0 session** with one
broker (kind 4, capability `net.mqtt`). The byte layouts are in
`contracts/spec/mqtt.ts`; `@pocketjs/framework/io/mqtt` holds their encoders
and decoders. The open descriptor (at most **1024 bytes**) carries the URL
(`mqtt://`, `mqtts://`, `ws://`, `wss://`), client identifier, credentials,
keepalive, clean start, will, reconnect delay, network timeout, the largest
incoming payload and the MQTT 5 connect properties. TLS material (CA, client
certificate, client key; **at most 16 KiB each**) does not fit the descriptor:
the descriptor states the byte counts and the SDK writes the bytes with
`write()` right after open; the host connects once they arrived. Without a CA
the host verifies the broker against its certificate bundle.

The host keeps the session connected. Each CONNACK arrives as a `headers` fact
(session present, protocol, the broker's MQTT 5 limits and properties); each
dropped connection or failed attempt as an `error` fact `code: message`; the
session reconnects after `reconnectMs` until a refusal that a retry cannot
change (bad credentials, not authorized, banned and the other non-transient
CONNACK codes) or a session opened with `reconnectMs: 0` ends it with an `end`
fact. An incoming PUBLISH is one **message record** (flags, topic, MQTT 5
properties, payload) carried by `data` facts of at most 1024 bytes whose
offsets count record bytes. A message larger than `maxMessageBytes` (at most
**256 KiB**), or one the worker does not take within **2 s** while its event
slots are full, is dropped and counted by a `gap` fact. Under MQTT 5 the
session announces a maximum packet size that carries a `maxMessageBytes`
payload unless `maximumPacketSize` sets one; the broker withholds larger
messages, and no gap counts them.

Requests are submit opcodes: **1** PUBLISH, **2** SUBSCRIBE, **3**
UNSUBSCRIBE (at most **8** filters each), **4** the DISCONNECT the host sends
at close (MQTT 5 reason code, session expiry, user properties). A publish
settles when the broker acknowledged it (QoS 1 and 2) or the host wrote it
(QoS 0), with the PUBACK or PUBCOMP reason code; a payload that does not fit
the 1024-byte request is written to the session's staging buffer first (at
most **256 KiB**, one staged payload at a time). A subscribe settles with the
SUBACK codes. QoS 0 publishes, subscribes and unsubscribes fail with
`unavailable` while the session is disconnected; QoS 1 and 2 publishes wait in
the host's outbox for the next connection and fail when they expire there.

```ts
import { io } from "@pocketjs/framework/io";
import { utf8Text } from "@pocketjs/framework/io/mqtt";

const client = io.mqtt("mqtt").open({ url: "mqtts://broker.example:8883", username: "tab5", password: "secret" });
for await (const event of client.events()) {
  if (event.type === "connected" && !event.sessionPresent) await client.subscribe({ filter: "home/+/temperature", qos: 1 });
  else if (event.type === "message") console.log(`${event.topic} ${utf8Text(event.payload)}`);
}
```

`MqttClient` reads its stream itself from open, joins message records and
queues the events for `events()` (at most **64 events** and **256 KiB** of
queued messages; a message beyond either bound is dropped and counted in a
`lost` event), so a loop that awaits a subscribe or a publish loses no stream
records. `disconnect(options)` sets the DISCONNECT and closes the resource.

## Turns and the scheduler

**A turn is one iteration of the runner loop.** The owner task waits for a
wake or the next deadline, observes the facts that arrived, calls the turn
entry once with all of them, executes the pending Promise jobs, and computes
the next deadline. `TurnContext` carries the session generation, the turn
sequence and the monotonic microseconds latched when the turn began; a host
can add a read-only UTC clock identity. `nowMicros()` and `wallClock()` from
`@pocketjs/framework/worker` expose these values; both are absent during
bootstrap, and the UI `clock` module keeps the frame clock. The latch exists
for replay: one timestamp per turn is the clock's whole contribution to the
tape. A measurement that needs the moment of a native event belongs in the
fact that reports it.

**Every Promise in the realm settles inside a turn, in fact order.** The
scheduler resolves completions, timer deadlines and stream reads from the
turn's facts and latched time; the host executes no JS between turns, so no
Promise settles there. Continuations run after the turn entry returns, in the
same iteration. **The host executes at most 64 Promise jobs per iteration**; a
longer chain continues in the next iteration, after that iteration's turn
entry and ahead of the jobs it queues. The bound is a count, never a time, so
a replay splits a chain at the same place. A record handed to a continuation
is a retained copy; nothing a continuation holds expires.

`sleep(micros)` resolves in the turn whose latched time reaches the deadline.
`io.timer(periodMicros)` is an async iterable of ticks; each tick carries its
planned deadline and the periods that passed unobserved before it, and the
deadline advances by whole periods, so the schedule does not drift with turn
latency. A tick that arrives while the loop is between reads folds into the
next tick's `missed` count. The scheduler maps every deadline onto one host
timer; the count of sleeps and timers is not limited. A deadline registered
during bootstrap counts from the first turn's latched time.

**There is no execution time limit.** A turn or continuation runs until it
returns; a missed deadline is information in the next tick, not a fault. A
turn that never returns holds the domain until the host stops the runner,
whose stop interrupts the execution in progress. The domain faults on an
uncaught exception in the turn entry, an unhandled Promise rejection once the
job queue drains, a stream reader 64 records behind, or heap and stack
exhaustion; the runner then holds the core until stop so the UI bridge can
detach, and reports the cause through `pocket_worker_runner_error`.

Channels take IDs in the order the application lists them. Snapshot channels retain the newest
record; rings reject a publish when full. The v1 host copies channel records
under a lock, which prevents writes during a reader's copy. Channels have one
direction and a maximum record length; `recordBytes` and `capacity` on a
channel object read the sizes the plan resolved. The worker side is
`io.channel(name)`: `publish(bytes)` toward the UI, `observe()` for each
arriving inbound record and `snapshot()` for the retained newest inbound
snapshot, which persists across turns until the generation changes. UI
consumers call `worker.channel(name).observe()` from
`@pocketjs/framework/worker/channels` on the mirror latched at frame entry.
UI views expire at the next frame.

## Limits and implementation status

The core reserves **8 resource slots, 8 request slots, 8 event slots, 8 timers
and 8 channels**. Each descriptor, result or event carries at most **1024
bytes**; a channel's storage is allocated at its declared size. Terminal state has reserved storage outside the data event queue.
Node pins, allowed device addresses, UART flow-control wiring, task priority
and heap limits belong to the host firmware. **A platform can give the realm a
CPU share** (`quota_micros` per `window_micros` in
`pocket_worker_quickjs_config`); the default is none. The share exists for a
host whose worker task outranks the UI task on the same core, where the
scheduler would give the UI no time.

This implementation provides local worker tasks, one-shot I2C scripts, UART
streams, streaming HTTP, the MQTT resource contract and SDK, snapshot/ring
channels, timer ticks and resource shutdown that waits for native access to
end. No host in this repository implements an `mqtt` node;
pocket-nexus/pocket-shell provides one on ESP-IDF
(`devices/m5stack/platforms/esp-idf/pocket_mqtt_esp`). The PRD's triggered sample
executor, GPIO edges, command channels, remote worker replacement for
`offload`, complete domain tape, TCP/UDP, generated board-node accessor
types and UI fallback ownership tables remain unimplemented. UI-only hosts keep
their offload module; HTTP is the worker's `io.http` resource. The Linux
worker (`platforms/linux/worker`) hands it to
the program's exchange: loopback servers in Pocket Hub's CardputerZero program,
the daemon on Omarchy Pocket. The product hosts in pocket-nexus/pocket-shell
(Nintendo 3DS, M5Stack Tab5) route it over Pocket Link or fetch it with the
device's own HTTP.

QuickJS facts and SDK records allocate objects during a turn. The current
runner disables threshold-triggered GC and runs GC while idle; it does not
provide an allocation-free hot path or a measured 1 ms control-loop guarantee.
A host that admits `data.fs` in the worker domain supplies its `fs`
implementation through the worker mount callback, mounts the filesystem in
the worker and removes the UI mount.

## Validation

```sh
bun test tests/worker.test.ts tests/worker-mqtt.test.ts tests/worker-native.test.ts
sh engine/worker/tests/run.sh /path/to/quickjs-ng
bun tools/packaging/esp-idf/contracts.ts --check
```

The native suite exercises cancellation races, terminal reservation, bounded
channels and producer/consumer interleavings. QuickJS tests cover realm
isolation, event turns, the optional CPU share, the job bound and the
interrupt. The Tab5 firmware and device validation commands live in
pocket-nexus/pocket-shell (`devices/m5stack`, `docs/WORKER.md`); host tests and
successful cross builds are distinct from physical device results.
