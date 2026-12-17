# `weegloo-realtime` — the `<script>` build, the full API and the codes

Read this when the client is a **static page that loads the SDK with `<script>`** (Weegloo WebHosting,
no bundler), or when you need an SDK detail the spine leaves out: presence calls, send statuses, tick
mode, channels the server assigns, Node.js 20, or a close code. It assumes the spine's quick start.

## The `<script>` build

Weegloo serves it from `https://weegloo-media.com/static/libs/realtime/`. It defines the global
`WeeglooRealtime` — the client class, with `WeeglooRealtime.RealtimeError` and
`WeeglooRealtime.RealtimeChannel` on it.

```html
<script src="https://weegloo-media.com/static/libs/realtime/weegloo-realtime.min.js"></script>
```

`weegloo-realtime.min.js` is always the newest build. Load it **without** `integrity`: the file
changes with each release, and the browser would then refuse it.

To pin one version instead — the site then keeps that build through later releases — use the hashed
file and the `integrity` that `manifest.json` in the same folder names for it
(`files["weegloo-realtime.min.js"].pinned` and `.integrity`), with `crossorigin="anonymous"`. Take the
`integrity` from that manifest only — the npm package's build of the same version is a different file
with a different value. Never drop the attribute to make a mismatch go away.

## A one-file chat page

Member sign-in with the `weegloo-service-user` `<script>` (`weegloo-service-login-client` — the
provider is the one inferred for the product, and this page must be the ServiceLogin's `callbackUrl`;
the sign-in callback does not work from `file://`). The namespace `chat` runs the built-in `ChatRoom`.

```html
<!doctype html>
<meta charset="utf-8">
<title>Lobby</title>

<button id="login">Sign in</button>
<button id="logout" hidden>Sign out</button>
<ul id="lines"></ul>
<form id="form" hidden>
  <input id="text" autocomplete="off">
  <button>Send</button>
</form>
<p id="status"></p>

<script src="https://weegloo-media.com/static/libs/service-login/service-login.min.js"></script>
<script src="https://weegloo-media.com/static/libs/realtime/weegloo-realtime.min.js"></script>
<script>
  const SPACE_ID = 'YOUR_SPACE_ID';
  const REALTIME_ID = 'YOUR_REALTIME_ID';

  const $ = (selector) => document.querySelector(selector);
  const auth = WeeglooServiceLogin.init({ spaceId: SPACE_ID, provider: 'google' });

  $('#login').onclick = () => auth.login();
  $('#logout').onclick = async () => {
    await auth.logout();
    location.reload();
  };

  function showLine(line) {
    const item = document.createElement('li');
    item.textContent = `${line.u}: ${line.t}`; // textContent, never innerHTML
    $('#lines').append(item);
  }

  async function joinLobby() {
    const realtime = new WeeglooRealtime({
      spaceId: SPACE_ID,
      realtimeId: REALTIME_ID,
      baseUrl: 'https://realtime.weegloo.com',
      getToken: () => auth.getAccessToken(),
    });
    realtime.on('disconnected', ({ code, error }) => {
      $('#status').textContent = `Disconnected (${code}${error ? `, ${error.code}` : ''})`;
    });

    const room = realtime.subscribe('chat:lobby');
    room.on('state', (recent) => {
      $('#lines').replaceChildren();          // state REPLACES what the page shows
      (recent ?? []).forEach(showLine);
    });
    room.on('message', showLine);             // a message ADDS one line
    room.on('unsubscribed', ({ code, reason }) => {
      $('#status').textContent = `Left the room (${code} ${reason})`;
    });

    $('#form').onsubmit = async (event) => {
      event.preventDefault();
      const text = $('#text').value.trim();
      if (!text) return;
      $('#text').value = '';
      try {
        const result = await room.send({ t: text });
        if (result.reply?.e) $('#status').textContent = `Not sent: ${result.reply.e}`;
      } catch (error) {
        $('#status').textContent = `Not sent: ${error.code}`;
      }
    };

    await realtime.connect();
    $('#form').hidden = false;
  }

  (async () => {
    if (location.search.includes('exchangeToken=')) {   // back from the sign-in
      try { await auth.handleCallback(); } catch (error) { console.error(error); }
    }
    if (!auth.isLoggedIn()) return;
    $('#login').hidden = true;
    $('#logout').hidden = false;
    try {
      await joinLobby();
    } catch (error) {
      $('#status').textContent = `Could not connect: ${error.code}`;
    }
  })();
</script>
```

