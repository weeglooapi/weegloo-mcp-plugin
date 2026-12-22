---
name: weegloo-realtime
description: Weegloo Realtime — WebSocket messaging between clients: multiplayer / online games, chat, who's online (presence), live cursors, collaborative editing. Covers Realtime → RealtimeNamespace → `prefix:name` channels, the built-in Relay / ChatRoom / OpenWorld handlers or your own WASM handler, the `weegloo-realtime` JS SDK, Public / Personal / Token access, plan caps. Only a ServiceLogin member token or a SpaceAccessToken whose role grants `realtime.Execute` connects — never a PAT or DeliveryAccessToken — and no Script, Webhook or REST call publishes to a channel. 실시간, 웹소켓, 멀티플레이 게임, 온라인 게임, 게임 서버, 채팅, 접속자 표시, 실시간 협업.
---

# Weegloo — Realtime (WebSocket channels)

**Realtime** is a Space's WebSocket service. Connected clients join **channels** and send messages to
the channel's **handler**, which decides what a message does and who receives what. It carries
traffic **between connected clients** — multiplayer and online games, chat, presence, live cursors,
collaborative editing: most things built on a WebSocket.

```
Realtime                    one per product; a region; on/off
 └─ RealtimeNamespace       one KIND of channel: prefix + handler + who may join + presence
     └─ channel "prefix:name"   exists once someone joins — no API creates or lists channels
```

A working feature needs four things, in this order: a **Realtime**, a **namespace** per kind of
channel, a **role granting `realtime.Execute`** to the identity that connects, and the
**`weegloo-realtime`** SDK in the client.

## When to use

- **Multiplayer and online games** — a channel per match on the built-in `Relay` handler: each client
  sends its own moves or state and applies what the others send. The rules then run in the clients;
  whatever the server must decide (an allowed move, who won, matchmaking) needs a custom handler
  (*Custom handlers*). Work out players per match and the bytes a second they receive first (*Plan
  caps*, *Usage*) — bandwidth, not connections, is what limits a game.
- **Characters walking around a shared world** — a plaza, a map, an MMO-style field: the built-in
  `OpenWorld` handler. The server caps how far each character moves (`maxSpeed`), and a world too big
  for one channel is split into cell channels it hands characters across.
- **Chat** — the built-in `ChatRoom` handler: a flood limit, recent lines for late joiners.
- **Who's here** — presence: join / leave events and the member list, or only a count.
- **Live cursors, typing indicators, "X is editing", collaborative editing** — `Relay`.
- **"Tell everyone viewing that this changed"** — the client that made the change sends a ping on a
  `Relay` channel once its write succeeds; receivers re-read that row by `sys.id`.

**What Realtime does not do — design around these before writing code:**

1. **No Script, Webhook, Scheduler or REST call can send into a channel.** Connected clients send (a
   custom handler can also signal another channel), and only the channel's handler broadcasts. A
   *Webhook → Script → push to the browser* path does not exist — the sender is always a client
   (the ping pattern above). Do not stand in a polling loop for it (rule `weegloo-minimal-load`).
2. **It stores no messages.** `ChatRoom` keeps only its recent lines as room state, and recovery
   keeps a short buffer for reconnects. History that must survive is written to Content as well
   (a member writes through ACMA, which publishes on create).
3. **The only client is JavaScript** — `weegloo-realtime`, for the browser and Node.js. There is no
   Android / iOS SDK and none for a game engine (Unity, Unreal, Godot): a game runs as a web page
   (canvas / WebGL). Say so before designing a native or engine-built client.
4. **It carries messages, not files — and a game's files do not go in the hosting ZIP either.**
   Models, textures, audio and sprite sheets are each a **Media**, a **Content** records them, and
   the page reads the Media URLs through that Content. Packed into the WebHosting ZIP they meet its
   caps (300 entries, 50 MB) and every changed file is a redeploy; as Media, a person replaces a file
   in the Weegloo Console and the game shows it with no deploy. Build it as `weegloo-frontend` says
   (*Web 5*).

