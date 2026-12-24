# Receiving a signed request — `Signature`, `Hash`, `Regex`, and the anonymous endpoint

Read this when the Script is the **receiver**: a payment provider's callback, any inbound webhook
that signs its body, a sender that expects a reply of its own shape, or any endpoint you are about
to open with `anonymousCallEnabled`. Calling *out* to an API is covered in `SKILL.md`; signing or
encrypting what the Script sends, in `references/sign-and-encrypt.md`.

All three statements are **pure computation and short-running**, so a Script that only verifies and
writes answers its caller in milliseconds — which is what an inbound webhook receiver needs. They
take a **required `name`**: the result is their only effect, so one with nothing bound does nothing.

## `Signature` — is the signature the caller sent the right one for the message?

Binds a **`Boolean`**. `algorithm`, `secret` (value expression), `secretEncoding`
(`Utf8` **default** |`Hex`|`Base64`), `value` (the message), `expected` (the signature received).

| `algorithm` | `secret` |
|---|---|
| `HmacSHA1` \| `HmacSHA256` \| `HmacSHA384` \| `HmacSHA512` | the key shared with the sender; compared in **constant time** |
| `RsaSHA256` \| `RsaSHA384` \| `RsaSHA512` (PKCS#1 v1.5) | the sender's **RSA public key**, 2048–4096 bits |
| `EcdsaSHA256` \| `EcdsaSHA384` \| `EcdsaSHA512` | the sender's **ECDSA public key** on P-256, P-384 or P-521; the signature must be ASN.1 DER |
| `Ed25519` | the sender's **Ed25519 public key** |

- **A bare hash name is not an `algorithm` here** — `"SHA256"` is rejected at save; an HMAC is
  `"HmacSHA256"`.
- **A public key goes in as the sender issued it:** PEM text (`-----BEGIN PUBLIC KEY-----`) with
  `secretEncoding` omitted, or that key without the PEM lines as `Base64` / `Hex`; an Ed25519 key may
  also be its bare 32 bytes. A key the `algorithm` cannot take is a `400`.
- **There is no output-encoding field, on purpose.** `expected` is accepted as **hex (either case),
  base64, or base64url, padded or not** — which one is read off the text itself. Do not look for an
  `encoding` field.
- **`secretEncoding` is not optional guesswork** — a key issued hex- or base64-encoded is a
  *different key* when used as text, and the code it produces looks valid but never matches. Read how
  the provider issued the key from its own docs; a key handed over as hex or base64 is common, and it
  is not inferable from the string.
- **Failure is split by who supplies the input.** A missing, mismatched or malformed `expected` is
  **`false`**, not an error (so a missing header and a wrong one are one outcome); an empty message is
  authenticated as the empty message; only a **`secret`** that is blank or is not a key the
  `algorithm` takes — your own authoring — is a `400`.
- **Sign `{ /rawPayload }`**, the body exactly as received. A re-serialized object has other bytes.
- Cap: the **resolved** `value` is limited to **65,536 chars** (over ⇒ the statement fails, `422`).
- **The signing secret is a private value:** declare it in `definition.secrets` and write
  `"secret": "{ /secrets/<key> }"` — never the key itself (`SKILL.md` → *Secrets & auth*).

## `Hash` — a digest or an HMAC of a message

Binds the **`String`**. `algorithm`, `value`, `encoding`
(`Hex` **default**|`HexUpper`|`Base64`|`Base64Url`), and for a keyed `algorithm` `secret` +
`secretEncoding` (as on `Signature`).

- **Unkeyed** — `MD5`|`SHA1`|`SHA256`|`SHA384`|`SHA512` (`MD5` only to reproduce an older scheme).
  These take **no `secret`** (declaring one is rejected at save). For a scheme that hashes a shared
  secret *with* the message (`SHA256(fields… + sharedKey)`), write `{ /secrets/<key> }` into `value`
  in whatever position that scheme puts the shared key, which is the only form that expresses every
  position. Compare with `$===` — `Signature` cannot check an unkeyed digest.
- **HMAC** — `HmacSHA1`|`HmacSHA256`|`HmacSHA384`|`HmacSHA512`, with a **required `secret`**: for when
  *your reply* must carry a code (a URL-validation challenge the sender wants answered with
  `HMAC(secret, token)`). To **check** an HMAC you received, use `Signature` — it compares in
  constant time.
- A private-key signature on an outbound request is made here too:
  `references/sign-and-encrypt.md`.
- Cap: the **resolved** `value` is limited to **65,536 chars** (over ⇒ the statement fails, `422`).

## `Regex` — how text is taken apart

The operator vocabulary can join (`cat`) and test membership (`in`) but not cut. `mode`:
**`Match`** → `Boolean`, **`Capture`** → a **list** (index `0` the whole match, `1..n` the capture
groups, a group that did not participate `null`) or `null` when nothing matched. Read an element by
pointer: **`{ /<name>/1 }`**.

- Both modes ask whether the pattern occurs **anywhere** — anchor with `^…$` for the whole text.
- **`pattern` is a literal, the one authored field that is NOT a value expression.** `{ /pointer }`
  is not resolved in it. Flags go inline: `(?i)`, `(?s)`.
- Patterns are compiled **once per run** (a `Regex` in a `Loop` body is not recompiled per lap), and
  an unusable pattern fails the run **before any statement executes** — including one in a branch
  that would never have been taken.
- Caps: `pattern` **128 chars** as authored (rejected at save); the **resolved** `value` **10,240
  chars** (over ⇒ the statement fails).

## Putting it together — unpack, verify, check the replay window

```jsonc
// A header packing `t=<timestamp>,v1=<hex>`: unpack it, then verify over "{timestamp}.{body}"
{ "type": "Regex", "name": "sig", "mode": "Capture",
  "pattern": "^t=(\\d+),v1=([0-9a-f]{64})$", "value": "{ /headers/x-provider-signature }" },
{ "type": "Signature", "name": "verified", "algorithm": "HmacSHA256", "secret": "{ /secrets/SIGNING_SECRET }",
  "value": "{ /sig/1 }.{ /rawPayload }", "expected": "{ /sig/2 }" },
{ "type": "If", "condition": { "!": "{ /verified }" },
  "then": [ { "type": "Return", "isError": true, "statusCode": 401, "value": "bad signature" } ] }
```

Two pointers in one string already concatenate, so a signed message needs **no `$cat`** — reach for
`$cat` only when a piece is a computed value rather than a pointer or literal.

**The replay window is plain arithmetic** over `/now`, which is read once per run (so `Parallel`
branches cannot disagree about it) and needs no clock statement. A timestamp captured as text is
coerced:

```jsonc
{ "$<": [ { "$-": [ "{ /now/seconds }", "{ /sig/1 }" ] }, 300 ] }   // within 5 minutes
```

**Idempotency.** Providers retry. Verify first, then look the event up by its provider-side id
(`ResourceFind` on a `fields.eventId` — `ResourceCreate` takes no `sys.id` of your choosing, so that
id cannot be the receipt's) and return the existing result instead of doing the work twice. The
receipt needs no `propagateEvents` (it only fires Webhooks): with or without it, the receipt reaches
the synced copy that find reads about a second later (`SKILL.md` → *Resource reads*). Full PG / MoR guidance, including
which of `/execute` and `/execute/anonymous` a given provider can reach: **`weegloo-payment`**.

## Answering the sender — the body, status and headers it expects

`/execute` answers HTTP `200` with a response object (`statusCode` and `return` / `error` inside it),
whatever `statusCode` the `Return` names. A sender that dictates the reply — a bare `OK`, a JSON
object of its own shape, a real `401` on a bad signature, an echoed challenge — needs
**`asResponse: true`** on the `Return`:

```jsonc
{ "type": "Return", "asResponse": true, "statusCode": 401, "value": "bad signature" }       // text/plain, HTTP 401
{ "type": "Return", "asResponse": true, "value": { "challenge": "{ /payload/challenge }" },  // application/json, HTTP 200
  "headers": [ { "key": "x-no-retry", "value": "1" } ] }
```

- **`value` goes out as is** — an object or array as `application/json`, a string, number or boolean
  as `text/plain`, `null` as an empty body. The `Content-Type` is not yours to set.
- **`statusCode` becomes the HTTP status, `200`–`499` only** (outside that ⇒ rejected at save). A 3xx
  goes out with no `Location` — a Script cannot redirect.
- **`headers`** — every name must start with **`x-`**; a value is a template and may hold visible
  ASCII only (a line break or a non-ASCII character fails the run), and all of them together at most
  2,048 bytes. A few names the platform writes itself are refused.
- A run that **fails, or never reaches that `Return`**, answers with the response object regardless,
  and a Webhook / Scheduler run ignores `asResponse` and `headers`.

**What arrives is not always a JSON object.** A form post (`application/x-www-form-urlencoded`) is
read into `/payload` as an object of **string** values (a repeated name ⇒ an array), `text/plain` as
a string and a JSON array as the array; `/rawPayload` is the body text in every case, which is what
a signature covers. The query string is **`/params`** (`{ /params/hub.challenge }`) and the method
**`/method`**.

**A sender that verifies the URL with a `GET` and then delivers with `POST`** needs one Script on
one URL: declare `"method": "Any"` and branch on `{ /method }`.

```jsonc
{ "type": "If", "condition": { "===": [ "{ /method }", "GET" ] },
  "then": [ { "type": "Return", "asResponse": true, "value": "{ /params/hub.challenge }" } ] }
```

## The anonymous endpoint — `anonymousCallEnabled`

`anonymousCallEnabled` (default `false`) lets the Script **also** be invoked with **no token at all**
through **`POST /v1/spaces/{spaceId}/scripts/{scriptId}/execute/anonymous`**. That is the path a
third party which cannot present a Weegloo token (a payment provider's callback, say) can reach.
Leave it off unless you need exactly that; the authenticated `/execute` keeps working either way.

- **It runs as the Script's author.** There is no caller to attribute to, so resource writes get the
  **author** as `sys.createdBy`/`updatedBy`. A presented Bearer token is **ignored** — use `/execute`
  to run as the caller.
- **No role permission is consulted.** The Script `Execute` grant gates `/execute`, not this path:
  the flag *is* the authorization decision, made once by whoever saved the Script.
- One rule is enforced **when the Script is saved**: it may not use the **`:self`** filter
  (**`WGL400061`**) — under anonymity `:self` resolves to the *author*, so an ownership filter written
  for an authenticated caller would silently widen to the author's own rows.
- ⚠️ **The Script itself is the only thing authenticating the request.** Verify something before
  doing anything — a `Signature` over `{ /rawPayload }` is the usual answer. Anonymous calls also
  consume the Organization's Script-execution quota and nothing rate-limits them, so an endpoint left
  open with nothing to verify is both a data risk and a cost risk.

**When the provider can send a custom header instead**, prefer an authenticated `/execute` call
carrying a **`SpaceAccessToken`** bound to a role that grants only `script.Execute` on that one
Script (`weegloo-space-access-token`) — the leak radius is then one endpoint, and the platform does
the authentication before your first statement runs.
