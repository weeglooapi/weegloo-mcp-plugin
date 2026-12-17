# `OpenWorld` — writing the client of the built-in open world

Read this **only when** a namespace runs the built-in `OpenWorld` and you are writing its client. It
assumes the spine (`SKILL.md`): the namespace fields, the `config` keys, the SDK quick start, and that
`state` replaces while `message` adds are there, not here.

## Channel names — a room or a cell

| Channel | What it is |
|---|---|
| `world:arena` — any name that is not a cell's | one room with no borders; a character may appear anywhere in it |
| `world:main.3_-7` — `<prefix>:<world>.<x>_<z>` | the cell at column 3, row −7 of the world `main`: `Math.floor(x / cellSize)` and `Math.floor(z / cellSize)`; y does not count |

- Write the two numbers plainly: `03` makes the name a room, with no error, and `+3` is no channel name
  at all — `subscribe()` throws `INVALID_CHANNEL`. The world part tells worlds apart within one
  namespace.
- The client names a cell only to join its first one — after that the server moves it from cell to
  cell. Keep `cellSize` as one constant equal to the namespace's `config.cellSize`.

## Moves

```js
await channel.send([x, y, z, yaw]);           // or [x, y, z, yaw, action] — action an integer 0–255
```

- **There is no reply, and a send is not broadcast by itself.** Each tick takes the user's **last** valid
  move of that tick, so send at most `tickRate` times a second, and only when the character moved —
  every extra send still uses the connection's send limit and is thrown away.
- Any other shape — an object, three or six numbers, a non-finite number, an action outside 0–255 — is
  dropped without a word.
- The server moves the character toward the sent position by at most `maxSpeed` × 1.25 × the time
  since its last move, along x and z; y is taken as sent. A client faster than that sees its own
  character pulled back — keep the game's speed within `maxSpeed`.
- That time is counted as 50–500 ms, which bends the limit both ways. Above 20 Hz a client sending on
  every tick can move up to 1.25 × tickRate / 20 × `maxSpeed` (3.75 × at 60 Hz) — keep `tickRate` at
  20 or below where the limit must hold. A moving character that sends less than twice a second has its
  steps cut short.
- In a cell, a move stays within that cell and the eight around it; the hand-off comes before that.
- Pass `forceFloat32: true` to `new WeeglooRealtime(...)`: the server keeps positions as 32-bit floats
  anyway, and the messages get smaller.
- Never `{ waitForResult: true }` — a move has no result to wait for.

## Where a character first appears

A user has no character — and is in no list, not even its own client's — until it has a position:

- **with the join:** `realtime.subscribe(cell, { data: [x, y, z, yaw] })`. In a cell the position must
  be in it or one of the eight around it (anywhere in a room), else the join is refused: `unsubscribed`
  `403`, reason `position`;
- **or with the first move** — one outside that reach is ignored.

## What the channel sends

The join data and every publication are `[kind, list]`; an entry is `[userId, x, y, z, yaw, action]`.

| Kind | Arrives as | List | The client |
|---|---|---|---|
| `3` | `state` | every character of this channel | **replaces** this channel's characters; the ones it showed that are not in the list become ghosts |
| `0` | `message` | characters of this channel that moved or came in | sets them |
| `2` | `message` | ids that left this channel | removes them |
| `1` | `message` | ghosts: characters of a neighboring cell near this one | sets them as ghosts — never over a character of this channel |
| `4` | `message` | ids of ghosts gone out of sight | removes those ghosts |
| `5` | `message` | characters that moved on to a neighboring cell and are still near | turns them into ghosts |

- **A ghost not updated for 3 seconds is dropped by the client.** The server sends every ghost again
  once a second while it stays in sight.
- Your own character is in the lists too, where the server allowed it: draw it from local input and pull
  it to the server's position when the two drift apart.
- A crowded channel can send several `0` publications in one tick, and when the join data cannot hold
  every character, all of them follow as `0` right after it — so `0` always sets, never replaces.

## Crossing cells

Once a character is past a border by 1/32 of a cell (so one standing on the line is not passed back and
forth), the server:

1. puts the connection into the next cell's channel — `serverSubscribed`, then that channel's `state`;
2. takes it out of the old channel, which ends with `unsubscribed` `2000`.

So the client keeps **one current channel: the one whose `state` came last.** It reads publications only
from that channel, sends moves to it, and ignores whatever an older channel still says — including its
`unsubscribed` `2000`, which is the hand-off finishing, not a kick.

A cell that refuses the character (full, or past the Organization's channels open at once) leaves it in
the old channel: it can still move anywhere in the old cell and the eight around it — so up to one cell
into the refused one, where that cell's players see it only as a ghost — and the server tries the
hand-off again about 10 seconds later. If the **current** channel itself ends, join again: subscribe to
the cell of your last position, with that position as `data`.

## A client

```js
const CELL_SIZE = 64;                                  // = the namespace's config.cellSize
const cellOf = (x, z) => `world:main.${Math.floor(x / CELL_SIZE)}_${Math.floor(z / CELL_SIZE)}`;

const realtime = new WeeglooRealtime({
  spaceId: SPACE_ID,
  realtimeId: REALTIME_ID,
  baseUrl: 'https://realtime.weegloo.com',
  getToken: () => auth.getAccessToken(),
  forceFloat32: true,
});

const characters = new Map();                          // userId → { p: [x, y, z, yaw, action], ghost, at }
let current = null;                                    // the channel whose state came last

const set = ([id, ...p], ghost) => characters.set(id, { p, ghost, at: Date.now() });

function follow(channel) {
  channel.on('state', ([, list]) => {                  // kind 3
    current = channel;
    const here = new Set(list.map(([id]) => id));
    for (const [id, c] of characters) {
      if (!c.ghost && !here.has(id)) Object.assign(c, { ghost: true, at: Date.now() });
    }
    list.forEach((e) => set(e, false));
  });
  channel.on('message', ([kind, list]) => {
    if (channel !== current) return;
    if (kind === 0) list.forEach((e) => set(e, false));
    if (kind === 1) list.forEach((e) => { if (characters.get(e[0])?.ghost !== false) set(e, true); });
    if (kind === 5) list.forEach((e) => set(e, true));
    if (kind === 2) list.forEach((id) => characters.delete(id));
    if (kind === 4) list.forEach((id) => { if (characters.get(id)?.ghost) characters.delete(id); });
  });
  channel.on('unsubscribed', ({ code, reason }) => {
    // An older channel ending is the hand-off. The current one ending: subscribe to the cell of
    // your last position, with it as `data`, and follow() that channel.
    if (channel === current) rejoin(code, reason);
  });
}

realtime.on('serverSubscribed', follow);               // the next cell
const spawn = [0, 0, 0, 0];                            // x, y, z, yaw
follow(realtime.subscribe(cellOf(spawn[0], spawn[2]), { data: spawn }));
await realtime.connect();

// In the render loop: drop ghosts whose `at` is over 3 s old, then draw `characters`.
// When the player moved — at most tickRate times a second:
async function sendMove(x, y, z, yaw, action = 0) {
  try { await current?.send([x, y, z, yaw, action]); }
  catch (error) { /* BUSY, RATE_LIMITED, DISCONNECTED … — the next move replaces this one */ }
}
```

## Cost

- A tick with any move sends one publication to every connection in the channel, listing the characters
  that moved: about 70 bytes of envelope plus an entry of about 30 bytes and the user id per character.
  A channel of N players that all move sends about N × tickRate × (70 + N × entry) bytes a second —
  with 20-character ids, 10 players at 20 Hz are about 114,000 B/s (≈ 0.9 Mbps), most of Basic's
  1 Mbps peak bandwidth. A crowd standing still costs nothing.
- The bytes grow with the square of the players in one channel: a crowd needs a paid plan with a
  Capacity Pack, or a cell world that keeps each channel small.
- A cell world adds the ghosts: each character near a border goes to the occupied neighboring cells it
  is near — one across an edge, up to three at a corner — when it moves, and again once a second.