## Who can connect — check this first

Connecting starts with `POST https://realtime.weegloo.com/v1/spaces/{spaceId}/realtimes/{realtimeId}/tokens`,
which the SDK calls for you. **Only two kinds of token are accepted:**

| Caller's token | Connects | Role that must grant `realtime.Execute` |
|---|---|---|
| **ServiceLogin member** — a Service User's access token (`weegloo-service-login`) | ✅ | its `ServiceUserRole` (`roleOverride`, else the ServiceLogin's `defaultRole`) |
| **SpaceAccessToken** (`SPCAT…`, `weegloo-space-access-token`) | ✅ anonymous — each connection gets its own user id, new on every reconnect | the bound `SpaceRole` |
| Personal Access Token, console login, the MCP token, **DeliveryAccessToken** — any other token | ❌ refused — no Realtime scope | — |

- **Pick the token by whether the product signs people in.** No sign-in, anyone may join → a
  SpaceAccessToken. Anything that depends on who the person is — a `Personal` inbox, `Token` rooms for
  invited or paying members only, scores, kicks or bans a custom handler keeps per user — needs
  ServiceLogin members: an anonymous connection gets a new user id on every reconnect, so a kick lasts
  only until it reconnects, and a `Token` access Script sees only the SpaceAccessToken's id, the same
  for everyone holding it.
- **An admin page signed in with the console login cannot join channels, and neither can you
  through MCP.** A connection can only be tried from product code, with one of the two tokens above.
- **A SpaceAccessToken in a public page is readable by anyone.** Bind it to a role that grants
  nothing but `Execute` on this one Realtime — never one that can also write Content.

The `realtime` permission map, the same on both role kinds:

```jsonc
"realtime": {
  "Execute": { "Allow": [
    { "self": { "sys": { "type": "Refer", "id": "<realtimeId>", "targetType": "Realtime" } } }
  ] }   // or "Allow": [] — every Realtime in the Space
}
```

A `ServiceUserRole` takes only `Execute` here (anything else `WGL400076`) and only the `self` filter.
A `SpaceRole` also takes `Create` / `Read` / `Edit` / `Delete` / `All` — creating, changing or deleting a
namespace needs `Edit` on its Realtime; `contentType` and `tag` filters are refused on this map, and
`createdBy` is refused on `Execute` / `All`. Detail: `weegloo-space-role`.

## Create the Realtime and its namespaces

A Weegloo User manages both on CMA, through the MCP tools **`cma_CreateRealtime`** and
**`cma_CreateRealtimeNamespace`** (and their `GetList` / `GetOne` / `UpdateOne` / `DeleteOne` siblings).
**If the session has no `cma_*Realtime*` tool, you cannot create them** — say so, and hand the user the
two bodies below for `POST https://cma.weegloo.com/v1/spaces/{spaceId}/realtimes` and
`…/realtimes/{realtimeId}/namespaces`. Never call CMA over raw HTTP yourself.

**List before you create.** Plans count Realtimes and namespaces per **Organization** (Free: one
Realtime, three namespaces; `WGL429001` past that). Reuse the Space's Realtime and add a namespace
per *kind* of channel — never one per room.

```jsonc
// cma_CreateRealtime
{ "name": "My app", "region": "ApNortheast1", "activated": true }
```

`ApNortheast1` is the only region, fixed after creation. `activated: false` keeps the Realtime but
refuses every connection (clients see `disconnected` `3503`). A Realtime has no version; an update
resends `name` and `activated`.

```jsonc
// cma_CreateRealtimeNamespace (spaceId, realtimeId)
{
  "prefix": "chat",                  // the part before ':' — set it; client code hard-codes it
  "name": "Chat rooms",              // label only, 1–64
  "mode": "Immediate",
  "maxPresences": 20,                // connections per channel, 1–5,000
  "presence": "Visible",
  "recovery": { "enabled": true, "historySize": 10 },
  "handler": { "type": "Builtin", "builtin": "ChatRoom", "config": { "recentMessages": 50 } },
  "access": { "policy": "Public", "runAs": "Author" }   // MCP requires runAs on every policy
}
```