Without sign-in (a public page on a SpaceAccessToken): drop the `service-login` script and the `auth`
lines, call `joinLobby()` directly, and pass `token: 'SPCAT…'` in place of `getToken`.

## Options — `new WeeglooRealtime(options)`

| Option | |
|---|---|
| `spaceId`, `realtimeId` | required |
| `getToken` | `() => string \| null \| Promise<…>` — called to connect, every few minutes before the connection token expires, and when the server drops the session because the member's access changed. Return nothing to stop as unauthorized; a throw is retried and reported as an `error` event |
| `token` | a fixed SpaceAccessToken, in place of `getToken` |
| `baseUrl` | `https://realtime.weegloo.com` |
| `websocket` | a WebSocket constructor where none exists — Node.js 20: `import WebSocket from 'ws'` |
| `fetch` | default: the global `fetch` |
| `timeout` | answer timeout in ms, at least and by default 5,000 |
| `forceFloat32` | encode fractional numbers as 32-bit floats (smaller game updates) |
| `debug` | log the protocol traffic — the log holds the connection token, valid 10 minutes; never share it |

Methods: `connect()`, `disconnect()`, `subscribe(name, { data, presence, subscriptionToken })`,
`channel(name)`, `channels()`, `send(name, data, options)`. Properties: `status`
(`'disconnected' | 'connecting' | 'connected'`), `userId`. Events: `connecting`, `connected`
(`{ clientId, userId }`), `disconnected`, `serverSubscribed`, `error` (problems the SDK retries — log them).

`RealtimeChannel` — methods `send(data, { messageId, attempts, waitForResult, resultTimeout })`,
`presence()`, `presenceStats()`, `unsubscribe()`; properties `name`, `status`, `serverSide`, `joinData`
(the latest `state`); events `state`, `message`, `join`, `leave`, `subscribing`, `subscribed`
(`{ recovered }`), `unsubscribed`, `error`. `on(event, listener)` returns a function that removes the
listener.

Data travels as MessagePack: objects, arrays, strings, numbers, booleans, `null`, `Uint8Array`,
`Date`; nested at most 64 deep. One message is at most 64,000 bytes as MessagePack, and a
subscription's `data` (what the handler sees on join) at most 4 KiB.

## Presence

```js
const room = realtime.subscribe('chat:lobby', { presence: true }); // join / leave events
room.on('join', ({ userId, clientId }) => {});
room.on('leave', ({ userId, clientId }) => {});
const members = await room.presence();                   // [{ userId, clientId }] — Visible only
const { clients, users } = await room.presenceStats();   // Visible or Hidden
```

`Off` gives neither (`FORBIDDEN`). One user can hold several connections (tabs), each its own `clientId`
and each a place under `maxPresences`. `presence()` and `presenceStats()` count against the
connection's send limit, and their answers against the Organization's bandwidth: call them when the
view opens, never on a timer — `join` / `leave` keep a `Visible` list current.

## Sending

`send(data)` resolves with `status`:

| `status` | Meaning |
|---|---|
| `done` | processed; `reply` is the handler's answer to the sender, if any |
| `accepted` | tick mode: queued for the channel's next tick |
| `duplicate` | a message with this id was already processed or accepted — treat it as sent |

- Every message has an id — a UUID, or your own `messageId` (≤ 128 bytes, unique for the user across
  tabs and devices). The SDK resends with the same id after a timeout, a dropped connection or `BUSY`
  (3 tries, `attempts`), and only within 9 seconds of the first try. A publication that answers your
  message carries its id as `context.messageId` in the `message` event, so the sender can tell its own.
