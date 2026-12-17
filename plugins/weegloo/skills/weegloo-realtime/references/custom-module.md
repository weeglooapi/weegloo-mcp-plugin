# Custom handlers — your own WebAssembly `RealtimeModule`

Read this **only when** a namespace needs what `ChatRoom`, `Relay` and `OpenWorld` cannot give: the server checking
each move, one authoritative game state per tick, a result that counts, sending to some members only,
kicking, moving players between channels, or events out to a Script. It assumes the spine
(`SKILL.md`) — namespaces, the client SDK, plan caps and how bytes are counted are there, not here.

## First — the SDK

A handler is a Rust crate built on **`weegloo-realtime-handler`**, compiled for
`wasm32-unknown-unknown`. It is on crates.io (`https://crates.io/crates/weegloo-realtime-handler`);
its full API — including the calls this page leaves out — is on
`https://docs.rs/weegloo-realtime-handler`. Build on it: the engine's binary interface underneath is
not a public contract, so never hand-write it, and do not fake the server's rules with `Relay`.

## What a handler sees and does

One instance runs per channel and keeps its state in memory between events. Everything in and out is
MessagePack bytes — decode and encode with the `rmpv` crate.

| Event (`Handler`) | When |
|---|---|
| `init(channel, config, …)` | the channel starts; `config` is the namespace's `handler.config` |
| `join_attempt(presence, data)` → `JoinDecision` | someone subscribes (`data` = their subscribe `data`). `Accept(bytes)`: the bytes are their `state`. `Reject(reason)`: `unsubscribed` `403` with that reason |
| `join` / `leave(presences, reason)` | members came or went — `presence.user_id`, `client_id`, `hidden` |
| `message(message)` | `Immediate` mode, each message. **`message.sender.user_id` is verified** — the one identity a client cannot fake |
| `tick(n, messages)` | `Tick` mode: `tickRate` times a second while anyone is in the channel, with every message since the last tick — or none (*The `Tick` clock*) |
| `signal(source, data)` | another channel of the same Realtime sent it with `send_to` |
| `terminate(grace_ms)` | the node is going down |
| `save` / `restore` (`State`) | the state as bytes: the engine saves it while the channel runs and when it stops, keeps it 24 hours, and restores it when the channel moves to another node or opens again — a channel name reused within a day gets its last state back |

| Output (`Dispatcher`) | Does |
|---|---|
| `broadcast` · `broadcast_to(user_ids, …)` · `broadcast_except(user_ids, …)` | to the channel, to these users only, or to all but them |
| `broadcast_for(message, …)` (and `_to_for`, `_except_for`) | the same, marked as that message's result — what `send(…, { waitForResult: true })` waits for |
| `reply(data)` | to the sender only, ≤ 128 KiB — the client's `send()` resolves with it as `reply` |
| `kick(user_id, reason)` | out of the channel (`unsubscribed` `2000`); reason ≤ 128 bytes |
| `subscribe` / `unsubscribe(user_ids, channel)` | puts users into, or takes them out of, another channel — the client gets `serverSubscribed` |
| `send_to(channel, data)` | a signal to another channel's handler |
| `outbound(name, data)` | an event to the namespace's `outbound.script` (last section) |
| `save_snapshot()` | save the state soon instead of at the next periodic snapshot |