| Field | Rules |
|---|---|
| `prefix` | `^[a-z][a-z0-9_-]{1,31}$`, unique in the Realtime (`WGL409003`), **immutable**. Omitted ⇒ a random 8-character one, so always set it |
| `mode` | `Immediate` — the handler runs on every message · `Tick` + `tickRate` (1–60 Hz) — for a handler that computes one game state per tick: **the server runs it `tickRate` times a second by itself**, with the messages since the last tick or with none, while anyone is in the channel. Game time moves on with no client sending a timer message, and clients receive only what the handler broadcasts. **`OpenWorld` runs only in `Tick`** (`WGL400117`). `Relay` and `ChatRoom` gain nothing from `Tick` — it only holds each message until the next tick — so give them `Immediate`. `tickRate` is required for `Tick` and refused for `Immediate` |
| `maxPresences` | the most **connections** one channel holds, 1–5,000 — each tab or device is one, so a person in two tabs takes two places; a full channel refuses the next join (`unsubscribed` `403`, reason `full`). `Visible` presence caps it at 1,000 (`WGL400114`), and so does `OpenWorld` (`WGL400118`) |
| `presence` | `Visible` — join / leave events and the member list · `Hidden` — counts only · `Off` — neither |
| `recovery` | `enabled` + `historySize` (up to 20 publications kept per channel, 248 KiB at most): a reconnect within 10 minutes re-delivers what it missed; without it, or after a longer gap, the client gets a fresh `state` instead |
| `handler` | `{ "type": "Builtin", "builtin": "ChatRoom" \| "Relay" \| "OpenWorld", "config"? }` or `{ "type": "Module", "module", "moduleVersion", "config"? }`; config ≤ 16 KiB — next section |
| `access` | `{ "policy": "Public" }` (the default) · `{ "policy": "Personal" }` · `{ "policy": "Token", "script": <Script Refer> }`, each with `runAs` — `Author` (the default) or `Caller`; the MCP tools require it on every policy — see *Who may join a channel* |
| `maxMessagesPerSecond` | optional, 1–10,000 (default 10,000): what one channel takes from all its clients together; past it a send is answered busy and the SDK retries |
| `outbound` | `{ "script": <Refer> }` — receives a custom handler's `outbound` events; leave it out with a built-in, which sends none |

**Plan caps.** Three limits are the plan's, per **Organization** — all its Realtimes and namespaces
together. Handle each as the plan-limit rule says (explain, link the pricing page, ask):

| | Free | Basic | Pro | Past it |
|---|---|---|---|---|
| Connections at once | **10** | 30 | 50 | the next connection is refused: `disconnected` `3504` |
| Peak bandwidth — bytes a second the server sends to all clients | **100 Kbps** (12,500 B/s) | 1 Mbps | 5 Mbps | pushes **dropped or delayed, with no error** |
| Monthly data transfer — the same bytes, over a calendar month | **1 GiB** | 3 GiB | 10 GiB | the Organization's Realtime is **suspended** |

- **Both count what the server sends to clients:** each publication's data plus about 70 bytes of
  envelope, once per receiver (on `Relay` and `ChatRoom` the sender receives its own), and the replies
  to the client's calls — connect, join (recovered messages included), send, presence. Heartbeats and
  what clients send are not counted. Arithmetic: *Usage*.
- **Past the peak bandwidth `send()` is still accepted, so nothing tells the sender.** On a channel
  with `recovery` the server keeps delivering until the Organization is about 5 seconds' worth over;
  beyond that it skips messages, and the SDK resubscribes by itself to recover them late (while the
  Organization stays over, the channel reports `error` `UNAVAILABLE`, reason `resync`) — at most
  `historySize` of them; a longer gap arrives as a fresh `state`. Messages on a channel without
  `recovery`, messages to chosen users only and `join` / `leave` events are **dropped**, and
  `presence()` / `presenceStats()` reject with `RATE_LIMITED`. A channel whose messages must not be
  lost needs `recovery`.