- **Tick mode:** a send is `accepted` at once and its effect arrives later as `message` events.
  `{ waitForResult: true }` makes `send()` wait for that publication (`resultTimeout`, 2 s) — only with
  handlers that tie a result to the message (`ChatRoom` and `Relay` do, `OpenWorld` does not); with a handler that answers
  with one state per tick it sends every message twice.
- Rejections are `RealtimeError`s: `REJECTED` (the handler refused — `error.reason`), `BUSY` (the
  channel or the cluster stayed busy through the retries), `RATE_LIMITED` (over 50 KiB a second of
  sends on one connection; for `presence()` and `presenceStats()`, also the Organization over its peak
  bandwidth — never retried), `TOO_LARGE` (over 64,000 bytes), `BAD_REQUEST` (nested deeper than 64, or
  a value MessagePack cannot carry), `FORBIDDEN` (presence on `Off`), `NOT_SUBSCRIBED`, `TIMEOUT`,
  `DISCONNECTED`, `UNAVAILABLE` (the retries ran out after the connection dropped), `DECODE_FAILED` (an
  answer the SDK could not read).
- `subscribe()` throws at once: `INVALID_CHANNEL` (a name outside `prefix:` + 1–128 ASCII letters,
  digits and `_ - . : @ =`), `ALREADY_SUBSCRIBED` (take that channel with `channel(name)`), `TOO_LARGE`
  (`data` over 4 KiB).

## Channels the server assigns

A handler can put a user into another channel (matchmaking moving players into a match). The SDK
hands it over through `serverSubscribed`; add listeners in the callback and its first `state` follows.
Only the server can take the connection out again — `unsubscribe()` throws `SERVER_SUBSCRIPTION`.

```js
realtime.on('serverSubscribed', (match) => {
  match.on('state', startMatch);
  match.on('message', applyMove);
  match.on('unsubscribed', endMatch);
});
```

## Codes

`disconnected` — the SDK reconnects by itself until `disconnect()` or one of these final refusals:

| `code` | Why |
|---|---|
| `0` | `disconnect()` |
| `1` | the Weegloo token was refused — `error.code` `UNAUTHORIZED`, `FORBIDDEN` (no permission, or the Organization's Realtime suspended — over its monthly data transfer, or an unpaid Realtime Pack), `NOT_FOUND` — or the setup is wrong (`BAD_REQUEST`, e.g. no WebSocket on Node.js 20) |
| `3` | the gateway closed over a WebSocket message longer than it takes (64 KiB) |
| `3500` | the gateway refused the connection token |
| `3503` | the Realtime was turned off or deleted, or the Organization was suspended |
| `3504` | the Organization has as many connections as its plan allows |

`unsubscribed` — final for that channel object:

| `code` | Why |
|---|---|
| `0` | `unsubscribe()` |
| `1` | no subscription token — the access Script refused, the Organization's Script executions ran out, or the caller lost access (see `error`) |
| `106` | the connection already holds 128 channels, server-assigned ones included (`data` over 4 KiB never gets this far: `subscribe()` throws `TOO_LARGE`) |
| `403` | the channel refused the subscription — `reason` `full` (`maxPresences`), `channel limit` (the Organization's channels with someone in them), `storage limit` / `user storage limit` (a new room — no state kept in the last 24 hours — while the Organization's storage for channel state is full, or after one user, or one network for anonymous connections, opened too many new rooms that day), `no namespace` (no namespace has that prefix), `kicked`, `forbidden`, `suspended` (the Organization is suspended), `disabled` (the Realtime is off or gone), or a custom handler's own reason |
| `2000` | the server took the connection out of the channel — a kick by the handler or the Space's admin |
| `2100` | the namespace was deleted, or made again under the same name |
| `2500` | a channel the server assigned (`serverSubscribed`) could not be put back within 10 seconds after a resync |

A channel that cannot take a join for a moment reports an `error` (`UNAVAILABLE`, `reason`
`namespace changed`, `busy` or `resync`) and the SDK subscribes again by itself.
