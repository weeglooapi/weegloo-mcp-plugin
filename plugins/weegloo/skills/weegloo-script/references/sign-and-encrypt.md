# Signing and encrypting — `Hash`, `Encode`, `Decode`

Read this when a Script must **sign what it sends** (a provider wants an HMAC or a private-key
signature on the request), or **encrypt, decrypt, Base64 or percent-encode** a value. Checking a
signature the Script *received* is `Signature`, in `references/verify-callbacks.md`; a signed **JWT**
is the `JWT` statement, in `references/signed-jwt.md`. It assumes the spine (`SKILL.md`): secrets,
value expressions and `Http` are there, not here.

All three statements are **pure computation** and take a **required `name`**.

## `Hash` — make an HMAC or a signature

`algorithm`, `secret`, `secretEncoding` (`Utf8` **default** | `Hex` | `Base64`), `value` (the text to
sign, taken as UTF-8), `encoding` of the result (`Hex` **default** | `HexUpper` | `Base64` |
`Base64Url`).

| `algorithm` | `secret` |
|---|---|
| `HmacSHA1` \| `HmacSHA256` \| `HmacSHA384` \| `HmacSHA512` | the secret key shared with the provider |
| `RsaSHA256` \| `RsaSHA384` \| `RsaSHA512` (PKCS#1 v1.5) | **your RSA private key**, 2048–4096 bits |
| `EcdsaSHA256` \| `EcdsaSHA384` \| `EcdsaSHA512` | **your ECDSA private key** on P-256, P-384 or P-521 — the result is ASN.1 DER and differs on every run |
| `Ed25519` | **your Ed25519 private key** |

```jsonc
{ "type": "Hash", "name": "sig", "algorithm": "RsaSHA256", "secret": "{ /secrets/PG_PRIVATE_KEY }",
  "value": "T0000^{ /payload/tno }^STSC", "encoding": "Base64" },
{ "type": "Http", "name": "cancel", "method": "POST", "url": "https://api.pg.example/cancel",
  "body": { "tno": "{ /payload/tno }", "sign_data": "{ /sig }" } }
```

- **`encoding` defaults to `Hex`.** Set `Base64` when the provider wants base64 — the wrong form is a
  signature that never verifies, with no error on your side.
- **The private key goes in as it was issued**, as a Script secret: PEM text
  (`-----BEGIN PRIVATE KEY-----`, `-----BEGIN RSA PRIVATE KEY-----`, `-----BEGIN EC PRIVATE KEY-----`)
  with `secretEncoding` omitted; a PKCS#8 key without the PEM lines as `Base64` or `Hex`; an Ed25519
  key may also be its bare 32 bytes. A secret value holds 4,096 chars — a 4096-bit RSA key fits as
  PEM or `Base64`, not as `Hex`.
- **A password-protected key is refused (`400`).** Have the user strip the password once —
  `openssl pkey -in key.pem -out key-nopass.pem` — and store that key.
- **Sign exactly the text the provider signs.** Two pointers in one string concatenate. A pointer to
  an **object or array alone is its JSON text** — the same text `Http` sends as a JSON `body`, so a
  signature over `{ /vars/body }` matches the request built from `{ /vars/body }`. A **form** body is
  not that text: write the `a=1&b=2` string yourself.
- **Never sign what the caller hands over verbatim.** A Script that returns a signature of
  `{ /payload/x }` signs anything for anyone. Fix the message in the Script; when a caller-supplied
  value must go in, authenticate the caller first.
- Failures: a blank `value` or `secret`, or a `secret` that is not a key the `algorithm` takes ⇒
  `400` (the message never echoes the key); a resolved `value` over 65,536 chars ⇒ `422`. A keyed
  `algorithm` without `secret`, or `secret` on an unkeyed one, is rejected at save.
- The matching check is `Signature` with the same `algorithm` and the **public** key.

## `Encode` / `Decode` — Base64, `UrlComponent`, AES, RSA-OAEP

`algorithm`, `value`, and for an encryption only: `secret`, `secretEncoding`, `iv`, `ivEncoding`,
`associatedData`, `encoding`. `Decode` adds `valueEncoding`. A field the `algorithm` does not read is
rejected at save.

| `algorithm` | `secret` | `iv` | `associatedData` |
|---|---|---|---|
| `Base64` \| `Base64Url` \| `UrlComponent` | none | none | none |
| `Aes128Gcm` \| `Aes192Gcm` \| `Aes256Gcm` | a 16 / 24 / 32-byte key | optional (12 bytes when generated) | optional |
| `Aes128Cbc` \| `Aes192Cbc` \| `Aes256Cbc` | a 16 / 24 / 32-byte key | optional (exactly 16 bytes) | not taken |
| `RsaOaepSHA1` \| `RsaOaepSHA256` \| `RsaOaepSHA384` \| `RsaOaepSHA512` | a PEM RSA key, 2048–4096 bits — `Encode`: the recipient's `PUBLIC KEY`; `Decode`: your private key | not taken | not taken |

- **Base64** — `Encode` writes the text as Base64 (`Base64Url`: `-` and `_`, no trailing `=`).
  `Decode` reads either form under either name, padding optional and line breaks ignored, and binds
  the result as **UTF-8 text**. It hides nothing: it is an encoding, not an encryption. A file is not
  text — ingest it as a Media (`encoding: "base64"`) instead of decoding it.
- **`UrlComponent`** — percent-encodes **one value** that goes into an `Http` `url` (a query parameter,
  a path segment), which is otherwise sent exactly as written. Everything but ASCII letters, digits
  and `-` `.` `_` `~` becomes `%XX` (RFC 3986), so a space is `%20`, not `+`. Never pass the whole URL
  — its `:` and `/` are encoded too, and it stops being an address — nor a value that is already
  encoded (`%` becomes `%25`). An empty or whitespace-only `value` fails `400`: put an optional
  parameter behind an `If`. `Decode` reverses it and leaves a `+` as `+`; a `%` without two hex digits
  after it fails `400`. A form `body` needs none of this — `Http` encodes that itself.
- **`iv` omitted** — `Encode` generates one and **puts it in front of the ciphertext**; `Decode`
  reads it off the front. **`iv` declared** — it is used as is and left out of the result, so the
  other side needs the same one. Which of the two a provider uses is in its docs: a separate `iv` /
  `nonce` field means declare it. With GCM, never use one `iv` twice under the same key.
- **`secretEncoding` / `ivEncoding`** (`Utf8` **default** | `Hex` | `Base64`) say how the key and the
  `iv` are written. A key issued as hex and used as text is a different key — here the length no
  longer fits and the statement fails `400`.
- **`encoding`** — on `Encode`, how the ciphertext is written (`Base64` **default** | `Hex`); on
  `Decode`, how the decrypted bytes are bound (`Utf8` **default** | `Base64` | `Hex` — the last two
  for a result that is not text, such as a decrypted key). **`valueEncoding`** (`Decode` only,
  `Base64` **default** | `Hex`) is how the incoming ciphertext is written.
- GCM's 16-byte tag sits at the end of the ciphertext. RSA-OAEP uses the named hash for MGF1 too and
  takes only a short text (190 bytes with `RsaOaepSHA256` under a 2048-bit key; longer ⇒ `422`) —
  encrypt anything long with AES. A password-protected RSA key is refused, as on `Hash`.
- **A CBC or RSA-OAEP decryption that succeeds proves nothing about the sender** (GCM does
  authenticate). Verify the sender's signature with `Signature` before decrypting what a caller sent.
- Failures: a key of the wrong length, or input that cannot be decoded or decrypted ⇒ `400`, never
  echoing the key or the text. `Encode`'s resolved `value` is capped at 65,536 chars (`422`).

```jsonc
// A search keyword from the caller — spaces, & and Korean text all arrive intact
{ "type": "Encode", "name": "q", "algorithm": "UrlComponent", "value": "{ /payload/keyword }" },
{ "type": "Http", "name": "found", "method": "GET", "url": "https://api.example.com/search?q={ /q }" }

// A provider posts { "encrypt": "<base64 of iv + ciphertext>" } under AES-256-CBC with a hex key
{ "type": "Decode", "name": "plain", "algorithm": "Aes256Cbc", "secret": "{ /secrets/ENCRYPT_KEY }",
  "secretEncoding": "Hex", "value": "{ /payload/encrypt }" },
{ "type": "ParseJson", "name": "event", "value": "{ /plain }" }
```