- **Past the monthly data transfer** tokens and new connections are refused (`disconnected` `1`,
  `FORBIDDEN`) and open connections are closed for good (`3503`), until the next month, a Traffic Pack
  or a plan upgrade covers what was used. Usage is checked about every 30 minutes, so it can run past
  the limit before it stops.
- **Channels open at once equal the connections** (10 / 30 / 50) — a channel counts while someone is
  in it. The join that would open one more is `unsubscribed` `403`, reason `channel limit`, so a design
  that keeps each person in several channels (a room, a `Personal` inbox, a lobby) meets it first.
- **The same on every plan:** one message ≤ 64,000 bytes (`TOO_LARGE`); one connection sends ≤ 50 KiB
  a second (`RATE_LIMITED`, *Client*); a namespace's `maxPresences` ≤ 5,000, `recovery.historySize`
  ≤ 20 and `tickRate` ≤ 60 — a namespace past these is refused on save.

**Realtime Packs** add to the plan's values — on Basic and Pro only, never Free, at most one of each
kind per Organization. A **Capacity Pack** currently adds +50 / +200 / +1,000
connections and +10 / +50 / +100 Mbps; a **Traffic Pack** +100 / +1,000 / +5,000 GiB a month. Weegloo
sets these amounts and can change them. Beyond 1,050 connections (Pro plus the largest Capacity Pack)
it is an Enterprise contract. A Pack whose payment fails suspends the Organization's Realtime from the
next day, with no grace period. Prices: https://docs.weegloo.com/pricing/pricing/.

**Free is for development and light tests** — 10 connections and 100 Kbps for the whole Organization;
one 3-player `Relay` match at 10 updates a second already passes that bandwidth (*Usage*). Design
within it or say a paid plan, usually with a Pack, is needed — disclose it in one red line rather than
ship rooms that drop messages or refuse people.

**A namespace update is a full replacement** — `cma_UpdateOneRealtimeNamespace` with every field and
`X-Weegloo-Version` = its current `sys.version`; there is no PATCH tool. While a namespace changes,
joins fail for a moment (`UNAVAILABLE`, reason `namespace changed`) and the SDK retries by itself.

**Which channels an update reaches.** Channels already open take `access`, `maxPresences`,
`presence`, `maxMessagesPerSecond` and `outbound` at once, `tickRate` within a second, and `mode` and
`recovery` when they next open. A new **`handler`** — another built-in, a module version, a changed
`config` — reaches only a channel with no saved state: an open channel keeps its own, and one reopened
within 24 hours of its last save resumes on the handler and `config` it saved with, so a `ChatRoom`
that has lines keeps its old `floodLimit`. Tell the user so rather than report the change as live. New
channel names start on the new handler; moving every room now means deleting and recreating the
namespace with the same prefix, which ends its channels and discards their state — ask first.

## Built-in handlers

### `ChatRoom`

| | |
|---|---|
| The client sends | exactly `{ t: "<text>" }` — at most 4,096 UTF-8 bytes; any other key is refused |
| Everyone in the room receives | `{ u: <sender's user id>, t: <text>, at: <epoch ms> }` as a `message` |
| A refused line | only the sender gets the reply `{ e: "format" \| "length" \| "flood" }`; nothing is broadcast. In `Tick` mode it comes instead as a `message` `{ e }` to that user's connections, and `send()` resolves `accepted` |
| A joining member receives | the recent lines, oldest first, as `state` (at most `recentMessages`, ≤ 64 KiB) |

`config` keys — any other key is refused with `WGL400113`:

| Key | Default | Range |
|---|---|---|
| `floodLimit` / `floodWindowMs` | 5 / 1,000 | lines per user per window: 1–1,000 / 1–3,600,000 ms |
| `recentMessages` | 50 | 0–1,000 lines kept for late joiners |