Nothing reaches outside the module — no network, files, system clock or system randomness.
`host::now_ms()` (the event's time) and `host::random_u64()` (seeded per event) stand in for the last
two.

## The `Tick` clock

In `Tick` mode the engine keeps the time; clients never drive it.

- **`tick` runs whether or not anything was sent** — `messages` is then empty — from the first join
  until the last member leaves; an empty channel does not tick. Countdowns, NPC moves, physics and
  round ends go in `tick`, never in a client timer that sends "tick" messages.
- **Measure time with `host::now_ms()`, never with `n`.** Ticks the channel falls behind on are
  skipped, not made up, so counting ticks drifts; and `now_ms()` can repeat or step back (a move to
  another node, a clock adjustment) — clamp the elapsed time at 0.
- **A tick that changed nothing sends nothing** — the example below returns early. Broadcasting on
  every tick sends tickRate messages a second to every member even while nobody moves.
- `join`, `leave` and `signal` arrive at once, between ticks. A `reply` from `tick` is dropped — answer
  one sender with `broadcast_to_for`, which is what `waitForResult` waits for.
- A tick takes at most 1,000 messages and 384 KiB. Past that, and while ticks run late (over the
  budget below, or paused after failing), sends are answered `BUSY` and the SDK retries.

## The crate

```toml
# Cargo.toml
[package]
name = "arena"
version = "0.1.0"
edition = "2024"

[lib]
crate-type = ["cdylib"]

[dependencies]
weegloo-realtime-handler = "1"
rmpv = "1"

[profile.release]
opt-level = 3
lto = true
codegen-units = 1
panic = "abort"
strip = true
```

```toml
# .cargo/config.toml — the engine reserves the declared memory maximum for every channel running the
# handler, so declare what it needs (2 MiB here), start with all of it, and use a 64 KiB stack
[target.wasm32-unknown-unknown]
rustflags = ["-C", "link-arg=--max-memory=2097152", "-C", "link-arg=--initial-memory=2097152", "-C", "link-arg=-zstack-size=65536"]
```

```bash
rustup target add wasm32-unknown-unknown
cargo build --release --target wasm32-unknown-unknown
# → target/wasm32-unknown-unknown/release/arena.wasm
```

Initial memory equals the maximum on purpose: growing memory is charged for the whole memory after it,
so growing in small steps eats the per-event budget.

Test before uploading: `cargo test` with the crate's `testing::Simulator` passes each event in as the
engine does and fails it as the engine would — a panic, or output past the caps in *What the engine
refuses*. Write the tests in a `#[cfg(test)]` module of `src/lib.rs` (a `cdylib` cannot be linked from
`tests/`); the handler runs natively there, so instructions and memory go unchecked.

## Example — server-checked movement

A client sends the point it wants to reach, `{ x, y }`; the handler moves that player at most `maxStep`
toward it and sends everyone every position, keyed by client id. In `Tick` mode one broadcast answers
the whole tick.

```rust
// src/lib.rs
use std::collections::BTreeMap;

use weegloo_realtime_handler::{Dispatcher, Handler, JoinDecision, LeaveReason, Message, Presence, State};
use rmpv::Value;

pub struct Arena {
    max_step: f64,
    positions: BTreeMap<String, (f64, f64)>, // client id → position
}

fn decode(bytes: &[u8]) -> Option<Value> {
    rmpv::decode::read_value(&mut &bytes[..]).ok()
}

fn encode(value: &Value) -> Vec<u8> {
    let mut bytes = Vec::new();
    let _ = rmpv::encode::write_value(&mut bytes, value);
    bytes
}

/// A finite number under `key` of a MessagePack map. Anything else is ignored, never trusted.
fn number(map: &Value, key: &str) -> Option<f64> {
    let (_, value) = map.as_map()?.iter().find(|(k, _)| k.as_str() == Some(key))?;
    value.as_f64().filter(|n| n.is_finite())
}

impl Arena {
    fn new(config: &[u8]) -> Self {
        let max_step = decode(config).and_then(|c| number(&c, "maxStep")).unwrap_or(1.0);
        Arena { max_step, positions: BTreeMap::new() }
    }

    fn snapshot(&self) -> Vec<u8> {
        let entries = self
            .positions
            .iter()
            .map(|(id, (x, y))| (Value::from(id.as_str()), Value::from(vec![Value::from(*x), Value::from(*y)])))
            .collect();
        encode(&Value::Map(entries))
    }

    /// Moves the sender toward the point it asked for, no further than `max_step`.
    fn step(&mut self, message: &Message) {
        let Some(target) = decode(&message.data) else { return };
        let (Some(tx), Some(ty)) = (number(&target, "x"), number(&target, "y")) else { return };
        let Some((x, y)) = self.positions.get_mut(&message.sender.client_id) else { return };
        let (dx, dy) = (tx - *x, ty - *y);
        let distance = (dx * dx + dy * dy).sqrt();
        let scale = if distance > self.max_step { self.max_step / distance } else { 1.0 };
        *x += dx * scale;
        *y += dy * scale;
    }
}

impl Handler for Arena {
    fn init(_channel: &str, config: &[u8], _dispatcher: &mut Dispatcher) -> Self {
        Arena::new(config)
    }

    /// `Accept`'s data is the joiner's `state`; `Reject(reason)` refuses the join.
    fn join_attempt(&mut self, _presence: &Presence, _data: &[u8]) -> JoinDecision {
        JoinDecision::Accept(self.snapshot())
    }

    fn join(&mut self, presences: &[Presence], dispatcher: &mut Dispatcher) {
        for presence in presences {
            self.positions.insert(presence.client_id.clone(), (0.0, 0.0));
        }
        dispatcher.broadcast(&self.snapshot());
    }

    fn leave(&mut self, presences: &[Presence], _reason: LeaveReason, dispatcher: &mut Dispatcher) {
        for presence in presences {
            self.positions.remove(&presence.client_id);
        }
        dispatcher.broadcast(&self.snapshot());
    }

    /// `Immediate` mode: one message at a time.
    fn message(&mut self, message: &Message, dispatcher: &mut Dispatcher) {
        self.step(message);
        dispatcher.broadcast(&self.snapshot());
    }

    /// `Tick` mode: every message since the last tick, answered by ONE broadcast.
    fn tick(&mut self, _tick: u64, messages: &[Message], dispatcher: &mut Dispatcher) {
        if messages.is_empty() {
            return;
        }
        for message in messages {
            self.step(message);
        }
        dispatcher.broadcast(&self.snapshot());
    }

    fn terminate(&mut self, _grace_ms: u64, _dispatcher: &mut Dispatcher) {}

    fn signal(&mut self, _source: Option<&str>, _data: &[u8], _dispatcher: &mut Dispatcher) {}
}

impl State for Arena {
    fn save(&self) -> Vec<u8> {
        self.snapshot()
    }

    fn restore(_channel: &str, config: &[u8], state: &[u8]) -> Self {
        let mut arena = Arena::new(config);
        if let Some(Value::Map(entries)) = decode(state) {
            for (id, xy) in entries {
                let point = xy.as_array().and_then(|p| Some((p.first()?.as_f64()?, p.get(1)?.as_f64()?)));
                if let (Some(id), Some(point)) = (id.as_str(), point) {
                    arena.positions.insert(id.to_owned(), point);
                }
            }
        }
        arena
    }
}

weegloo_realtime_handler::export_handler!(Arena);
```

The client sends input as it happens, throttled, and draws whatever arrives:

```js
const match = realtime.subscribe('arena:' + matchId);
match.on('state', draw);     // { [clientId]: [x, y] } on joining
match.on('message', draw);   // the same map after each tick that moved someone
let last = 0;
canvas.addEventListener('pointermove', (event) => {
  if (performance.now() - last < 100) return;   // at most 10 a second
  last = performance.now();
  match.send({ x: event.offsetX, y: event.offsetY }).catch((error) => showError(error.code));
});
```

In `Tick` mode `send()` resolves `accepted`. Do not pass `waitForResult` here: this handler's
broadcast is not tied to one message (`broadcast_for` would be).

**Bytes:** every broadcast goes to each receiver with about 70 bytes of envelope, so in `Tick` mode
this handler sends at most tickRate × N messages a second to N players, each the whole position map,
however often they send — 10 players at 10 Hz receive 100 a second, where `Relay` would send them
1,000 for the same input. Both count against the plan's peak bandwidth and monthly data transfer
(spine, *Usage*).

## What the engine refuses

Creating or updating the module refuses a file over 2 MiB (`WGL422032`) or one that is not WebAssembly
(`WGL422049`). The engine then checks the module and marks the version `Failed`, with `failures` naming
each problem, when it has:

- **any import**, WASI included. A crate that reaches for the system — `getrandom`, `wasm-bindgen` —
  fails here, and `std::time` / `std::thread` panic at run time: use the `host::` functions instead.
- a start function, a memory with no declared maximum or one over 16 MiB, or a function body over
  256 KiB.
- SIMD, threads / atomics, GC, exception handling, tail calls, 64-bit or multiple memories.

At run time each event gets about 20 million instructions (≈ 20 ms) and 100 ms of CPU; one `tick` is
one event, so all its messages share that. One event also gives at most 8,192 outputs, `host::log`
lines included: among them 2,048 broadcasts to its own channel (a `broadcast_to` with an empty list
counts) naming 8,192 users in all, and 256 each of `send_to` and `broadcast_to_channel` (a broadcast
straight to another channel). So a full tick of 1,000 messages leaves each message 2 broadcasts, and a
`join` or `leave` of 512 members 4 each: put what goes to the same people in one broadcast, and name
everyone who gets the same data in one `broadcast_to` — an event that sends every member its own copy
fails once the channel holds more than 2,048. Past any of these — or on a panic — the event traps: its
output is dropped and the handler starts over from `init`, with the current members joined again. A
failed `tick` also loses its messages and pauses the channel's ticks — 1 second, doubling while it
keeps failing, at most 5 — with sends answered `BUSY` meanwhile. Keep per-event work small, and never
`unwrap` what a client sent.

The Organization's connections at once (spine, *Plan caps*, Capacity Packs included) also set budgets
that every channel of every handler shares, the built-ins included. **Each engine node grants its own
part, and a channel runs on one node** — so one channel never gets more than this:

| Per engine node | Free | Basic | Pro |
|---|---|---|---|
| Instructions a second — a third of the Organization's 5 / 7 / 12 million | ≈ 1.7 million | ≈ 2.3 million | 4 million |
| Publications a second — 300 per connection, the whole of it on every node | 3,000 | 9,000 | 15,000 |
| Handler memory — each channel reserves its module's declared maximum and a little more | 20 MiB | 60 MiB | 100 MiB |
| `outbound` events — a third of 30 / 30 / 50 KiB/s, each event rounded up to whole KiB | 10 KiB/s | 10 KiB/s | ≈ 17 KiB/s |

Past the instructions, the publications or the memory, sends are answered `BUSY` and joins
`UNAVAILABLE` (`busy`); the SDK retries both, so an over-budget handler only looks slow — check
per-event cost before blaming the network. An event is charged after it runs, so one expensive event
overdraws its node: on Free a single event at the 20-million limit leaves that Organization's channels
on the node answering `BUSY` for about 11 seconds. Memory runs out first for a large module: a 16 MiB
maximum allows one channel per engine node on Free, 2 MiB allows nine — declare the smallest maximum
that works. `outbound` events past their budget are dropped.

A publication is each broadcast to the channel and each `broadcast_to_channel`; in a `tick`, broadcasts
in a row to the same people are packed into one, up to 16 KiB. The built-ins alone stay under this
budget. A handler passes it by fanning each message out: a `broadcast_to` per member on every message
costs N² × r a second for N members each sending r — 30 members at 20 a second make 18,000, twice
Basic's. Give everyone one broadcast, or send each member's own copy once per tick.

## Register it and attach it

The MCP tools are `cma_CreateRealtimeModule`, `cma_GetOneRealtimeModule` / `cma_GetListRealtimeModules`,
`cma_UpdateOneRealtimeModule` and `cma_DeleteOneRealtimeModule`. Creating, updating and deleting need
`realtime.Create` in the caller's role, through the MCP, a console login or a Personal Access Token.
**If the session has none of these tools**, hand the user the request in step 2 for the console or a
Personal Access Token; never call CMA over raw HTTP yourself.

1. **Upload the `.wasm`.** The agent uses the `weegloo-upload` MCP (`CreateUpload` with `spaceId`, the
   absolute `filePath` and an `uploadToken`) and keeps the Upload's `sys.id`. An Upload expires within
   a day — create the module before then.
2. **Create the module** — `cma_CreateRealtimeModule` with `spaceId` and:

   ```jsonc
   // POST https://cma.weegloo.com/v1/spaces/{spaceId}/realtime/modules
   { "name": "Arena", "upload": { "sys": { "type": "Refer", "id": "<uploadId>", "targetType": "Upload" } } }
   ```

   Modules count per Organization: Free 3 · Basic 5 · Pro 50 (`WGL429001`).
3. **Wait for `Ready`.** Version 1 starts `Pending` while the engine checks it, then turns `Ready`, or
   `Failed` with `failures` — poll that one module with `cma_GetOneRealtimeModule`, with backoff, and
   read `sys.versions`.
4. **Point a namespace at a `Ready` version** (`cma_CreateRealtimeNamespace` /
   `cma_UpdateOneRealtimeNamespace`):

   ```jsonc
   "mode": "Tick",
   "tickRate": 10,                    // 1–60
   "handler": {
     "type": "Module",
     "module": { "sys": { "type": "Refer", "id": "<realtimeModuleId>", "targetType": "RealtimeModule" } },
     "moduleVersion": 1,
     "config": { "maxStep": 2 }       // ≤ 16 KiB; reaches init() as MessagePack
   }
   ```

   A version that is not `Ready` is refused (`WGL422146`); an unknown module or version is `WGL404001`.

**A new version:** `cma_UpdateOneRealtimeModule` with `X-Weegloo-Version` = its `sys.version`, the
`name` and the new `upload` — an Upload other than the latest version's becomes the next version
(`Pending` again); without `upload` only the name changes. Then update each namespace to the new
`moduleVersion` — only channels with no saved state start on it (spine, *Which channels an update
reaches*). A channel reopened with saved state resumes on the version that saved it, or starts over
on the new one without that state once its version is no longer kept. Ten versions are kept: adding
one drops the oldest that no namespace uses, and when every kept version is in use the upload is
refused (`WGL422147`).

**Deleting** (`cma_DeleteOneRealtimeModule`): refused while a namespace runs the module (`WGL422148`)
— repoint or delete those namespaces first. A module left in the Space also blocks deleting the Space.

## Events out to a Script

`dispatcher.outbound("matchEnded", data)` runs the namespace's `outbound.script`, set as
`"outbound": { "script": { "sys": { "type": "Refer", "id": "<scriptId>", "targetType": "Script" } } }`
(checked like the access Script: it must exist, `WGL404001`, and whoever saves the namespace must be
allowed to execute it, `WGL403001`). It runs as the namespace's creator with:

```jsonc
// payload — read as { /payload/… }
{
  "channel": "arena:42",
  "events": [
    { "id": "…", "name": "matchEnded", "data": { "winner": "…" }, "time": "2026-12-03T12:00:00Z" }
  ]
}
```

Events come in batches, so the Script loops over `events`. With no `outbound.script` they are dropped.
Delivery is at most once: a batch the Script fails on — its own error, the Organization's Script
executions used up, the Script deleted — is dropped, not retried (only an unreachable script service
is retried), and so is an event whose request alone would pass 256 KiB. Use it to keep a result or a
match log in Content (`weegloo-script`), with a Script that does not refuse what it is sent.