`u` is a user id, not a name: show names from member data the app already reads, never from text the
sender typed. Render `t` with `textContent`, never `innerHTML` — other people wrote it.

### `Relay`

Broadcasts each message's data, unchanged, to everyone in the channel, the sender included. It
validates nothing, and a `message` event does not say who sent it: put the sender's id in the data
(`realtime.userId`), knowing any client can write any id. Its join data is empty, so a late joiner sees
nothing sent before it joined — in a game every client resends its own state when it sees a `join`;
a shared document loads from Content first.

Use it for game moves and player state, cursors, typing indicators, collaborative edits and
"changed — re-read id X" pings — **never for anything a client must not be able to fake** (a score
that counts, a price, a permission): that belongs in a custom handler.

### `OpenWorld`

Characters moving around one shared world. Each client sends its own character's position; every
tick the server takes each user's latest one, **shortens the step along the ground to what `maxSpeed`
allows** (the height is taken as sent), and broadcasts the characters that moved. That is the only
rule it enforces — actions, hits, scores and inventories stay client claims: a custom handler.

- **One room, or a grid of cells.** A channel named `<prefix>:<world>.<x>_<z>` (`world:main.3_-7`) is
  one cell of a grid of `cellSize` squares on x and z. A character crossing its border is handed to the
  next cell's channel by the server (the client gets that channel through `serverSubscribed`), and one
  near a border also shows in the neighboring cell. Any other name (`world:arena`) is one room with no
  borders — enough while everyone fits one channel: its `maxPresences`, and the bandwidth below.
- **Namespace:** `"mode": "Tick"` with a `tickRate` (anything else `WGL400117`), `maxPresences` at most
  1,000 (`WGL400118`). Keep `tickRate` at 20 or below where the speed limit must hold: a step counts as
  at least 50 ms, so a client sending on every tick can move up to 1.25 × tickRate / 20 × `maxSpeed`
  (3.75 × at 60 Hz).
- **Bandwidth fills before `maxPresences` does.** Each tick sends every player the characters that
  moved, so a room's bytes grow with the square of its players: Free's 100 Kbps holds two or three at
  20 Hz, Basic's 1 Mbps about ten (*Usage*; the formula is in `references/open-world.md`).
- A cell that refuses a character (full, or past the Organization's channels open at once) leaves it in
  its old channel: it can still walk up to one cell past the border, seen there only as a ghost, and the
  server tries the hand-off again about 10 seconds later.

`config` keys — any other key or a value out of range is refused with `WGL400116`:

| Key | Default | Range |
|---|---|---|
| `cellSize` | 64 | above 0, up to 1,000,000 — a cell's side, in the game's units |
| `maxSpeed` | 10 | above 0, up to 1,000,000 units a second along the ground — the game's real top speed |
| `ghostDistance` | 8 | 0 to `cellSize` / 2 — how near a border a character shows in the next cell; 0 shows none |

**Read `references/open-world.md` before writing the client:** the move and publication formats, the
cell of a position, where a character first appears, and the hand-off and ghost rules that keep each
character drawn once.

### Custom handlers

Besides the built-ins, a namespace can run a handler you build — Rust on the
`weegloo-realtime-handler` crate (crates.io), compiled to WebAssembly and registered as a
**RealtimeModule** (`"type": "Module"`). It sees every join and message with the sender's verified
user id, so rules the server must enforce go here: checking moves, one authoritative state per tick,
results that count, matchmaking, kicking, events out to a Script.

**Read `references/custom-module.md` before writing or registering one** (the crate, the `Tick` clock,
a worked example, what the engine refuses, the compute and memory budgets; upload →
`cma_CreateRealtimeModule` → `Ready` → attach).

## Client — `weegloo-realtime`

```bash
npm install weegloo-realtime    # ESM + CommonJS, types included; Node.js 22+ as is
```

A static site (Weegloo WebHosting) loads the `<script>` build instead —
`https://weegloo-media.com/static/libs/realtime/weegloo-realtime.min.js`, which defines the global
`WeeglooRealtime` and is always the newest build; load it without `integrity`. A complete one-file
chat page, and how to pin one version instead, are in **`references/sdk-client.md`**.

```js
import { WeeglooRealtime } from 'weegloo-realtime';

const realtime = new WeeglooRealtime({
  spaceId: SPACE_ID,
  realtimeId: REALTIME_ID,
  baseUrl: 'https://realtime.weegloo.com',
  getToken: () => auth.getAccessToken(),  // the member's token (weegloo-service-user);
                                          // a public page passes `token: 'SPCAT…'` instead
});

const room = realtime.subscribe('chat:lobby', { presence: true });
let lines = [];
room.on('state', (recent) => { lines = recent ?? []; render(); });   // REPLACE
room.on('message', (line) => { lines.push(line); render(); });       // ADD
room.on('join', ({ userId }) => showJoined(userId));
room.on('unsubscribed', ({ code, reason }) => showLeft(code, reason)); // final for this object

await realtime.connect();

try {
  const result = await room.send({ t: text });       // the line shows when it comes back as a 'message'
  if (result.reply?.e) showRefused(result.reply.e);  // 'format' | 'length' | 'flood'
} catch (error) {
  showError(error.code);                             // 'BUSY' | 'RATE_LIMITED' | 'DISCONNECTED' | …
}
```

The rules that keep a view correct:

- **A channel name is `prefix:name`, and after the prefix only 1–128 ASCII letters, digits and
  `_ - . : @ =`.** `subscribe()` throws at once on any other name (`INVALID_CHANNEL`), so name a room by
  an id, never by a title someone typed (Korean text, spaces). It also throws on a name this client
  already holds (`ALREADY_SUBSCRIBED`): a view shown again takes it with `realtime.channel(name)`.
- **`state` replaces, `message` adds.** `state` comes on the first join and again whenever a reconnect
  could not recover what was missed; appending it shows every line twice.
- **`unsubscribed` is final** — that channel object is done; subscribe again for a new one.
- **Never hard-code the gateway.** The token response carries the WebSocket `endpoint` and the SDK
  connects there; the only host the app names is `https://realtime.weegloo.com`.
- **Await or `catch` every `send()`** — a rejected promise nobody handles is an unhandled rejection.
- **One connection sends at most 50 KiB a second** (bursts of 100 KiB): a send counts its data and id
  in whole KiB, at least 1, and `presence()` / `presenceStats()` count 1. Past it `send()` rejects with
  `RATE_LIMITED` and the SDK does **not** retry. For per-frame input, send the latest state at a fixed
  rate instead.

When a connection stops or a channel ends — read the code before suspecting the app:

| Event · `code` | Meaning |
|---|---|
| `disconnected` · `1` | the Weegloo token was refused (`error.code` `UNAUTHORIZED` / `FORBIDDEN` / `NOT_FOUND`): a PAT, console or DeliveryAccessToken; a role without `realtime.Execute`; the Organization's Realtime suspended (monthly data transfer used up, an unpaid Realtime Pack); a wrong `realtimeId` |
| `disconnected` · `3503` | the Realtime is `activated: false` or deleted, or the Organization is suspended |
| `disconnected` · `3504` | the Organization reached its plan's concurrent connections |
| `unsubscribed` · `403` | the join was refused — `reason` `full` (`maxPresences`), `channel limit` (the Organization's channels open at once), `storage limit` / `user storage limit` (below), `no namespace` (no namespace has that prefix), `kicked`, `forbidden`, `suspended`, `disabled`, or a custom handler's own reason |
| `unsubscribed` · `1` | a `Token` channel its access Script did not allow, or the Organization's Script executions ran out (`error.code` `FORBIDDEN`) |
| `unsubscribed` · `2100` | the namespace was deleted |

`storage limit` and `user storage limit` refuse only a **new room** — a channel that kept no state in
the last 24 hours: the first once the Organization's storage for channel state is full, the second once
one user (for an anonymous connection, its network) has opened too many new rooms that day. Rooms that
kept state still take joins.

The full code tables and the rest of the API — presence calls, send statuses, tick mode, channels the
server assigns, Node.js 20: `references/sdk-client.md`.

## Who may join a channel — `access`

| `policy` | Who joins | Client |
|---|---|---|
| `Public` (default) | anyone allowed to connect | `realtime.subscribe('chat:lobby')` |
| `Personal` | only the user whose id is the name after the prefix — a member's own inbox | `realtime.subscribe('inbox:' + realtime.userId)`, after `connect()` |
| `Token` | whoever the namespace's **access Script** allows, channel by channel | `realtime.subscribe('room:42', { subscriptionToken: { accessData: { room: '42' } } })` |

`Personal` is for members: a SpaceAccessToken connection's user id is new on every reconnect.
**Private rooms, invites, paid rooms → `Token`.** Its access Script runs again about every 10 minutes
per subscription, each run counted in the Organization's Script executions — **once they run out,
nobody can join a `Token` channel** (`WGL403012`). Read **`references/token-access.md`** before
writing the access Script: its payload and return shape, why it must give the same answer each run,
and how to take a member out of a room at once (`channel-kicks`).

## Usage

- Bytes, counted as under *Plan caps*: one 300-byte chat line to a 10-person room sends about 3,700
  (its data plus the ~70-byte envelope, to each of the 10).
- **A game multiplies it.** On `Relay`, N players each sending r updates of D bytes a second make the
  server send r × N² × (D + 70) bytes a second: 4 players at 10 updates of 100 bytes is 27,200 B/s
  (≈ 220 Kbps) — past Free's 12,500 B/s, which holds 2 such players; Basic's 1 Mbps holds 8. A `Tick`
  handler that answers each tick with one broadcast (`OpenWorld`, or a custom one) sends each player
  one message a tick, however many updates came in: 10 `OpenWorld` players at 20 Hz, all moving, are
  about 0.9 Mbps. The server ticks whether or not anyone sent anything, so a custom handler that
  broadcasts on every tick, changed or not, keeps sending even while nobody moves.
- **At the peak the month lasts hours:** sending non-stop at the plan's peak bandwidth uses Free's
  month in about 24 hours, Basic's in about 7 and Pro's in about 5. Anything that runs near its peak
  for longer than a test needs a Traffic Pack.
- Show the user this arithmetic before picking a send rate; send changes only, at the lowest rate that
  still looks smooth, and keep messages small (`forceFloat32` for game coordinates).
- Plans also cap Realtimes, namespaces and RealtimeModules per Organization (`WGL429001`); the live
  limits are under *Plan caps*. Upgrade path: https://docs.weegloo.com/pricing/pricing/.

## Deleting

- Deleting a namespace ends its channels (`unsubscribed` `2100`).
- **A Realtime that still has namespaces cannot be deleted** (`WGL422024`), nor a RealtimeModule that a
  namespace runs (`WGL422148`) — delete or repoint those namespaces first.
- **A Realtime or a RealtimeModule left in a Space blocks deleting the Space** (`WGL422024`): tear down
  namespaces → Realtime / RealtimeModule → Space. Order and confirmation: `weegloo-resource-deletion`.
- **Deleting a Script does not check namespaces.** A `Token` namespace whose access Script is gone
  refuses every subscription token — repoint or delete the namespace before deleting its Script.

## Related

- `weegloo-service-login` / `weegloo-service-login-client` — member sign-in; `getToken` returns that member's access token.
- `weegloo-space-access-token` — the anonymous token and its Execute-only role.
- `weegloo-space-role` — the `realtime` map and the `self` filter.
- `weegloo-script` — writing the `Token` access Script.
- `weegloo-frontend` — the game page itself, and its models, textures and audio as Media (*Web 5*).
- `weegloo-resource-deletion` — teardown order.
